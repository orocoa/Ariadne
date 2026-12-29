"""Draft autosaves stay atomic and independent of confirmed workspace history."""
import base64
import json
from pathlib import Path
import tempfile
from unittest.mock import patch
from src.workspace_storage import WorkspaceStorage, WorkspaceError


def rejects(code, callback):
    try:
        callback()
        raise AssertionError(code)
    except WorkspaceError as error:
        assert error.code == code, error.code


with tempfile.TemporaryDirectory() as temporary:
    library = WorkspaceStorage(temporary)
    workspace, database, key = "a" * 32, "ariadne-composer-drafts-v1", "synthetic-personal-draft"
    original = {"draft_id": key, "authority": "UNSENT_USER_DRAFT", "draft": {"text": "exact words\n ", "files": []}, "queue": []}
    library.commit(workspace, database, {"drafts": None}, [{"store": "drafts", "operation": "add", "value": original}], initialize=True)
    directory = Path(temporary) / workspace
    head = (directory / "HEAD.json").read_bytes()
    history = list((directory / "history").iterdir())
    assert library.read_draft(workspace, database, key) == {"revision": 0, "record": original}
    attachment = {"$blob": "base64", "data": base64.b64encode(b"original attachment bytes").decode(), "type": "text/plain"}
    record = {**original, "draft": {"text": "new text", "files": [attachment]}}
    assert library.save_draft(workspace, database, key, record, 0, "1" * 32) == {"revision": 1}
    assert library.save_draft(workspace, database, key, record, 0, "1" * 32) == {"revision": 1}, "lost response retries once, without overwriting later state"
    stored = library.read_draft(workspace, database, key)
    blob = stored["record"]["draft"]["files"][0]
    assert blob["$blob"] == "file" and library.blob(workspace, blob) == attachment
    rejects("WORKSPACE_VERSION_CONFLICT", lambda: library.save_draft(workspace, database, key, record, 0, "2" * 32))
    rejects("WORKSPACE_TRANSACTION_REUSED", lambda: library.save_draft(workspace, database, key, original, 1, "1" * 32))
    for i in range(20):
        record = {**stored["record"], "lastPrompt": f"edit {i}"}
        library.save_draft(workspace, database, key, record, i + 1, f"{i + 3:032x}")
    assert library.read_draft(workspace, database, key)["revision"] == 21
    assert (directory / "HEAD.json").read_bytes() == head and list((directory / "history").iterdir()) == history
    assert library.read(workspace, database, ["drafts"])["stores"]["drafts"] == [original], "legacy copy remains untouched"
    rejects("WORKSPACE_VERSION_CONFLICT", lambda: library.commit(workspace, database,
        library.read(workspace, database, ["drafts"])["versions"], [{"store": "drafts", "operation": "put", "value": original}]))
    assert library.read_draft("b" * 32, database, key)["record"] is None
    draft_file = next((directory / ".drafts").glob("*.json"))
    before = draft_file.read_bytes()
    with patch("src.workspace_storage.os.replace", side_effect=OSError("synthetic full disk")):
        try:
            library.save_draft(workspace, database, key, original, 21, "f" * 32)
            raise AssertionError("save must fail")
        except OSError:
            pass
    assert draft_file.read_bytes() == before
    draft_file.write_text("{partial")
    rejects("WORKSPACE_DRAFT_INVALID", lambda: library.read_draft(workspace, database, key))
    rejects("WORKSPACE_DRAFT_INVALID", lambda: library.save_draft(workspace, "job-radar-local-first-v1", key, original, 0, "f" * 32))
    rejects("WORKSPACE_DRAFT_INVALID", lambda: library.save_draft(workspace, database, key, {**original, "authority": "CONFIRMED"}, 0, "f" * 32))
print("PASS drafts: 21 saves, zero HEAD/history changes, exact originals, legacy recovery, CAS conflict, retry receipts, atomic disk failure, workspace isolation")
