import assert from "node:assert/strict";

export function assertCurrentConversationScripts(html) {
  const scripts = [...html.replace(/<!--[\s\S]*?-->/g, "").matchAll(/<script\s+src="([^"]+)"\s*>\s*<\/script>/g)]
    .map(match => new URL(match[1].replaceAll("&amp;", "&"), "https://ariadne.test"));
  const loaded = pathname => {
    const matches = scripts.map((url, index) => ({ url, index })).filter(item => item.url.pathname === pathname);
    assert.equal(matches.length, 1, `${pathname} must be loaded once as an executable script`);
    assert.equal(matches[0].url.origin, "https://ariadne.test", `${pathname} must use the local module`);
    return matches[0];
  };
  const pages = loaded("/v1-pages.js"), ui = loaded("/conversation-ui-domain.js"), shell = loaded("/product-shell-domain.js"), navigation = loaded("/page-navigation.js");
  for (const { url } of [pages, ui]) {
    assert.deepEqual(url.searchParams.getAll("v"), [url.pathname === "/v1-pages.js" ? "understanding-consistency-20261014" : "status-smooth-20261110"]);
    assert.deepEqual(url.searchParams.getAll("resume-stage"), url.pathname === "/v1-pages.js" ? ["1"] : []);
  }
  assert(navigation.index < pages.index, "navigation must load before page bindings");
  assert(ui.index < pages.index, "shared conversation UI must load before the page binding");
  assert(shell.index < pages.index, "shared product shell must load before the page binding");
}
