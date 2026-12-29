"""Use Codex's model catalog for image inputs and supported reasoning efforts.

Historical visual-check records remain on disk, but are not a runtime gate.
PDFs use the shared complete-page image delivery adapter.
"""
import copy
import hashlib
import json
from pathlib import Path
import subprocess
import shutil
import tempfile
import threading
import time

ROOT = Path(__file__).resolve().parents[1]
QUALIFICATIONS = json.loads((ROOT / 'data/codex_model_qualifications.json').read_text())
EFFORT_LABELS = {'low': '低', 'medium': '中', 'high': '高', 'xhigh': '超高', 'max': '最高'}
_lock = threading.Lock()
_cache = None
_checked = 0
_identity = None


def account_identity(account):
    """Hash public account metadata; never open credential files."""
    if not isinstance(account, dict) or account.get('type') != 'chatgpt' or not account.get('email'):
        return None
    fields = {key: account.get(key) for key in ('type', 'email', 'planType', 'id', 'accountId')}
    return hashlib.sha256(json.dumps(fields, sort_keys=True).encode()).hexdigest()


def identity_for_account(account):
    from src.codex_runtime import codex_binary
    identity = account_identity(account)
    if not identity: return None
    path = Path(shutil.which(codex_binary()) or codex_binary()).resolve()
    stat = path.stat()
    binary = hashlib.sha256(f'{path}:{stat.st_size}:{stat.st_mtime_ns}'.encode()).hexdigest()
    return {'account': identity, 'binary': binary}


def discovery_identity():
    return copy.deepcopy(_identity)


def qualification_records():
    # Retain legacy descriptors for offline contracts and historical labels.
    # Once discovered, the actual account catalog is authoritative, including
    # removals and explicitly text-only models. Execution always discovers first.
    if _cache is None: return copy.deepcopy(QUALIFICATIONS['models'])
    records = {}
    for row in _cache:
        record = catalog_record(row)
        if record: records[row['model']] = record
    return records


def catalog_record(row):
    if not {'text', 'image'} <= set(row['input_modalities']) or not row['efforts']: return None
    model = row['model']
    legacy = QUALIFICATIONS['models'].get(model, {})
    default = ('medium' if model == 'gpt-5.6-sol' else legacy['default_effort']) if legacy else row['default_effort']
    if default not in row['efforts']: default = row['efforts'][0]
    return {'status': 'AVAILABLE', 'adapter': 'codex-bounded-app-server-v1',
            'display_name': row['display_name'], 'default_effort': default, 'efforts': row['efforts'],
            'check_version': 'codex-app-server-model-list-v1',
            # Keep existing built-in identities; new identities do not depend
            # on account, CLI bytes or unrelated adapter source changes.
            'descriptor_revision': legacy.get('descriptor_revision') or (
                'codex-sol-20260910' if model == 'gpt-5.6-sol' else
                'codex-models-20260928-' + model if legacy else 'codex-model-list-v1-' + model)}


def qualified(model):
    value = qualification_records().get(model, {})
    return value.get('status') in {'AVAILABLE', 'VERIFIED'} and value.get('adapter') == 'codex-bounded-app-server-v1'


def settings_entries():
    return [_settings_entry(model, record) for model, record in qualification_records().items()]


def _settings_entry(model, record):
    legacy = model == 'gpt-5.6-sol'
    options = [{'value': effort, 'label': EFFORT_LABELS[effort]} for effort in record['efforts'] if effort in EFFORT_LABELS]
    default = 'medium' if legacy and record['status'] == 'VERIFIED' else record['default_effort']
    if default not in [x['value'] for x in options]: default = options[0]['value']
    return {'provider': 'codex', 'model': model, 'protocol': 'CODEX_APP_SERVER',
            'short_label': record['display_name'], 'compact_label': record['display_name'],
            'connection_id': 'local-codex-v1',
            'descriptor_revision': record.get('descriptor_revision') or ('codex-sol-20260910' if legacy else 'codex-models-20260928-' + model),
            'settings_schema_version': 'codex-effort-v1', 'qualification': record.get('check_version', QUALIFICATIONS['check_version']),
            'parameters': {'reasoning_effort': {'label': '推理强度',
                'default': default, 'options': options}}}


def normalize_listing(rows):
    result, seen = [], set()
    for row in rows:
        if not isinstance(row, dict): continue
        model = row.get('model')
        if not isinstance(model, str) or not model or len(model) > 120 or model in seen or row.get('hidden'): continue
        efforts = [item.get('reasoningEffort') for item in row.get('supportedReasoningEfforts', []) if isinstance(item, dict)]
        # App Server's documented compatibility default for older catalogs.
        modalities = row.get('inputModalities', ['text', 'image'])
        if not efforts or not isinstance(modalities, list) or any(not isinstance(x, str) for x in modalities): continue
        result.append({'model': model, 'display_name': str(row.get('displayName') or model)[:120],
            'efforts': list(dict.fromkeys(e for e in efforts if isinstance(e, str) and e in EFFORT_LABELS)),
            'default_effort': row.get('defaultReasoningEffort'), 'input_modalities': modalities,
            'unsupported_efforts': [e for e in efforts if isinstance(e, str) and e not in EFFORT_LABELS]})
        seen.add(model)
    return result


def discover(force=False):
    global _cache, _checked, _identity
    with _lock:
        if not force and _cache is not None and time.monotonic() - _checked < 300: return copy.deepcopy(_cache)
        from src.codex_runtime import codex_binary, DISABLED_FEATURES
        from src.codex_app_server import Channel
        from src.codex_account import environment
        with tempfile.TemporaryDirectory(prefix='ariadne-model-list-') as directory:
            args = [codex_binary(), 'app-server', '--stdio']
            for feature in DISABLED_FEATURES: args += ['-c', f'features.{feature}=false']
            process = subprocess.Popen(args, cwd=directory, env=environment(), stdin=subprocess.PIPE,
                                       stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, start_new_session=True)
            try:
                channel = Channel(process, 20)
                channel.request('initialize', {'clientInfo': {'name': 'ariadne-models', 'version': '1'}, 'capabilities': {'experimentalApi': True}})
                channel.send({'method': 'initialized'})
                try:
                    identity = identity_for_account(channel.request('account/read', {'refreshToken': False}).get('account'))
                except (ValueError, OSError, KeyError):
                    identity = None
                rows, cursor = [], None
                for _ in range(5):
                    response = channel.request('model/list', {'limit': 100, 'includeHidden': False, **({'cursor': cursor} if cursor else {})})
                    rows.extend(response['data']); cursor = response.get('nextCursor')
                    if not cursor: break
                if cursor: raise ValueError('CODEX_MODEL_LIST_LIMIT')
                result = normalize_listing(rows)
                if not result: raise ValueError('CODEX_MODEL_LIST_EMPTY')
                _cache, _checked, _identity = result, time.monotonic(), identity
                return copy.deepcopy(result)
            finally:
                process.terminate()
                try: process.wait(timeout=5)
                except subprocess.TimeoutExpired: process.kill(); process.wait(timeout=5)
                process.stdin.close(); process.stdout.close()


def available_settings(row):
    record = catalog_record(row)
    if not record: return None
    return _settings_entry(row['model'], record)


def assert_available(model, effort):
    rows = discover()
    row = next((x for x in rows if x['model'] == model), None)
    entry = available_settings(row) if row else None
    if not entry or effort not in [x['value'] for x in entry['parameters']['reasoning_effort']['options']]:
        raise ValueError('CODEX_MODEL_OR_EFFORT_UNAVAILABLE')
