"use strict";
/* Native adaptation of the user-supplied Rare UI AiStatus / WebSearch interaction. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.AriadneConversationActivity = api;
}(globalThis, function (root) {
  let serial = 0;
  const tr = (zh, en) => root.document?.documentElement.lang?.startsWith("en") ? en : zh;
  const labels = {
    thinking: ["正在思考", "Thinking"], researching: ["正在搜索公开网页", "Researching the web"],
    analyzing: ["正在分析资料", "Analyzing"], writing: ["正在生成回答", "Writing"],
    done: ["已完成", "Done"], error: ["本轮未完成", "Failed"],
  };
  function element(doc, tag, className, text) {
    const node = doc.createElement(tag); node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function icon(doc, name) {
    const node = element(doc, "span", "v1-activity-icon"); node.dataset.icon = name; node.setAttribute("aria-hidden", "true"); return node;
  }
  function stylesheet(doc) {
    if (doc.querySelector('link[data-conversation-activity]')) return;
    const link = doc.createElement("link"); link.rel = "stylesheet"; link.href = "/conversation-activity.css?v=status-smooth-20261110";
    link.dataset.conversationActivity = ""; doc.head.append(link);
  }
  function elapsed(seconds) {
    const count = Math.max(0, Math.floor(seconds));
    return count < 60 ? `${count}s` : `${Math.floor(count / 60)}m ${String(count % 60).padStart(2, "0")}s`;
  }
  const visualCaches = new WeakMap();
  function statusVisual(doc, name) {
    const view = doc.defaultView;
    if (!view.fetch || !view.DOMParser) return Promise.resolve(null);
    let cache = visualCaches.get(doc);
    if (!cache) {
      cache = { icons: new Map(), config: view.fetch("/vi/manifest.json?v=status-smooth-20261110").then(response => {
        if (!response.ok) throw Error("STATUS_ASSET_UNAVAILABLE"); return response.json();
      }).then(manifest => manifest.components.aiStatus) };
      visualCaches.set(doc, cache);
    }
    if (!cache.icons.has(name)) cache.icons.set(name, view.fetch(`/vi/icons/${name}.svg?v=ai-status-20261110`).then(response => {
      if (!response.ok) throw Error("STATUS_ASSET_UNAVAILABLE"); return response.text();
    }).then(text => {
      const parsed = new view.DOMParser().parseFromString(text, "image/svg+xml");
      if (parsed.documentElement.localName !== "svg" || parsed.querySelector("parsererror")) throw Error("STATUS_ASSET_INVALID");
      return parsed.documentElement;
    }));
    return Promise.all([cache.config, cache.icons.get(name)]).then(([config, svg]) => ({ config, svg: doc.importNode(svg, true) }));
  }
  function createStatus(doc, options = {}) {
    stylesheet(doc);
    const view = doc.defaultView, node = element(doc, "div", "v1-ai-status");
    node.setAttribute("role", "status"); node.setAttribute("aria-atomic", "true");
    const mark = element(doc, "span", "v1-ai-status-mark"), viewport = element(doc, "span", "v1-ai-status-viewport"), row = element(doc, "span", "v1-ai-status-row");
    const stack = element(doc, "span", "v1-ai-status-label-stack"), label = element(doc, "span", "v1-ai-status-label"), detail = element(doc, "span", "v1-ai-status-detail"), time = element(doc, "span", "v1-ai-status-time");
    time.setAttribute("aria-hidden", "true"); mark.setAttribute("aria-hidden", "true"); stack.append(label); row.append(stack, detail, time); viewport.append(row); node.append(mark, viewport);
    const preference = view.matchMedia?.("(prefers-reduced-motion: reduce)");
    const reduced = () => !!preference?.matches;
    const animations = new Set(), loops = new Set();
    let state, stopped = false, disposed = false, interval = null, visible = true, iconVersion = 0, frozen, motionSpec = null, detailKey;
    let labelAnimation, leavingLabel, leavingAnimation, iconAnimation, leavingIcon, leavingIconAnimation, detailAnimation;
    const timer = options.timer !== false, suppliedElapsed = typeof options.elapsed === "number" && Number.isFinite(options.elapsed) ? Math.max(0, options.elapsed) : undefined;
    const initial = Object.hasOwn(labels, options.state) ? options.state : "thinking";
    const hasRun = !["done", "error"].includes(initial), start = view.performance.now();
    const seconds = () => suppliedElapsed ?? frozen ?? (hasRun ? (view.performance.now() - start) / 1000 : undefined);
    function animate(target, frames, settings, loop = false) {
      if (reduced() || disposed || (stopped && (doc.hidden || !visible)) || !target?.animate) return null;
      const animation = target.animate(frames, settings);
      if (!animation) return null;
      animations.add(animation); if (loop) loops.add(animation);
      animation.finished?.then(() => { animations.delete(animation); loops.delete(animation); }, () => { animations.delete(animation); loops.delete(animation); });
      if (doc.hidden || !visible) animation.pause();
      return animation;
    }
    function transition(target, project, kind = "swap") {
      const progress = motionSpec?.[`${kind}Progress`] || [0, 1];
      return animate(target, progress.map(project), { duration: motionSpec?.[`${kind}Ms`] || (kind === "icon" ? 240 : 190), easing: motionSpec ? "linear" : "cubic-bezier(.16,1,.3,1)" });
    }
    const alpha = value => Math.max(0, Math.min(1, value));
    const cancelLoops = () => { loops.forEach(animation => animation.cancel()); loops.clear(); };
    function setLabel(text) {
      if (label.textContent === text) return;
      const previous = label.textContent;
      leavingAnimation?.cancel(); leavingLabel?.remove(); leavingLabel = null;
      labelAnimation?.cancel(); label.textContent = text; label.title = text;
      if (previous && !reduced()) {
        if (label.cloneNode) {
          const ghost = label.cloneNode(true); ghost.textContent = previous; ghost.classList.add("is-leaving"); ghost.setAttribute("aria-hidden", "true"); stack.append(ghost);
          leavingLabel = ghost;
          const leaving = leavingAnimation = transition(ghost, p => ({ opacity: alpha(1 - p) }));
          if (leaving?.finished) leaving.finished.then(() => ghost.remove(), () => ghost.remove()); else ghost.remove();
        }
        labelAnimation = transition(label, p => ({ opacity: alpha(p) }));
      }
    }
    function paintTime() {
      const value = seconds(), hidden = !timer || stopped || ["done", "error"].includes(state) || value === undefined;
      if (time.hidden !== hidden) time.hidden = hidden;
      const text = !hidden ? elapsed(value) : "";
      if (time.textContent !== text) time.textContent = text;
    }
    function pause() {
      const paused = doc.hidden || !visible;
      node.dataset.paused = String(paused);
      const panel = node.closest?.(".v1-turn-feedback"); if (panel) panel.dataset.paused = String(paused);
      if (interval !== null) { view.clearInterval(interval); interval = null; }
      animations.forEach(animation => { if (paused) animation.pause(); else animation.play(); });
      if (!paused && !disposed && !stopped && timer && suppliedElapsed === undefined) { paintTime(); interval = view.setInterval(paintTime, 1000); }
    }
    function animateParts(svg, config) {
      const part = name => svg.querySelector(`[data-part="${name}"]`);
      const loop = (target, frames, settings) => animate(target, frames, { iterations: Infinity, easing: "ease-in-out", ...settings }, true);
      if (state === "thinking") {
        loop(part("sparkle"), [{ transform: "rotate(0deg) scale(1)" }, { transform: "rotate(45deg) scale(.8)" }, { transform: "rotate(90deg) scale(1)" }], { duration: 2400 });
        loop(part("twinkle"), [{ transform: "scale(.4)", opacity: .3 }, { transform: "scale(1)", opacity: 1 }, { transform: "scale(.4)", opacity: .3 }], { duration: 1200 });
      }
      if (state === "researching") loop(part("search"), ["translate(0px,-2px)", "translate(2px,0px)", "translate(0px,2px)", "translate(-2px,0px)", "translate(0px,-2px)"].map(transform => ({ transform })), { duration: 2000, easing: "linear" });
      if (state === "analyzing") for (let i = 0; i < 3; i++) loop(part(`bar-${i}`), [{ transform: "scaleY(.444444)" }, { transform: "scaleY(1.555556)" }, { transform: "scaleY(.444444)" }], { duration: 900, delay: i * 150 });
      if (state === "writing") {
        const { waveX: x, waveY: y, waveProgress: progress, drawEnd, holdEnd } = config;
        const offsets = [...progress.map((_, i) => i / (progress.length - 1) * drawEnd), holdEnd, 1];
        const wave = [...progress, 1, 1].map((p, i) => ({ strokeDashoffset: String(1 - p), opacity: i === offsets.length - 1 ? 0 : 1, offset: offsets[i] }));
        const pen = [...x, x.at(-1), x[0]].map((value, i) => ({ transform: `translate(${value}px,${[...y, y.at(-1), y[0]][i]}px)`, offset: offsets[i] }));
        loop(part("wave"), wave, { duration: config.scribbleMs, easing: "linear" }); loop(part("pen"), pen, { duration: config.scribbleMs, easing: "linear" });
      }
      if (state === "done") animate(part("check"), [{ strokeDashoffset: "1" }, { strokeDashoffset: "0" }], { duration: 600, delay: 100, easing: "cubic-bezier(.16,1,.3,1)" });
      if (state === "error") animate(part("error"), [0, -3, 3, -2, 2, 0].map(x => ({ transform: `translateX(${x}px)` })), { duration: 450, delay: 100 });
    }
    function paintIcon(entrance) {
      cancelLoops(); const version = ++iconVersion, name = `activity-${state}`;
      leavingIconAnimation?.cancel(); leavingIcon?.remove(); leavingIcon = null; iconAnimation?.cancel();
      const previous = mark.firstElementChild, glyph = icon(doc, name); glyph.classList.add("v1-ai-status-glyph");
      mark.replaceChildren(glyph);
      if (previous && entrance && !reduced()) {
        previous.classList.add("is-leaving"); mark.append(previous);
        leavingIcon = previous;
        const leaving = leavingIconAnimation = transition(previous, p => ({ opacity: alpha(1 - p), transform: `scale(${1 - .2 * p})` }), "icon");
        if (leaving?.finished) leaving.finished.then(() => previous.remove(), () => previous.remove()); else previous.remove();
      }
      if (entrance) iconAnimation = transition(glyph, p => ({ opacity: alpha(p), transform: `scale(${.8 + .2 * p})` }), "icon");
      // Geometry comes only from the versioned VI resource, never model/user markup.
      // A failed visual enhancement leaves the original mask and live status intact.
      statusVisual(doc, name).then(visual => {
        if (!visual || disposed || version !== iconVersion) return;
        motionSpec = visual.config; glyph.replaceChildren(visual.svg); glyph.classList.add("has-svg"); animateParts(visual.svg, visual.config);
      }).catch(() => {});
    }
    function setDetail(value, favicon) {
      const key = JSON.stringify([value, favicon]); if (key === detailKey) return; detailKey = key;
      detailAnimation?.cancel();
      detail.replaceChildren(); detail.hidden = !value;
      if (!value) return;
      if (typeof favicon === "string" && (/^\/(?!\/)/.test(favicon) || /^data:image\/(png|jpeg|webp);base64,[a-zA-Z0-9+/=]+$/.test(favicon))) {
        const image = doc.createElement("img"); image.src = favicon; image.alt = ""; image.draggable = false;
        image.addEventListener("error", () => { image.hidden = true; }); detail.append(image);
      }
      const text = element(doc, "span", "", value); text.title = value; detail.append(text);
      detailAnimation = transition(detail, p => ({ opacity: .7 * alpha(p) }));
    }
    function update(next, copy = null, context = {}) {
      if (disposed || stopped || !Object.hasOwn(labels, next)) return;
      const changed = next !== state, entering = state !== undefined; state = next;
      const terminal = ["done", "error"].includes(next);
      if (changed) { node.dataset.state = next; node.dataset.active = String(!terminal); node.dataset.shimmer = String(options.shimmer ?? !terminal); }
      if (changed) paintIcon(entering);
      setDetail(context.detail ?? options.detail, context.favicon ?? options.favicon);
      setLabel(copy || tr(...labels[next])); paintTime();
    }
    function detach() {
      observer?.disconnect(); mutation?.disconnect();
      doc.removeEventListener("visibilitychange", pause); view.removeEventListener("pagehide", dispose); preference?.removeEventListener?.("change", motionChanged);
    }
    function settleHiddenTerminal() {
      if (!doc.hidden && visible) return;
      // A terminal component detaches its observers. Finish finite transitions
      // now so an offscreen/background completion cannot leave paused ghosts.
      animations.forEach(animation => { try { animation.finish(); } catch (_) { animation.cancel(); } });
      node.dataset.paused = "false";
    }
    function stop(ok) {
      if (disposed || stopped) return;
      frozen = seconds();
      const duration = timer && frozen !== undefined ? elapsed(frozen) : null;
      update(ok ? "done" : "error", duration ? (ok ? tr(`已完成，用时 ${duration}`, `Worked for ${duration}`) : tr(`本轮未完成，用时 ${duration}`, `Failed after ${duration}`)) : null); stopped = true;
      if (interval !== null) view.clearInterval(interval); interval = null;
      settleHiddenTerminal(); detach();
    }
    function dispose() {
      if (disposed) return; disposed = true; ++iconVersion;
      if (interval !== null) view.clearInterval(interval); interval = null;
      animations.forEach(animation => animation.cancel()); animations.clear(); loops.clear(); detach(); node.dataset.paused = "true";
    }
    function motionChanged() {
      animations.forEach(animation => animation.cancel()); animations.clear(); loops.clear(); leavingLabel?.remove(); leavingLabel = null; paintIcon(false); pause();
    }
    const observer = view.IntersectionObserver ? new view.IntersectionObserver(entries => { visible = entries[0]?.isIntersecting !== false; pause(); }) : null;
    observer?.observe(node);
    const mutation = view.MutationObserver ? new view.MutationObserver(() => { if (!node.isConnected) dispose(); }) : null;
    mutation?.observe(doc.body, { childList: true, subtree: true });
    doc.addEventListener("visibilitychange", pause); view.addEventListener("pagehide", dispose); preference?.addEventListener?.("change", motionChanged);
    update(initial);
    if (!hasRun) {
      stopped = true; const value = seconds();
      if (timer && value !== undefined) setLabel(initial === "done" ? tr(`已完成，用时 ${elapsed(value)}`, `Worked for ${elapsed(value)}`) : tr(`本轮未完成，用时 ${elapsed(value)}`, `Failed after ${elapsed(value)}`));
      paintTime(); settleHiddenTerminal(); detach();
    } else pause();
    return { node, update, finish: stop, dispose };
  }
  function sourceView(source) {
    const url = new URL(source.url);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || typeof source.title !== "string") throw Error("SEARCH_SOURCE_INVALID");
    return { title: source.title, url: url.href, host: url.hostname.replace(/^www\./, "") };
  }
  function createSearch(doc, { sources = [], status = "done" } = {}) {
    stylesheet(doc);
    const node = element(doc, "section", "v1-web-search");
    const trigger = element(doc, "button", "v1-web-search-trigger"); trigger.type = "button";
    const globe = element(doc, "span", "v1-search-globe"); globe.append(icon(doc, "globe"));
    const label = element(doc, "span", "v1-search-label"), stack = element(doc, "span", "v1-search-stack"), chevron = icon(doc, "chevron-down");
    stack.setAttribute("aria-hidden", "true"); trigger.append(globe, label, stack, chevron);
    const body = element(doc, "div", "v1-search-body"), list = element(doc, "ol", "v1-search-sources"), note = element(doc, "p", "v1-search-boundary");
    body.id = `ariadne-web-sources-${++serial}`; trigger.setAttribute("aria-controls", body.id); body.append(list, note); node.append(trigger, body);
    let open = true, expanded = false, entries = [], phase;
    const toggle = () => { trigger.setAttribute("aria-expanded", String(open)); body.hidden = !open; node.dataset.open = String(open); };
    trigger.addEventListener("click", () => { open = !open; toggle(); });
    function render() {
      label.textContent = phase === "searching" ? tr("正在搜索公开网页", "Searching the web") : phase === "error" ? tr("本次搜索未完成", "Search incomplete") : entries.length ? tr(`${entries.length} 个网页参考来源`, `${entries.length} web sources`) : tr("未取得可用网页来源", "No usable web sources");
      node.dataset.status = phase; stack.replaceChildren();
      entries.slice(0, 4).forEach(source => stack.append(element(doc, "span", "v1-source-avatar", source.host[0].toUpperCase())));
      list.replaceChildren();
      const shown = !expanded && entries.length >= 4 ? entries.slice(0, 3) : entries;
      shown.forEach((source, index) => {
        const item = element(doc, "li", "v1-search-source"), link = element(doc, "a", "v1-source-card");
        link.href = source.url; link.target = "_blank"; link.rel = "noopener noreferrer"; link.title = source.title;
        const title = element(doc, "span", "v1-source-title", source.title), footer = element(doc, "span", "v1-source-footer");
        footer.append(element(doc, "span", "v1-source-avatar", source.host[0].toUpperCase()), element(doc, "span", "v1-source-host", source.host));
        link.append(title, footer); item.append(link); list.append(item);
      });
      if (phase === "searching") for (let i = entries.length; i < 4; i++) {
        const ghost = element(doc, "li", "v1-source-skeleton"); ghost.setAttribute("aria-hidden", "true");
        ghost.append(element(doc, "span", ""), element(doc, "span", ""), element(doc, "span", "")); list.append(ghost);
      }
      if (entries.length >= 4) {
        const item = element(doc, "li", "v1-search-source"), more = element(doc, "button", "v1-source-card v1-search-more"); more.type = "button";
        more.textContent = expanded ? tr("收起更多来源", "Show less") : tr(`再查看 ${entries.length - 3} 个来源`, `Show ${entries.length - 3} more`);
        more.addEventListener("click", () => { expanded = !expanded; render(); list.querySelector(".v1-search-more")?.focus({ preventScroll: true }); }); item.append(more); list.append(item);
      }
      note.textContent = phase === "searching" ? tr("正在查询公开网页，等待实际结果。", "Searching public pages; awaiting results.") : phase === "error" ? tr("搜索未完成，不代表网站本身不可用。", "The search did not finish; this does not mean the website is unavailable.") : tr("外部网页参考 · 不属于个人经历 · 未写入资料", "External web references · Not personal experience · No records changed");
      toggle();
    }
    function update({ sources: next = sources, status: nextStatus = phase } = {}) {
      if (!["searching", "done", "error"].includes(nextStatus) || !Array.isArray(next) || next.length > 6) throw Error("SEARCH_STATE_INVALID");
      entries = next.map(sourceView); sources = next; phase = nextStatus; render();
    }
    update({ sources, status });
    return { node, update };
  }
  return Object.freeze({ createStatus, createSearch, elapsed });
}));
