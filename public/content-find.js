/* Local text lookup only. No Provider calls, writes or context-scope changes. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AriadneContentFind = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';
  const states = new WeakMap();
  const tr = (zh, en) => root.document?.documentElement.lang?.startsWith('en') ? en : zh;
  const normalize = value => String(value ?? '').normalize('NFKC').toLocaleLowerCase().replace(/\s+/gu, ' ').trim();
  function matches(text, query) { const body = normalize(text); return normalize(query).split(' ').filter(Boolean).every(term => body.includes(term)); }
  function mount(target, label) {
    let state = states.get(target); if (state) return state;
    const doc = target.ownerDocument;
    const panel = doc.createElement('div'); panel.className = 'v1-content-find';
    const field = doc.createElement('label'), caption = doc.createElement('span'), input = doc.createElement('input');
    caption.textContent = label; input.type = 'search'; input.maxLength = 200; input.autocomplete = 'off';
    field.append(caption, input);
    const status = doc.createElement('p'); status.className = 'v1-inline-message'; status.setAttribute('role', 'status'); status.hidden = true;
    panel.append(field, status);
    const scroll = target.closest('.v1-conversation-scroll, .v1-workspace-history');
    (scroll || target).before(panel);
    state = { target, panel, input, status, paint: () => {} }; states.set(target, state);
    input.addEventListener('input', () => state.paint());
    input.addEventListener('keydown', event => { if (event.key === 'Escape' && input.value) { event.preventDefault(); input.value = ''; state.paint(); } });
    return state;
  }
  // Follow-up records share the same plain-text find behavior; images stay untouched.
  function records(target) {
    if (!target?.ownerDocument) return;
    const state = mount(target, tr('查找求职记录', 'Find follow-up records'));
    state.paint = () => {
      state.status.hidden = !state.input.value.trim();
      const entries = [...target.querySelectorAll('.v1-journal-entry')]; let found = 0;
      for (const entry of entries) { const hit = matches(entry.textContent, state.input.value); entry.hidden = !hit; if (hit) found++; }
      state.status.textContent = state.input.value.trim() ? tr(`找到 ${found} 条记录`, `${found} records found`) : '';
    };
    state.paint();
  }
  return Object.freeze({ matches, records });
}));
