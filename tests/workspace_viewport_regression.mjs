import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';

const ProductShell = createRequire(import.meta.url)('../public/product-shell-domain.js');
const read = name => fs.readFileSync(new URL('../public/' + name, import.meta.url), 'utf8');
const classes = (...initial) => {
  const values = new Set(initial);
  return { contains: value => values.has(value), add: value => values.add(value),
    remove: value => values.delete(value), toggle: (value, on) => on ? values.add(value) : values.delete(value) };
};
function fixture() {
  const frames = [], focus = [], page = { scrollTop: 247, scrollLeft: 18 };
  const originalFocus = { focus: () => focus.push('restore') };
  const view = { requestAnimationFrame: callback => frames.push(callback) };
  view.parent = view;
  const document = { activeElement: originalFocus, defaultView: view,
    body: { classList: classes() }, querySelector: selector => selector === '.v1-import-shell' ? page : null };
  const layer = { classList: classes('hidden'), focus: options => focus.push(options) };
  const workspace = { document, layer, source: {}, processing: {}, content: {},
    save: {}, saveStatus: {}, contentPane: { classList: classes('is-detail') } };
  const modelWorkspaceUi = { setProcessingState() {} };
  const show = options => ProductShell.showWorkspace(workspace, {
    source_name: 'a'.repeat(240) + '.png', model_workspace_ui: modelWorkspaceUi, ...options,
  });
  return { document, workspace, page, frames, focus, originalFocus, show,
    flush: () => { while (frames.length) frames.shift()(); } };
}

const embedded = fixture();
assert.equal(embedded.show({ embedded: true, processing: true }), embedded.originalFocus);
assert.equal(embedded.page.scrollTop, 0);
assert.equal(embedded.page.scrollLeft, 0);
embedded.flush();
assert.deepEqual(embedded.focus, [{ preventScroll: true }]);
const editing = { id: 'user-current-input' };
embedded.document.activeElement = editing;
embedded.show({ embedded: true, processing: false });
embedded.flush();
assert.equal(embedded.document.activeElement, editing);
assert.equal(embedded.focus.length, 1, 'finishing understanding must not refocus the workspace');
const closing = fixture();
closing.show({ embedded: true });
ProductShell.hideWorkspace(closing.workspace, { embedded: true });
closing.flush();
assert.deepEqual(closing.focus, [], 'a queued focus must not revive a hidden workspace');
const standalone = fixture();
standalone.show({ embedded: false });
assert.equal(standalone.page.scrollTop, 247, 'a standalone modal preserves the background import position');

const styles = read('styles.css'), composer = read('ai-composer.css');
assert.match(styles, /\.v1-workspace-content-pane,\.v1-ariadne-pane \{[^}]*min-width: 0;/);
assert.match(styles, /\.v1-ariadne-pane \{[^}]*grid-template-columns: minmax\(0,1fr\);/);
assert.match(styles, /\.v1-workspace-panels \{[^}]*height: 100%;[^}]*padding: var\(--vi-space-12\);/);
assert.match(styles, /\.v1-ariadne-pane > \.v1-composer-dock \{[^}]*padding: var\(--vi-space-12\) var\(--vi-space-24\) var\(--vi-space-24\);/);
assert.match(composer, /\.v1-composer-toolbar > button\[type="submit"\] \{ font-size: 0; \}/);
assert.match(composer, /button\[type="submit"\]::before \{ flex: 0 0 var\(--vi-space-20\);/);
for (const [page, form] of [['personal-import', 'candidate-workspace-composer'], ['jd-import', 'job-workspace-composer']]) {
  const html = read(page + '.html'), markup = html.match(new RegExp(`<form id="${form}"[\\s\\S]*?</form>`))[0];
  assert.match(markup, /<button type="submit" aria-label="[^\"]+"><\/button>/);
}
for (const page of ['personal-import', 'jd-import', 'candidate-detail', 'job-detail', 'personal-understanding', 'job-overview']) {
  const html = read(page + '.html');
  for (const asset of ['styles.css', 'conversation-ui-domain.js']) {
    const reference = html.match(new RegExp(`(?:href|src)="/${asset.replace('.', '\\.')}[^\"]*"`))[0];
    assert.ok(reference.includes('&amp;layout=20261111'), page + ' must load the shared layout update');
  }
}
console.log('PASS workspace viewport: scrolled embedded transition, stable ready-state focus, closed-view guard, standalone position, icon-only send, shared gutters and cache versions');
