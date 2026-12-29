"use strict";

// Page navigation owns presentation and frame lifecycle; domains own all data.
(function (root) {
  function create({ page, isEmbeddedDetail = false, refreshLibrary = async () => {} }) {
  function installMenuBehavior() {
    document.addEventListener("click", (event) => {
      document.querySelectorAll(".v1-menu[open]").forEach((menu) => {
        if (!menu.contains(event.target)) menu.removeAttribute("open");
      });
    });
  }

  function installMiniSidebar() {
    if (isEmbeddedDetail) return;
    const activeSection = page === "candidate-detail" || page === "personal-import" || page === "personal-understanding" ? "personal" : page === "job-detail" || page === "job-import" || page === "job-overview" ? "jd" : page;
    const items = [
      ...(globalThis.AriadneProduct?.kind === "skill" ? [] : [{ id: "runtime", label: "连接设置", href: "/index.html", width: 84, base: 8 }]),
      { id: "workspace", label: "工作空间", href: "/workspace.html", width: 106, base: 8 },
      { id: "personal", label: "个人资料", href: "/personal-information.html", width: 104, base: 8 },
      { id: "jd", label: "职位描述", href: "/jd.html", width: 84, base: 8 },
    ];
    const markup = `<nav class="v1-mini-sidebar" aria-label="快捷导航">
      <div class="v1-mini-rail">
        ${items.map((item) => `<a class="v1-mini-item" data-mini-label="${item.label}" data-mini-width="${item.width}" data-mini-base="${item.base}" href="${item.href}" aria-label="${item.label}"${activeSection === item.id ? ' aria-current="page"' : ""}><span aria-hidden="true"></span></a>`).join("")}
        <div class="v1-mini-tooltip" aria-hidden="true"><span></span></div>
      </div>
    </nav>`;
    document.body.insertAdjacentHTML("afterbegin", markup);
    const sidebar = document.querySelector(".v1-mini-sidebar");
    const rail = sidebar.querySelector(".v1-mini-rail");
    const tooltip = sidebar.querySelector(".v1-mini-tooltip");
    const tooltipText = tooltip.querySelector("span");
    const navItems = [...sidebar.querySelectorAll(".v1-mini-item")];
    const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const influenceRadius = 13;
    let activeItem = null;
    let animationFrame = null;
    const states = navItems.map((item) => {
      const baseWidth = Number(item.dataset.miniBase);
      const restWidth = item.getAttribute("aria-current") === "page" ? baseWidth + 10 : baseWidth;
      const restOpacity = item.getAttribute("aria-current") === "page" ? 0.96 : 0.2;
      return {
        baseWidth, restWidth, width: restWidth, widthVelocity: 0, targetWidth: restWidth,
        opacity: restOpacity, opacityVelocity: 0, targetOpacity: restOpacity,
        scaleY: 0.76, scaleVelocity: 0, targetScaleY: 0.76,
      };
    });

    function showFor(item) {
      if (activeItem === item && tooltip.dataset.visible === "true") return;
      activeItem = item;
      rail.style.setProperty("--mini-tip-y", `${item.offsetTop + item.offsetHeight / 2}px`);
      tooltipText.textContent = item.dataset.miniLabel;
      const translatedWidth = Math.ceil(tooltipText.scrollWidth) + 28;
      rail.style.setProperty("--mini-tip-width", `${Math.max(Number(item.dataset.miniWidth), translatedWidth)}px`);
      tooltip.dataset.visible = "true";
      navItems.forEach((entry) => entry.classList.toggle("is-nearest", entry === item));
      tooltipText.getAnimations?.().forEach((animation) => animation.cancel());
      tooltipText.animate?.([
        { opacity: 0.12, filter: "blur(7px)", transform: "translateX(-5px)" },
        { opacity: 1, filter: "blur(0)", transform: "translateX(0)" },
      ], { duration: 220, easing: "cubic-bezier(.2,.82,.2,1)", fill: "both" });
    }

    function hideLabel() {
      activeItem = null;
      tooltip.dataset.visible = "false";
      navItems.forEach((entry) => entry.classList.remove("is-nearest"));
    }

    function spring(state, valueKey, velocityKey, targetKey) {
      if (prefersReducedMotion) {
        state[valueKey] = state[targetKey];
        state[velocityKey] = 0;
        return false;
      }
      state[velocityKey] = (state[velocityKey] + (state[targetKey] - state[valueKey]) * 0.17) * 0.72;
      state[valueKey] += state[velocityKey];
      const moving = Math.abs(state[velocityKey]) > 0.002 || Math.abs(state[targetKey] - state[valueKey]) > 0.002;
      if (!moving) state[valueKey] = state[targetKey];
      return moving;
    }

    function renderSpringFrame() {
      let moving = false;
      states.forEach((state, index) => {
        moving = spring(state, "width", "widthVelocity", "targetWidth") || moving;
        moving = spring(state, "opacity", "opacityVelocity", "targetOpacity") || moving;
        moving = spring(state, "scaleY", "scaleVelocity", "targetScaleY") || moving;
        const dash = navItems[index].querySelector("span");
        dash.style.width = `${state.width.toFixed(3)}px`;
        dash.style.opacity = state.opacity.toFixed(3);
        dash.style.transform = `scaleY(${state.scaleY.toFixed(3)})`;
      });
      animationFrame = moving ? window.requestAnimationFrame(renderSpringFrame) : null;
    }

    function startSpring() {
      if (animationFrame == null) animationFrame = window.requestAnimationFrame(renderSpringFrame);
    }

    function updateDistanceField(localY) {
      rail.classList.add("is-expanded");
      let nearestIndex = -1;
      let nearestDistance = Number.POSITIVE_INFINITY;
      navItems.forEach((item, index) => {
        const distance = Math.abs(localY - (item.offsetTop + item.offsetHeight / 2));
        if (distance < nearestDistance) { nearestDistance = distance; nearestIndex = index; }
        const influence = Math.exp(-0.5 * (distance / influenceRadius) ** 2);
        states[index].targetWidth = states[index].restWidth + (38 - states[index].restWidth) * influence;
        states[index].targetOpacity = Math.max(item.getAttribute("aria-current") === "page" ? 0.96 : 0.2, 0.2 + 0.8 * influence);
        states[index].targetScaleY = 0.76 + 0.32 * influence;
      });
      if (nearestIndex >= 0) showFor(navItems[nearestIndex]);
      startSpring();
    }

    function resetDistanceField() {
      rail.classList.remove("is-expanded");
      states.forEach((state, index) => {
        state.targetWidth = state.restWidth;
        state.targetOpacity = navItems[index].getAttribute("aria-current") === "page" ? 0.96 : 0.2;
        state.targetScaleY = 0.76;
      });
      hideLabel();
      startSpring();
    }

    function navigateFromMiniLabel(event, item) {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const destination = item.href;
      if (!destination || item.getAttribute("aria-current") === "page") { event.preventDefault(); return; }
      event.preventDefault();
      showFor(item);
      navigateWithPageFade(destination);
    }

    navItems.forEach((item) => {
      const state = states[navItems.indexOf(item)];
      const dash = item.querySelector("span");
      dash.style.width = `${state.width}px`;
      dash.style.opacity = state.opacity;
      dash.style.transform = `scaleY(${state.scaleY})`;
      item.addEventListener("focus", () => updateDistanceField(item.offsetTop + item.offsetHeight / 2));
      item.addEventListener("blur", resetDistanceField);
      item.addEventListener("click", (event) => navigateFromMiniLabel(event, item));
    });
    rail.addEventListener("pointerenter", () => rail.classList.add("is-expanded"));
    rail.addEventListener("pointermove", (event) => updateDistanceField(event.clientY - rail.getBoundingClientRect().top));
    rail.addEventListener("pointerleave", resetDistanceField);
  }

  const CARD_ROUTE_KEY = "job-radar-v1-card-route";
  const safeSession = {
    get() { try { return JSON.parse(sessionStorage.getItem(CARD_ROUTE_KEY) || "null"); } catch (_error) { return null; } },
    set(value) { try { sessionStorage.setItem(CARD_ROUTE_KEY, JSON.stringify(value)); } catch (_error) { /* Motion remains optional. */ } },
    remove() { try { sessionStorage.removeItem(CARD_ROUTE_KEY); } catch (_error) { /* Motion remains optional. */ } },
  };
  const routeKey = (url) => {
    const params = new URLSearchParams(url.search);
    params.delete("v");
    const search = params.toString();
    return `${url.pathname}${search ? `?${search}` : ""}`;
  };
  const currentRoute = () => routeKey(new URL(window.location.href));
  const routeFor = (href) => routeKey(new URL(href, window.location.href));
  const transitionSourceSelector = ".v1-candidate-card, .v1-add-guide-card";
  const pageFadeSourceSelector = "a[href]";
  const pagePaperColor = () => getComputedStyle(document.body).getPropertyValue("--paper").trim() || "#f7f7f9";

  let pageFadeTimer = null;
  function pageFadeDestination(source) {
    if (!source || source.matches(transitionSourceSelector) || source.hasAttribute("download")) return null;
    const target = source.getAttribute("target");
    if (target && target.toLowerCase() !== "_self") return null;
    let destination;
    try { destination = new URL(source.getAttribute("href"), window.location.href); }
    catch (_error) { return null; }
    if (destination.origin !== window.location.origin || !/^(?:\/|.*\.html)$/.test(destination.pathname)) return null;
    if (destination.pathname === window.location.pathname && destination.search === window.location.search) return null;
    return destination.href;
  }

  function navigateWithPageFade(destination) {
    if (pageFadeTimer !== null) return;
    safeSession.remove();
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) { window.location.assign(destination); return; }
    document.body.classList.add("v1-route-leaving");
    pageFadeTimer = window.setTimeout(() => window.location.assign(destination), 320);
  }

  function restorePageFade(event) {
    window.clearTimeout(pageFadeTimer);
    pageFadeTimer = null;
    document.body.classList.remove("v1-route-leaving");
    if (!event.persisted) return;
    const shell = document.querySelector(".v1-page-shell");
    if (!shell) return;
    shell.style.animation = "none";
    void shell.offsetWidth;
    shell.style.animation = "";
  }

  function installDetailCardOverlay() {
    if (isEmbeddedDetail || !["personal", "jd", "workspace"].includes(page)) return;
    const aboutWorkspace = page === "workspace";
    const importCopy = page === "jd"
      ? Object.freeze({ title: "添加职位描述", close: "关闭添加职位描述", workspace: "职位描述" })
      : Object.freeze({ title: "添加个人材料", close: "关闭添加个人材料", workspace: "候选人信息" });
    document.body.insertAdjacentHTML("beforeend", `<div class="v1-detail-overlay hidden" aria-hidden="true">
      <button class="v1-detail-overlay-backdrop v1-sheet-backdrop" type="button" aria-label="关闭详情"></button>
      <section class="v1-detail-overlay-surface" role="dialog" aria-modal="true" aria-label="资料详情" tabindex="-1">
        <div class="v1-detail-overlay-preview" aria-hidden="true"></div>
        <div class="v1-detail-overlay-content">
          <header><button class="v1-detail-overlay-close" type="button" aria-label="关闭详情"></button><p></p><span class="v1-detail-overlay-header-actions"><button class="v1-detail-overlay-edit" type="button" aria-label="编辑当前内容">编辑</button><button class="v1-detail-overlay-workspace-close hidden" type="button" aria-label="关闭导入">×</button></span></header>
          <iframe title="本地资料详情"></iframe>
          <div class="v1-about-copy hidden">
            <h1><span class="v1-about-name">Ariadne</span><span class="v1-about-name-zh">衡</span></h1>
            <p class="v1-about-intro">先理解你，再理解机会。</p>
            <p><a class="runtime-back-link" href="https://ariadne.kai-nex.com/#skill" target="_blank" rel="noopener">安装 Ariadne Skill · Mac 独立窗口</a></p>
            <p>Ariadne · 衡是一个帮助你探索职业方向的工具。它理解你的经历与作品，也理解你选择的职位，帮你看清两者的关系。</p>
            <p>在个人资料中点击「了解我」，围绕过去的项目与经历逐步了解你；在职位描述中点击「了解职位概况」，汇总所有 JD 的职责、要求与差异。想讨论自己与某个职位的关系，可以进入该职位详情。</p>
            <p>原件、资料和对话保存在本机或当前浏览器。选择 API 模型并确认发送后，本次材料和 API Key 会经当前 Ariadne 服务转发给模型服务商；网页版经过网站服务器。Key 不在服务端持久保存，上传材料仅作临时处理；结果会短暂保留在内存中以处理重试。本地 Skill 使用 Codex，材料由你自己的电脑发送给 OpenAI。</p>
          </div>
        </div>
      </section>
    </div>`);
    const overlay = document.querySelector(".v1-detail-overlay");
    const backdrop = overlay.querySelector(".v1-detail-overlay-backdrop");
    const surface = overlay.querySelector(".v1-detail-overlay-surface");
    const preview = overlay.querySelector(".v1-detail-overlay-preview");
    preview.inert = true;
    const content = overlay.querySelector(".v1-detail-overlay-content");
    const title = content.querySelector("header p");
    const closeButton = overlay.querySelector(".v1-detail-overlay-close");
    const editButton = overlay.querySelector(".v1-detail-overlay-edit");
    const workspaceCloseButton = overlay.querySelector(".v1-detail-overlay-workspace-close");
    const frame = overlay.querySelector("iframe");
    const aboutCopy = overlay.querySelector(".v1-about-copy");
    function alignAboutBrand() {
      if (!aboutWorkspace) return;
      const english = aboutCopy.querySelector(".v1-about-name");
      const chinese = aboutCopy.querySelector(".v1-about-name-zh");
      const context = document.createElement("canvas").getContext("2d");
      if (!context) return;
      const measure = (element) => {
        context.font = getComputedStyle(element).font;
        return context.measureText(element.textContent);
      };
      const latin = measure(english);
      const reference = measure(chinese);
      const latinHeight = latin.actualBoundingBoxAscent + latin.actualBoundingBoxDescent;
      const chineseHeight = reference.actualBoundingBoxAscent + reference.actualBoundingBoxDescent;
      if (!(latinHeight > 0 && chineseHeight > 0)) return;
      // Match the painted glyph bounds without stretching either writing system.
      const size = parseFloat(getComputedStyle(chinese).fontSize) * latinHeight / chineseHeight;
      chinese.style.fontSize = `${size}px`;
      const adjusted = measure(chinese);
      chinese.style.transform = `translateY(${latin.actualBoundingBoxDescent - adjusted.actualBoundingBoxDescent}px)`;
    }
    if (aboutWorkspace) {
      document.fonts?.ready.then(alignAboutBrand);
      document.fonts?.addEventListener("loadingdone", alignAboutBrand);
      window.addEventListener("resize", alignAboutBrand);
    }
    const pageShell = document.querySelector(".v1-page-shell");
    const wasPageInert = pageShell?.inert || false;
    if (aboutWorkspace) {
      overlay.classList.add("is-about");
      closeButton.classList.replace("v1-detail-overlay-close", "v1-back");
      backdrop.setAttribute("aria-label", "关闭介绍，返回工作空间");
      backdrop.tabIndex = -1;
    }
    const surfaceControls = window.JobRadarFloatingWindow?.mount(surface, {
      dragHandle: content.querySelector("header"),
      minWidth: 520,
      minHeight: 400,
      margin: 10,
    });
    let sourceCard = null;
    let surfaceAnimation = null;
    let closing = false;
    let revealTimer = null;
    let afterClose = null;
    let aboutKeyboardInteraction = false;
    let aboutReturnWordmark = null;
    let aboutFadeAnimation = null;
    let frameConversationActive = false;
    let retainedFrameUrl = null;
    const aboutMotion = getComputedStyle(overlay);
    const aboutOpenDuration = parseFloat(aboutMotion.getPropertyValue("--vi-motion-about-open")) || 900;
    const aboutCloseDuration = parseFloat(aboutMotion.getPropertyValue("--vi-motion-about-close")) || 800;
    const aboutEasing = aboutMotion.getPropertyValue("--vi-ease-about").trim() || "cubic-bezier(.4,0,.2,1)";

    // Keep the final layout throughout motion; only composite its position and scale.
    function aboutTransform(from, to) {
      const scale = Math.min(to.width / from.width, to.height / from.height);
      return `translate(${to.left + to.width / 2 - from.left - from.width / 2}px, ${to.top + to.height / 2 - from.top - from.height / 2}px) scale(${scale})`;
    }

    function prepareAboutReturn() {
      const heading = aboutCopy.querySelector("h1");
      const origin = heading.querySelector(".v1-about-name");
      const start = origin.getBoundingClientRect();
      const end = sourceCard.getBoundingClientRect();
      const startStyle = getComputedStyle(origin);
      const endStyle = getComputedStyle(sourceCard);
      const typographyFrame = (rect, style) => ({
        left: `${rect.left}px`, top: `${rect.top}px`, fontSize: style.fontSize,
        fontWeight: style.fontWeight, letterSpacing: style.letterSpacing,
        lineHeight: style.lineHeight === "normal" ? `${rect.height}px` : style.lineHeight,
      });
      const first = typographyFrame(start, startStyle);
      const last = typographyFrame(end, endStyle);
      // Early dismissal can interrupt a scaled opening frame.
      const paintedScale = surface.getBoundingClientRect().width / surface.offsetWidth;
      for (const property of ["fontSize", "letterSpacing", "lineHeight"]) {
        first[property] = `${parseFloat(first[property]) * paintedScale}px`;
      }
      // Freeze the content geometry: fading copy must not wrap into the shrinking surface.
      content.style.width = `${content.offsetWidth}px`;
      content.style.height = `${content.offsetHeight}px`;
      aboutReturnWordmark = document.createElement("span");
      aboutReturnWordmark.className = "v1-wordmark v1-about-return-wordmark";
      aboutReturnWordmark.textContent = sourceCard.textContent;
      aboutReturnWordmark.setAttribute("aria-hidden", "true");
      Object.assign(aboutReturnWordmark.style, last);
      overlay.append(aboutReturnWordmark);
      heading.style.visibility = "hidden";
      const opacity = getComputedStyle(surface).opacity;
      aboutReturnWordmark.animate([{ ...first, opacity }, { ...last, opacity: 1 }], { duration: aboutCloseDuration, easing: aboutEasing, fill: "both" });
      // Fade the paper before it reaches wordmark size, so no tiny box trails the title.
      aboutFadeAnimation = surface.animate([{ opacity }, { opacity: 0, offset: 0.65 }, { opacity: 0 }], { duration: aboutCloseDuration, easing: aboutEasing, fill: "both" });
    }

    function setImportOverlayView(view = "import") {
      const workspace = view === "workspace";
      overlay.classList.toggle("is-import-workspace", workspace);
      closeButton.setAttribute("aria-label", workspace ? "返回导入" : importCopy.close);
      workspaceCloseButton.setAttribute("aria-label", importCopy.close);
      title.textContent = workspace ? importCopy.workspace : importCopy.title;
      workspaceCloseButton.classList.toggle("hidden", !workspace);
    }

    function targetRect() {
      const viewportWidth = window.visualViewport?.width || window.innerWidth;
      const viewportHeight = window.visualViewport?.height || window.innerHeight;
      const compact = viewportWidth < 760;
      if (aboutWorkspace) {
        const width = Math.min(620, viewportWidth * 0.92);
        const height = Math.min(480, viewportHeight * 0.86);
        return { left: (viewportWidth - width) / 2, top: (viewportHeight - height) / 2, width, height };
      }
      const skillWorkspace = globalThis.AriadneProduct?.kind === "skill";
      const width = viewportWidth * (compact ? 0.94 : skillWorkspace ? 0.92 : 0.8);
      const height = viewportHeight * (compact ? 0.9 : 0.8);
      return { left: (viewportWidth - width) / 2, top: (viewportHeight - height) / 2, width, height };
    }

    function rectFrame(rect, radius) {
      return { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`, borderRadius: radius };
    }

    function openOverlay(card) {
      if (sourceCard || closing) return;
      surfaceControls?.reset();
      sourceCard = card;
      const isImport = card.matches(".v1-add-guide-card");
      editButton.classList.toggle("hidden", isImport || aboutWorkspace);
      editButton.disabled = isImport || aboutWorkspace;
      const sourceRect = card.getBoundingClientRect();
      const destinationRect = targetRect();
      const sourceRadius = getComputedStyle(card).borderRadius;
      // Job metadata and link spacing belong to the tracked-card wrapper.
      // Preserve that layout context in the visual copy used for the handoff.
      const clone = (card.closest(".v1-job-tracked-card") || card).cloneNode(true);
      clone.removeAttribute("href");
      clone.removeAttribute("data-transition-key");
      clone.querySelectorAll("[id]").forEach((node) => node.removeAttribute("id"));
      clone.querySelectorAll("[href], [data-job-stage], [data-transition-key]").forEach((node) => {
        node.removeAttribute("href");
        node.removeAttribute("data-job-stage");
        node.removeAttribute("data-transition-key");
      });
      if (isImport) {
        card.classList.add("v1-transition-light");
        clone.classList.add("v1-transition-light");
      }
      preview.replaceChildren(clone);
      title.textContent = card.querySelector("h3, b")?.textContent || "资料详情";
      overlay.dataset.overlayKind = isImport ? "import" : "detail";
      if (isImport) setImportOverlayView("import");
      else {
        overlay.classList.remove("is-import-workspace");
        closeButton.setAttribute("aria-label", "关闭详情");
        workspaceCloseButton.setAttribute("aria-label", "关闭导入");
        workspaceCloseButton.classList.add("hidden");
      }
      surface.setAttribute("aria-label", isImport ? title.textContent : "资料详情");
      frame.title = isImport ? title.textContent : "资料详情";
      frame.classList.toggle("hidden", aboutWorkspace);
      aboutCopy.classList.toggle("hidden", !aboutWorkspace);
      if (aboutWorkspace) {
        title.textContent = "关于";
        surface.setAttribute("aria-label", "关于 Ariadne · 衡");
        closeButton.setAttribute("aria-label", "返回工作空间");
        sourceCard.setAttribute("aria-expanded", "true");
        if (pageShell) pageShell.inert = true;
        aboutCopy.scrollTop = 0;
      }
      overlay.classList.remove("hidden", "is-content-ready", "is-closing");
      if (aboutWorkspace) alignAboutBrand();
      overlay.setAttribute("aria-hidden", "false");
      document.body.classList.add("v1-detail-overlay-open");
      Object.assign(surface.style, rectFrame(destinationRect, "28px"));
      sourceCard.style.visibility = "hidden";
      const detailUrl = new URL(card.href, window.location.href);
      detailUrl.searchParams.set("embed", "1");
      detailUrl.searchParams.delete("v");
      const reuseRetainedFrame = !aboutWorkspace && retainedFrameUrl === detailUrl.href && frame.src === detailUrl.href;
      frame.onload = aboutWorkspace ? null : () => {
        window.clearTimeout(revealTimer);
        revealTimer = window.setTimeout(() => {
          if (!closing && sourceCard) overlay.classList.add("is-content-ready");
        }, 260);
      };
      if (aboutWorkspace) {
        overlay.classList.add("is-content-ready");
      } else if (reuseRetainedFrame) {
        // Keep the frame and re-read the workspace/recipient acceptance on return.
        frame.contentWindow?.AriadneConversationEntry?.resetVisit();
        overlay.classList.add("is-content-ready");
      } else {
        retainedFrameUrl = detailUrl.href;
        frameConversationActive = false;
        frame.src = detailUrl.href;
      }
      backdrop.animate([{ opacity: 0 }, { opacity: 1 }], { duration: aboutWorkspace ? aboutOpenDuration : 320, easing: aboutWorkspace ? aboutEasing : "ease", fill: "both" });
      surfaceAnimation = aboutWorkspace ? surface.animate([
        { transform: aboutTransform(destinationRect, sourceRect) },
        { transform: "none" },
      ], { duration: aboutOpenDuration, easing: aboutEasing, fill: "both" }) : surface.animate([
        rectFrame(sourceRect, sourceRadius),
        rectFrame(destinationRect, "28px"),
      ], { duration: 540, easing: "cubic-bezier(.16,1,.3,1)", fill: "both" });
      if (aboutWorkspace && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        backdrop.getAnimations().forEach((animation) => animation.finish());
        surfaceAnimation.finish();
      }
      surfaceAnimation.finished.then(() => {
        if (!closing) { surfaceAnimation.cancel(); surfaceAnimation = null; (aboutWorkspace ? closeButton : surface).focus({ preventScroll: true }); }
      }).catch(() => {});
    }

    function finishClose() {
      const finishedSource = sourceCard;
      const completion = afterClose;
      surfaceAnimation?.cancel();
      aboutFadeAnimation?.cancel();
      aboutFadeAnimation = null;
      aboutReturnWordmark?.remove();
      aboutReturnWordmark = null;
      content.style.width = "";
      content.style.height = "";
      aboutCopy.querySelector("h1").style.visibility = "";
      backdrop.getAnimations().forEach((animation) => animation.cancel());
      frame.onload = null;
      if (!frameConversationActive) {
        frame.src = "about:blank";
        retainedFrameUrl = null;
      }
      preview.replaceChildren();
      overlay.classList.add("hidden");
      overlay.classList.remove("is-content-ready", "is-closing");
      overlay.classList.remove("is-import-workspace");
      delete overlay.dataset.overlayKind;
      overlay.setAttribute("aria-hidden", "true");
      document.body.classList.remove("v1-detail-overlay-open");
      surfaceControls?.reset();
      if (finishedSource) {
        if (aboutWorkspace) {
          if (pageShell) pageShell.inert = wasPageInert;
          finishedSource.setAttribute("aria-expanded", "false");
          finishedSource.classList.toggle("is-pointer-return", !aboutKeyboardInteraction);
        }
        finishedSource.style.visibility = "";
        finishedSource.focus({ preventScroll: true });
        if (finishedSource.matches(".v1-add-guide-card")) window.requestAnimationFrame(() => finishedSource.classList.remove("v1-transition-light"));
      }
      sourceCard = null;
      surfaceAnimation = null;
      closing = false;
      afterClose = null;
      if (completion) Promise.resolve(completion()).catch((error) => console.error("Unable to refresh imported cards", error));
    }

    function closeOverlay() {
      if (!sourceCard || closing) return;
      closing = true;
      window.clearTimeout(revealTimer);
      if (aboutWorkspace) prepareAboutReturn();
      overlay.classList.add("is-closing");
      const currentRect = surface.getBoundingClientRect();
      const currentTransform = getComputedStyle(surface).transform;
      const currentShadow = getComputedStyle(surface).boxShadow;
      const destinationRect = sourceCard.getBoundingClientRect();
      const destinationStyle = getComputedStyle(sourceCard);
      const destinationRadius = destinationStyle.borderRadius;
      const destinationShadow = destinationStyle.boxShadow;
      surfaceAnimation?.cancel();
      const backdropOpacity = getComputedStyle(backdrop).opacity;
      backdrop.getAnimations().forEach((animation) => animation.cancel());
      backdrop.animate([{ opacity: backdropOpacity }, { opacity: 0 }], { duration: aboutWorkspace ? aboutCloseDuration : 360, easing: aboutWorkspace ? aboutEasing : "ease", fill: "both" });
      surfaceAnimation = aboutWorkspace ? surface.animate([
        { transform: currentTransform },
        { transform: aboutTransform(surface.getBoundingClientRect(), destinationRect) },
      ], { duration: aboutCloseDuration, easing: aboutEasing, fill: "both" }) : surface.animate([
        { ...rectFrame(currentRect, "28px"), boxShadow: currentShadow },
        { ...rectFrame(destinationRect, destinationRadius), boxShadow: destinationShadow },
      ], { duration: 480, easing: "cubic-bezier(.16,1,.3,1)", fill: "both" });
      if (aboutWorkspace && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        backdrop.getAnimations().forEach((animation) => animation.finish());
        aboutReturnWordmark?.getAnimations().forEach((animation) => animation.finish());
        aboutFadeAnimation?.finish();
        surfaceAnimation.finish();
      }
      surfaceAnimation.finished.then(finishClose).catch(finishClose);
    }

    document.addEventListener("click", (event) => {
      const card = aboutWorkspace ? event.target.closest(".v1-wordmark[data-about-trigger]") : event.target.closest(".v1-candidate-card, .v1-add-guide-card");
      if (!aboutWorkspace && !card?.matches("a[href]")) return;
      if (!card || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (aboutWorkspace) {
        aboutKeyboardInteraction = event.detail === 0;
        card.classList.remove("is-pointer-return");
      }
      safeSession.remove();
      if (!aboutWorkspace && window.matchMedia("(prefers-reduced-motion: reduce)").matches) { window.location.assign(card.href); return; }
      openOverlay(card);
    });
    closeButton.addEventListener("click", () => {
      if (overlay.classList.contains("is-import-workspace")) {
        frame.contentWindow?.postMessage({ type: "job-radar-v1-workspace-back" }, window.location.origin);
        return;
      }
      closeOverlay();
    });
    workspaceCloseButton.addEventListener("click", () => frame.contentWindow?.postMessage({ type: "job-radar-v1-workspace-close" }, window.location.origin));
    editButton.addEventListener("click", () => frame.contentWindow?.postMessage({ type: "job-radar-v1-open-detail-edit" }, window.location.origin));
    backdrop.addEventListener("click", closeOverlay);
    document.addEventListener("pointerdown", () => { if (aboutWorkspace && sourceCard) aboutKeyboardInteraction = false; });
    document.addEventListener("keydown", (event) => {
      if (aboutWorkspace) {
        aboutKeyboardInteraction = true;
        document.querySelector("[data-about-trigger]")?.classList.remove("is-pointer-return");
      }
      if (event.key === "Escape") closeOverlay();
      if (!aboutWorkspace || !sourceCard || closing || event.key !== "Tab") return;
      event.preventDefault();
      closeButton.focus({ preventScroll: true });
    });
    window.addEventListener("resize", () => {
      if (!sourceCard || closing || surface.classList.contains("floating-window-positioned")) return;
      Object.assign(surface.style, rectFrame(targetRect(), "28px"));
    });
    window.addEventListener("message", (event) => {
      if (event.origin !== window.location.origin || event.source !== frame.contentWindow) return;
      if (event.data?.type === "ariadne-conversation-execution-state") {
        frameConversationActive = event.data.active === true;
        return;
      }
      if (event.data?.type === "job-radar-v1-import-view-state") {
        if (overlay.dataset.overlayKind === "import") setImportOverlayView(event.data.view);
        return;
      }
      const importComplete = event.data?.type === "job-radar-v1-import-complete";
      const detailUpdated = event.data?.type === "job-radar-v1-detail-updated";
      if (!importComplete && !detailUpdated) return;
      const { library, sourceKey } = event.data;
      if ((library === "personal" && page !== "personal") || (library === "jd" && page !== "jd")) return;
      afterClose = async () => {
        await refreshLibrary(library);
        document.querySelector(`[data-transition-key="${CSS.escape(sourceKey)}"]`)?.focus({ preventScroll: true });
      };
      if (importComplete) closeOverlay();
    });
  }

  function createCardTransitionLayer(source, startRect, startFullscreen = false) {
    const layer = source.cloneNode(true);
    layer.querySelectorAll("[id]").forEach((node) => node.removeAttribute("id"));
    layer.removeAttribute("href");
    layer.classList.add("v1-card-transition-layer");
    if (source.matches(".v1-add-guide-card, .v1-object-folder.dark")) layer.classList.add("v1-transition-light");
    layer.style.backgroundColor = startFullscreen ? pagePaperColor() : "#fff";
    Object.assign(layer.style, startFullscreen ? {
      left: "0px", top: "0px", width: `${window.innerWidth}px`, height: `${window.innerHeight}px`, borderRadius: "0px",
    } : {
      left: `${startRect.left}px`, top: `${startRect.top}px`, width: `${startRect.width}px`, height: `${startRect.height}px`, borderRadius: getComputedStyle(source).borderRadius,
    });
    document.body.append(layer);
    return layer;
  }

  function animateCardToPage(source, destination) {
    const rect = source.getBoundingClientRect();
    const layer = createCardTransitionLayer(source, rect);
    const paperColor = pagePaperColor();
    document.body.classList.add("v1-card-route-out");
    const animation = layer.animate([
      { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`, borderRadius: getComputedStyle(source).borderRadius, backgroundColor: "#fff", opacity: 1 },
      { left: "0px", top: "0px", width: `${window.innerWidth}px`, height: `${window.innerHeight}px`, borderRadius: "0px", backgroundColor: paperColor, opacity: 1 },
    ], { duration: 460, easing: "cubic-bezier(.16,1,.3,1)", fill: "forwards" });
    window.setTimeout(() => {
      if (layer.isConnected) layer.classList.add("v1-transition-surface");
    }, 300);
    animation.finished.then(() => {
      layer.classList.add("is-holding");
      window.setTimeout(() => window.location.assign(destination), 34);
    }).catch(() => window.location.assign(destination));
  }

  function installCardPageTransitions() {
    document.addEventListener("click", (event) => {
      const fadeSource = event.target.closest(pageFadeSourceSelector);
      if (fadeSource && !event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
        const fadeDestination = pageFadeDestination(fadeSource);
        if (fadeDestination) {
          event.preventDefault();
          navigateWithPageFade(fadeDestination);
          return;
        }
      }
      const source = event.target.closest(transitionSourceSelector);
      if (!source || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const destination = source.getAttribute("href");
      if (!destination) return;
      event.preventDefault();
      const route = { origin: currentRoute(), destination: routeFor(destination), sourceKey: source.dataset.transitionKey || "", returning: false };
      safeSession.set(route);
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) { window.location.assign(destination); return; }
      animateCardToPage(source, destination);
    });

    window.addEventListener("pageshow", restorePageFade);

    document.querySelectorAll(".v1-back[href]").forEach((back) => back.addEventListener("click", (event) => {
      const route = safeSession.get();
      if (!route || route.destination !== currentRoute() || route.origin !== routeFor(back.href)) return;
      event.preventDefault();
      route.returning = true;
      safeSession.set(route);
      document.body.classList.add("v1-card-return-cover");
      window.setTimeout(() => window.location.assign(back.href), 180);
    }));

    const route = safeSession.get();
    if (route?.destination === currentRoute() && !route.returning) {
      document.body.classList.add("v1-card-route-in");
      const cover = document.createElement("div");
      cover.className = "v1-card-arrival-cover";
      document.body.append(cover);
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
        document.body.classList.add("is-visible");
        cover.classList.add("is-clearing");
      }));
      window.setTimeout(() => cover.remove(), 340);
    }
  }

  function playPendingCardReturn() {
    const route = safeSession.get();
    if (!route?.returning || route.origin !== currentRoute()) return;
    const target = [...document.querySelectorAll(transitionSourceSelector)].find((item) => item.dataset.transitionKey === route.sourceKey);
    if (!target) { safeSession.remove(); return; }
    const returnsToDarkSurface = target.matches(".v1-add-guide-card, .v1-object-folder.dark");
    if (returnsToDarkSurface) target.classList.add("v1-transition-light");
    const rect = target.getBoundingClientRect();
    const layer = createCardTransitionLayer(target, rect, true);
    const paperColor = pagePaperColor();
    layer.classList.add("v1-transition-surface");
    document.body.classList.add("v1-card-route-returning");
    layer.animate([
      { left: "0px", top: "0px", width: `${window.innerWidth}px`, height: `${window.innerHeight}px`, borderRadius: "0px", backgroundColor: paperColor, opacity: 1 },
      { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`, borderRadius: getComputedStyle(target).borderRadius, backgroundColor: "#fff", opacity: .98 },
    ], { duration: 420, easing: "cubic-bezier(.16,1,.3,1)", fill: "forwards" });
    window.setTimeout(() => {
      layer.remove();
      document.body.classList.remove("v1-card-route-returning");
      safeSession.remove();
      if (returnsToDarkSurface) window.requestAnimationFrame(() => target.classList.remove("v1-transition-light"));
    }, 430);
  }

  function returnToCardLibrary(destination, sourceKey) {
    const route = safeSession.get() || {};
    safeSession.set({ ...route, origin: routeFor(destination), destination: currentRoute(), sourceKey, returning: true });
    document.body.classList.add("v1-card-return-cover");
    window.setTimeout(() => window.location.assign(destination), 180);
  }

  function completeEmbeddedImport(library, sourceKey) {
    if (!isEmbeddedDetail || window.parent === window) return false;
    window.parent.postMessage({ type: "job-radar-v1-import-complete", library, sourceKey }, window.location.origin);
    return true;
  }


    return Object.freeze({
      installMiniSidebar, installMenuBehavior, installDetailCardOverlay, installCardPageTransitions,
      navigateWithPageFade, playPendingCardReturn, returnToCardLibrary, completeEmbeddedImport,
    });
  }
  const api = Object.freeze({ create });
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.AriadnePageNavigation = api;
}(globalThis));
