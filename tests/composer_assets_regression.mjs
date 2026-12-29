import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../public/conversation-ui-domain.js', import.meta.url), 'utf8');
const boot = () => {
  const appended = [];
  const document = { readyState: 'loading', createElement: tag => ({ tag }),
    head: { append: node => appended.push(node) }, addEventListener() {} };
  const context = { document };
  context.globalThis = context;
  vm.runInNewContext(source, context);
  return { appended, context };
};
const { appended } = boot();
assert.equal(appended.length, 1, 'the adapter must wait while styles are pending');
assert.equal(appended[0].tag, 'link');
assert.match(appended[0].href, /ai-composer\.css\?v=consent-once-20261110&layout=20261111$/);
appended[0].onload();
assert.equal(appended.length, 2);
assert.match(appended[1].src, /ai-composer\.js\?v=consent-once-20261110$/);
const failed = boot();
failed.appended[0].onerror?.();
assert.equal(failed.appended.length, 1, 'a failed stylesheet must not create an unstyled toolbar');
const css = fs.readFileSync(new URL('../public/ai-composer.css', import.meta.url), 'utf8');
assert.match(css, /^@import url\("\/vi\/tokens\.css\?v=consent-once-20261110"\);/,
  'the new component must not rely on an older host stylesheet token import');
for (const page of ['personal-import', 'candidate-detail', 'jd-import', 'job-detail', 'personal-understanding', 'job-overview']) {
  const html = fs.readFileSync(new URL(`../public/${page}.html`, import.meta.url), 'utf8');
  assert.match(html, /conversation-ui-domain\.js\?v=status-smooth-20261110/);
  for (const asset of ['activity', 'feedback']) assert.ok(html.includes(`/conversation-${asset}.css?v=status-smooth-20261110`), 'waiting styles load before the first stream, without an unstyled frame');
  for (const module of ['activity', 'control', 'turn-transport']) assert.ok(html.includes(`/conversation-${module}.js?v=status-smooth-20261110`));
  if (page !== 'job-detail') assert.doesNotMatch(html, /content-find\.(js|css)/);
}
const adapter = fs.readFileSync(new URL('../ui/ai-composer/src/index.ts', import.meta.url), 'utf8');
assert.doesNotMatch(adapter, /modeButton\('deep'|toggleDeep|DeepMind/);
assert.doesNotMatch(css, /\.v1-deep-mode/);
console.log('composer assets: CSS dependency order, failed loading, fresh VI tokens and removed conversation find PASS');
