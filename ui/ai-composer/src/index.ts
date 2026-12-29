import { animate } from 'motion/mini';
import type { AnimationPlaybackControls } from 'motion';
import { components } from '../../../public/vi/manifest.json';

/** Adapts existing Ariadne forms; owns no messages, attachments or confirmed data. */
const config = components.aiComposer;
type Runtime = { mode: string; provider?: string; model?: string; execution_settings?: { scope?: string; effective_settings?: { reasoning_effort?: string } } };
type Request = { phase?: string; runtime_snapshot?: Runtime; conversation_options?: { web_search: boolean }; [key: string]: unknown };
type ModelDescriptor = { compact_label: string; parameters: { reasoning_effort?: { options: { value: string; label?: string }[] } } };
type Host = typeof globalThis & {
  AriadneConversationControl?: { composerReady?(form: HTMLFormElement): void; optionsChanged?(form: HTMLFormElement): void };
  AriadneRuntimeSelection?: {
    scopeFor(operation: string): string | null;
    resolve(operation: string, scope: string | null): Runtime;
    version(): string;
    update(options: { scope: string; runtime: Runtime; expectedRevision: string; isCurrent: () => boolean }): Promise<unknown>;
    errorCopy?(error: unknown): string;
  };
  AriadneModelSettings?: {
    label(runtime: Runtime, includeEffort: boolean): string;
    descriptor(provider?: string, model?: string): ModelDescriptor | undefined;
    envelope(runtime: Runtime, settings: { reasoning_effort: string }): Runtime['execution_settings'];
  };
};
const host = globalThis as Host;
const operations: Record<string, string> = {
  'candidate-workspace-composer': 'candidate_conversation', 'candidate-conversation-form': 'candidate_conversation',
  'job-workspace-composer': 'job_conversation', 'job-conversation-form': 'job_conversation',
  'personal-conversation-form': 'personal_understanding', 'job-overview-form': 'job_overview',
};
const states = new Map<HTMLFormElement, State>();
const frozen = new WeakMap<object, Request>();
const motions = new Map<HTMLElement, AnimationPlaybackControls>();
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const ease = config.easing as [number, number, number, number];
const tr = (zh: string, en: string) => document.documentElement.lang.startsWith('en') ? en : zh;
type State = {
  form: HTMLFormElement; field: HTMLElement; input: HTMLTextAreaElement;
  tools: HTMLElement; toolbar: HTMLElement; search: HTMLButtonElement;
  notice: HTMLElement; webSearch: boolean; initialized: boolean;
  searchByScope: Map<string, boolean>; scope: string | null;
  resize: ResizeObserver; observer: MutationObserver; busyObserver: MutationObserver;
  width: number; resizeFrame?: number;
};

function runtimeFor(state: State) {
  const operation = operations[state.form.id], selection = host.AriadneRuntimeSelection;
  const scope = selection?.scopeFor(operation) || null;
  return { operation, scope, runtime: selection?.resolve(operation, scope) };
}
function busy(state: State) {
  return state.form.getAttribute('aria-busy') === 'true' || state.field.getAttribute('aria-busy') === 'true';
}
function numberToken(state: State, name: string) {
  return parseFloat(getComputedStyle(state.field).getPropertyValue(name));
}
function motionTo(element: HTMLElement, values: { width?: number; opacity?: number }, ratio: number, instant = false) {
  const rendered = element.getClientRects().length > 0;
  const previous = motions.get(element);
  if (previous) { if (rendered) previous.stop(); else previous.cancel(); }
  motions.delete(element);
  if (instant || reduced.matches || !rendered) {
    if (values.width !== undefined) element.style.width = `${values.width}px`;
    if (values.opacity !== undefined) element.style.opacity = String(values.opacity);
    return;
  }
  const animation = animate(element, values, { duration: config.durationMs / 1000 * ratio, ease });
  motions.set(element, animation);
  animation.then(() => {
    if (motions.get(element) !== animation) return;
    if (values.width !== undefined) element.style.width = `${values.width}px`;
    if (values.opacity !== undefined) element.style.opacity = String(values.opacity);
    motions.delete(element);
  });
}
function modeButton(kind: 'search', label: string) {
  const button = document.createElement('button');
  button.type = 'button'; button.className = `v1-composer-mode v1-${kind}-mode`;
  button.dataset.i18n = 'off'; // These dynamic attributes are localized by render().
  button.setAttribute('aria-pressed', 'false');
  const icon = document.createElement('span'); icon.className = 'v1-mode-icon'; icon.setAttribute('aria-hidden', 'true');
  const text = document.createElement('span'); text.className = 'v1-mode-label'; text.textContent = label;
  button.append(icon, text); return button;
}
function setSelected(state: State, button: HTMLButtonElement, selected: boolean, widthToken: string) {
  const compact = state.field.clientWidth < config.compactWidth;
  const old = button.getAttribute('aria-pressed') === 'true';
  const width = numberToken(state, selected && !compact ? widthToken : '--vi-composer-tool-size');
  const previousWidth = parseFloat(button.dataset.modeWidth || '0');
  button.setAttribute('aria-pressed', String(selected));
  const label = button.querySelector<HTMLElement>('.v1-mode-label')!;
  label.style.display = selected && !compact ? 'inline' : 'none';
  if (width !== previousWidth || selected !== old) {
    button.dataset.modeWidth = String(width);
    motionTo(button, { width }, config.widthDurationRatio, !state.initialized);
    motionTo(label, { opacity: selected && !compact ? 1 : 0 }, config.labelDurationRatio, !state.initialized);
  }
}
function sizeInput(state: State) {
  const minimum = numberToken(state, '--vi-space-64'), maximum = numberToken(state, '--vi-composer-input-max');
  state.input.style.height = `${minimum}px`;
  const height = Math.max(minimum, Math.min(maximum, state.input.scrollHeight));
  state.input.style.height = `${height}px`;
  state.input.style.overflowY = state.input.scrollHeight > maximum ? 'auto' : 'hidden';
  state.form.dataset.composerEmpty = String(!state.input.value.trim());
}
function reconcile(state: State) {
  const add = state.field.querySelector<HTMLButtonElement>('.v1-attachment-add');
  const model = state.field.querySelector<HTMLButtonElement>('.v1-model-trigger');
  const ordered = [add, state.search, model].filter((node): node is HTMLButtonElement => !!node);
  ordered.forEach((node, index) => { if (state.tools.children[index] !== node) state.tools.insertBefore(node, state.tools.children[index] || null); });
  const send = state.field.querySelector<HTMLButtonElement>('button[type="submit"]');
  if (send && send.parentElement !== state.toolbar) state.toolbar.append(send);
}
function render(state: State) {
  reconcile(state);
  state.tools.setAttribute('aria-label', tr('输入设置', 'Input settings'));
  const { runtime, scope } = runtimeFor(state), active = runtime?.mode === 'model';
  if (scope !== state.scope) { state.scope = scope; state.webSearch = scope ? state.searchByScope.get(scope) ?? config.initialSearch : false; }
  const placeholder = tr(config.placeholder.zh, config.placeholder.en);
  if (state.input.placeholder !== placeholder) state.input.placeholder = placeholder;
  const descriptor = active ? host.AriadneModelSettings?.descriptor(runtime?.provider, runtime?.model) : null;
  const model = state.tools.querySelector<HTMLButtonElement>('.v1-model-trigger');
  if (model && descriptor && runtime) {
    let label = model.querySelector<HTMLElement>('.v1-composer-model-label');
    if (!label) { label = document.createElement('span'); label.className = 'v1-composer-model-label'; model.replaceChildren(label); }
    const selectedLabel = host.AriadneModelSettings?.label(runtime, true) || descriptor.compact_label;
    if (label.textContent !== selectedLabel) label.textContent = selectedLabel;
  }
  const canSearch = active && runtime?.provider === 'codex';
  if (!canSearch) state.webSearch = false;
  state.search.disabled = busy(state) || !canSearch || !scope;
  state.search.setAttribute('aria-label', tr(`公开网页搜索：${state.webSearch ? '开启' : '关闭'}`, `Public web search: ${state.webSearch ? 'on' : 'off'}`));
  state.search.title = canSearch ? tr('允许 Codex 按需查询公开网页；查询词会发送至搜索服务', 'Allow public web searches; query terms go to the search service') : tr('当前连接不支持公开网页搜索', 'Public web search is unavailable for this connection');
  setSelected(state, state.search, state.webSearch, '--vi-composer-search-width');
  state.form.dataset.composerEmpty = String(!state.input.value.trim());
  state.initialized = true;
}
export function mount(form: HTMLFormElement) {
  if (states.has(form)) { render(states.get(form)!); return; }
  const field = form.querySelector<HTMLElement>('.v1-composer-field'), input = form.querySelector<HTMLTextAreaElement>('textarea');
  if (!field || !input || !operations[form.id]) return;
  const toolbar = document.createElement('div'); toolbar.className = 'v1-composer-toolbar';
  const tools = document.createElement('div'); tools.className = 'v1-composer-tools';
  tools.setAttribute('role', 'group'); tools.setAttribute('aria-label', tr('输入设置', 'Input settings'));
  const notice = document.createElement('p'); notice.className = 'v1-composer-notice'; notice.setAttribute('role', 'status');
  const search = modeButton('search', 'Search');
  toolbar.append(tools); field.append(toolbar); form.append(notice);
  form.classList.add('has-multimode-composer');
  input.placeholder = tr(config.placeholder.zh, config.placeholder.en);
  const state: State = { form, field, input, toolbar, tools, notice, search,
    webSearch: config.initialSearch, initialized: false, searchByScope: new Map(), scope: null, width: -1,
    resize: new ResizeObserver(([entry]) => {
      const width = Math.round(entry.contentRect.width);
      if (width === state.width) return;
      state.width = width;
      if (!width) return;
      if (state.resizeFrame) cancelAnimationFrame(state.resizeFrame);
      state.resizeFrame = requestAnimationFrame(() => { state.resizeFrame = undefined; sizeInput(state); render(state); });
    }),
    observer: new MutationObserver(() => render(state)), busyObserver: new MutationObserver(() => render(state)) };
  states.set(form, state);
  input.dataset.i18n = 'off'; // Keep the placeholder independent of the old per-domain source string.
  search.onclick = () => {
    if (search.disabled || busy(state)) return;
    state.webSearch = !state.webSearch;
    if (state.scope) state.searchByScope.set(state.scope, state.webSearch);
    state.notice.textContent = ''; render(state); host.AriadneConversationControl?.optionsChanged?.(form);
  };
  input.addEventListener('input', () => sizeInput(state));
  form.addEventListener('reset', () => queueMicrotask(() => sizeInput(state)));
  state.observer.observe(field, { childList: true, subtree: true });
  state.busyObserver.observe(form, { attributes: true, attributeFilter: ['aria-busy', 'data-model-scope'] });
  state.busyObserver.observe(field, { attributes: true, attributeFilter: ['aria-busy'] });
  state.resize.observe(field);
  sizeInput(state); render(state);
  queueMicrotask(() => host.AriadneConversationControl?.composerReady?.(form));
}

/** Freeze before attachment reads, resume preparation or any asynchronous dispatch. */
export function captureOptions(form: HTMLFormElement) {
  const state = states.get(form);
  return state ? { web_search: state.webSearch } : undefined;
}
export function restoreOptions(form: HTMLFormElement, options: { web_search: boolean }) {
  const state = states.get(form); if (!state) return;
  state.webSearch = options.web_search === true;
  if (state.scope) state.searchByScope.set(state.scope, state.webSearch);
  render(state);
}
export function prepareRequest(request: Request, domain: string): Request {
  if (request.phase && request.phase !== 'DISCUSS') return request;
  if (request.conversation_options) return request;
  const cached = frozen.get(request); if (cached) return cached;
  const operation = ({ CANDIDATE: 'candidate_conversation', JOB: 'job_conversation', PERSONAL: 'personal_understanding', JOB_OVERVIEW: 'job_overview' } as Record<string, string>)[domain];
  const scope = request.runtime_snapshot?.execution_settings?.scope;
  const state = [...states.values()].find(value => operations[value.form.id] === operation && runtimeFor(value).scope === scope);
  if (!state) return request;
  const options = Object.freeze({ web_search: request.runtime_snapshot?.provider === 'codex' && state.webSearch });
  const outbound = { ...request, conversation_options: options };
  frozen.set(request, outbound); return outbound;
}

function renderAll() { for (const state of states.values()) render(state); }
function mountAll() { document.querySelectorAll<HTMLFormElement>('.v1-conversation-form.has-integrated-composer').forEach(mount); }
globalThis.addEventListener('ariadne-runtime-selection', renderAll);
globalThis.addEventListener('storage', renderAll);
const localeObserver = new MutationObserver(renderAll);
localeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
document.addEventListener('visibilitychange', () => {
  for (const animation of motions.values()) if (document.hidden) animation.pause(); else animation.play();
});
reduced.addEventListener('change', () => {
  for (const animation of motions.values()) animation.complete();
  motions.clear(); renderAll();
});
globalThis.addEventListener('pagehide', event => {
  if (event.persisted) { for (const animation of motions.values()) animation.pause(); return; }
  for (const [element, animation] of motions) {
    if (element.getClientRects().length) animation.stop(); else animation.cancel();
  }
  motions.clear();
  for (const state of states.values()) { if (state.resizeFrame) cancelAnimationFrame(state.resizeFrame); state.resize.disconnect(); state.observer.disconnect(); state.busyObserver.disconnect(); }
  states.clear();
  localeObserver.disconnect();
});
globalThis.addEventListener('pageshow', event => { if (event.persisted) { renderAll(); for (const animation of motions.values()) animation.play(); } });
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountAll, { once: true });
else mountAll();
