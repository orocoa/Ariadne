"use strict";

(function attachSourceInput(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.AriadneSourceInput = api;
}(typeof globalThis !== "undefined" ? globalThis : this, function createSourceInput() {
  const IMAGE_TYPES = Object.freeze(["image/png", "image/jpeg"]);
  const nativeBindings = new Map();

  function nativeDrop(token, action, request = token) {
    const binding = nativeBindings.get(token);
    if (!binding || binding.input.disabled || !binding.input.isConnected) return false;
    if (action === "receiving") {
      binding.dropzone.classList.remove("is-dragover");
      binding.request = request; binding.onStatus?.("正在接收拖入的文件…", false); return true;
    }
    if (binding.request !== request) return false;
    binding.request = null;
    if (action === "choose" || action === "choose_partial") binding.openChooser({ captured_via: "DRAG_DROP", warning: action === "choose_partial" });
    else binding.onStatus?.("未能接收拖入的文件。请先在来源应用中下载原图，或保存到本机后重新选择。", true);
    return true;
  }

  function isEditableTarget(target) {
    if (!target?.closest) return false;
    return Boolean(target.closest("textarea, input:not([type='file']), [contenteditable='true'], [contenteditable=''], [contenteditable]:not([contenteditable='false'])"));
  }

  function sourceKey(source) {
    return source?.source_document_id || source?.content_hash || `${source?.name || source?.file?.name || "source"}:${source?.size || source?.file?.size || 0}`;
  }

  function mergeSources(current, incoming, { replace = false } = {}) {
    const ordered = replace ? [] : [...(current || [])];
    const known = new Set(ordered.map(sourceKey));
    for (const source of incoming || []) {
      const key = sourceKey(source);
      if (!key || known.has(key)) continue;
      known.add(key);
      ordered.push(source);
    }
    return ordered;
  }

  async function persistDurableBundle({ database, sources, sourceDocumentFor, persistDurableSource }) {
    if (!database || !Array.isArray(sources) || !sources.length || typeof sourceDocumentFor !== "function" || typeof persistDurableSource !== "function") {
      throw new Error("source_bundle_persistence_invalid");
    }
    const documents = [];
    for (const source of sources) {
      const resolved = await persistDurableSource(database, sourceDocumentFor(source), source.file);
      const document = resolved?.source_document;
      if (!document || document.source_document_id !== source.source_document_id || resolved.metadata?.content_hash !== source.content_hash) {
        throw new Error("source_bundle_persistence_invalid");
      }
      documents.push(document);
    }
    return Object.freeze(documents);
  }

  function clipboardImageFiles(event, timestamp = Date.now()) {
    const items = [...(event?.clipboardData?.items || [])];
    return items.filter((item) => item.kind === "file" && IMAGE_TYPES.includes(item.type)).map((item, index) => {
      const blob = item.getAsFile();
      if (!blob) return null;
      const extension = blob.type === "image/png" ? "png" : "jpg";
      const name = blob.name && blob.name !== "image.png" ? blob.name : `clipboard-image-${timestamp}-${index + 1}.${extension}`;
      return typeof File === "function" ? new File([blob], name, { type: blob.type, lastModified: timestamp }) : blob;
    }).filter(Boolean);
  }

  function bind({ dropzone, input, onFiles, onAccepted = null, onStatus = null, onPreparing = null, maximumFileBytes = 0 }) {
    if (!dropzone || !input || typeof onFiles !== "function") throw new Error("source_input_binding_invalid");
    let pointerInside = false;
    let nextSelectionReplaces = false;
    let nextSelectionMethod = "FILE_PICKER";
    let nativeWarning = false;
    let feedbackTimer = null;
    let pending = null, generation = 0;
    function invalidate() {
      generation++;
      pending = null;
      input.value = "";
      const binding = token && nativeBindings.get(token);
      if (binding) binding.request = null;
      onPreparing?.(false);
    }

    const accept = (files, options = {}) => {
      const selected = Array.from(files || []);
      if (!selected.length || input.disabled) return;
      // Serialize rapid append operations. A mode/selection reset cancels
      // queued work, and each controller guards its in-flight result.
      if (options.replace) invalidate();
      const epoch = generation;
      const run = () => epoch === generation ? onFiles(selected, options) : undefined;
      const result = pending ? pending.then(run, run) : run();
      if (!result?.then) return result;
      onPreparing?.(true);
      const current = Promise.resolve(result).finally(() => {
        if (current === pending) { pending = null; onPreparing?.(false); }
      });
      pending = current;
      return current;
    };
    const flashAccepted = (count) => {
      dropzone.classList.add("is-accepted");
      dropzone.dataset.clipboardAccepted = String(count);
      onAccepted?.(count);
      clearTimeout(feedbackTimer);
      feedbackTimer = setTimeout(() => {
        dropzone.classList.remove("is-accepted");
        delete dropzone.dataset.clipboardAccepted;
      }, 1400);
    };
    const openChooser = ({ replace = false, captured_via: method = "FILE_PICKER", warning = false } = {}) => {
      if (input.disabled) return;
      const binding = token && nativeBindings.get(token); if (binding) binding.request = null;
      nativeWarning = warning;
      nextSelectionReplaces = replace;
      nextSelectionMethod = method;
      input.value = "";
      input.click();
    };
    dropzone.addEventListener("click", () => openChooser({ replace: false }));
    input.addEventListener("click", event => {
      if (event.isTrusted) {
        nextSelectionReplaces = false; nextSelectionMethod = "FILE_PICKER"; nativeWarning = false;
        const binding = token && nativeBindings.get(token); if (binding) binding.request = null;
      }
      input.value = "";
    });
    input.addEventListener("change", (event) => {
      const result = accept(event.target.files, { replace: nextSelectionReplaces, captured_via: nextSelectionMethod });
      if (nativeWarning) Promise.resolve(result).then(() => onStatus?.("部分拖入文件未能接收；已接收的文件会保留。", true), () => {});
      nativeWarning = false;
      nextSelectionReplaces = false;
      nextSelectionMethod = "FILE_PICKER";
    });
    const prevent = (event) => { event.preventDefault(); event.stopPropagation(); };
    for (const target of [dropzone, input]) {
      target.addEventListener("pointerenter", () => { pointerInside = true; });
      target.addEventListener("pointerleave", () => { pointerInside = false; });
      ["dragenter", "dragover"].forEach(type => target.addEventListener(type, event => {
        event.stopPropagation();
        if (target !== input || input.disabled) event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = input.disabled ? "none" : "copy";
        dropzone.classList.toggle("is-dragover", !input.disabled);
      }));
      target.addEventListener("dragleave", event => {
        event.stopPropagation();
        if (!event.relatedTarget || !target.contains(event.relatedTarget)) dropzone.classList.remove("is-dragover");
      });
      target.addEventListener("drop", event => {
        event.stopPropagation();
        dropzone.classList.remove("is-dragover");
        nextSelectionReplaces = false; nextSelectionMethod = "DRAG_DROP";
        // Let the real input receive native file grants and materialize macOS
        // promised files; its change event converges with the file picker.
        if (target === input && !input.disabled) { input.value = ""; return; }
        const files = Array.from(event.dataTransfer?.files || []);
        if (!files.length) for (const item of event.dataTransfer?.items || []) {
          const file = item.kind === "file" && item.getAsFile();
          if (file) files.push(file);
        }
        prevent(event);
        accept(files, { replace: false, captured_via: "DRAG_DROP" });
        nextSelectionMethod = "FILE_PICKER";
      });
    }
    const paste = (event) => {
      if (input.disabled || isEditableTarget(event.target)) return;
      const keyboardFocused = document.activeElement === input || document.activeElement === dropzone || dropzone.contains(document.activeElement);
      if (!pointerInside && !keyboardFocused) return;
      const images = clipboardImageFiles(event);
      if (!images.length) return;
      event.preventDefault();
      event.stopPropagation();
      const epoch = generation;
      const result = accept(images, { replace: false, captured_via: "CLIPBOARD_IMAGE" });
      if (result?.then) result.then(count => {
        if (epoch === generation && count > 0) flashAccepted(count);
      }, () => {});
      else flashAccepted(images.length);
    };
    document.addEventListener("paste", paste);
    const bridge = globalThis.webkit?.messageHandlers?.ariadneFileDrop;
    const token = bridge && globalThis.crypto?.randomUUID();
    let frame = null, resize = null, mutation = null, suspended = false;
    const publish = () => {
      if (!token || suspended) return;
      if (frame !== null) globalThis.cancelAnimationFrame(frame);
      frame = globalThis.requestAnimationFrame(() => {
        frame = null;
        let rect = input.getBoundingClientRect(), view = globalThis;
        while (view.parent !== view) {
          const outer = view.frameElement?.getBoundingClientRect();
          if (!outer) return;
          const sx = outer.width / view.innerWidth, sy = outer.height / view.innerHeight;
          rect = { x: outer.x + rect.x * sx, y: outer.y + rect.y * sy, width: rect.width * sx, height: rect.height * sy };
          view = view.parent;
        }
        bridge.postMessage({ token, active: input.isConnected && !input.disabled && rect.width > 0 && rect.height > 0,
          x: rect.x, y: rect.y, width: rect.width, height: rect.height, maximum_bytes: maximumFileBytes });
      });
    };
    const unpublish = () => {
      suspended = true;
      if (frame !== null) globalThis.cancelAnimationFrame(frame);
      frame = null;
      if (token) bridge.postMessage({ token, active: false });
    };
    const resume = () => { suspended = false; publish(); };
    if (token) {
      nativeBindings.set(token, { input, dropzone, openChooser, onStatus });
      resize = new ResizeObserver(publish); resize.observe(input); resize.observe(document.documentElement);
      mutation = new MutationObserver(publish); mutation.observe(input, { attributes: true, attributeFilter: ["disabled"] });
      mutation.observe(document.body, { attributes: true, attributeFilter: ["class"] });
      let view = globalThis;
      while (view.parent !== view && view.frameElement) {
        mutation.observe(view.frameElement.closest(".v1-detail-overlay-surface") || view.frameElement, { attributes: true, attributeFilter: ["style", "class"] });
        view = view.parent;
      }
      document.addEventListener("scroll", publish, true); globalThis.addEventListener("resize", publish);
      globalThis.addEventListener("pagehide", unpublish); globalThis.addEventListener("pageshow", resume); input.addEventListener("dragenter", publish);
      publish();
    }
    return Object.freeze({
      openChooser, invalidate,
      replace: () => openChooser({ replace: true }),
      destroy: () => {
        invalidate();
        document.removeEventListener("paste", paste); clearTimeout(feedbackTimer);
        if (token) {
          unpublish(); nativeBindings.delete(token); resize?.disconnect(); mutation?.disconnect();
          if (frame !== null) globalThis.cancelAnimationFrame(frame);
          document.removeEventListener("scroll", publish, true); globalThis.removeEventListener("resize", publish);
          globalThis.removeEventListener("pagehide", unpublish); globalThis.removeEventListener("pageshow", resume); input.removeEventListener("dragenter", publish);
        }
      },
    });
  }

  function renderBundlePreview({ container, list, picker }, sources, { remove_label: removeLabel = "移除", reveal = false } = {}) {
    const ordered = [...(sources || [])];
    container?.classList.toggle("hidden", !ordered.length);
    picker?.classList.toggle("has-sources", Boolean(ordered.length));
    if (!ordered.length) {
      if (list) list.innerHTML = "";
      return;
    }
    const filenames = ordered.map((source) => source.file?.name || source.name || source.filename || "未命名来源");
    if (list) list.innerHTML = ordered.map((source, index) => {
      const filename = filenames[index].replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character]));
      return `<li><span><b>${index + 1}</b>${filename}</span><button type="button" data-source-remove="${index}" aria-label="${removeLabel} ${filename}">${removeLabel}</button></li>`;
    }).join("");
    container?.classList.add("is-entering");
    const scheduleFrame = globalThis.requestAnimationFrame || ((callback) => globalThis.setTimeout(callback, 0));
    scheduleFrame(() => {
      container?.classList.remove("is-entering");
      if (reveal && container?.getBoundingClientRect) {
        const rect = container.getBoundingClientRect();
        if (rect.top < 0 || rect.bottom > globalThis.innerHeight) container.scrollIntoView?.({ block: "nearest", behavior: "auto" });
      }
    });
  }

  return Object.freeze({ IMAGE_TYPES, isEditableTarget, sourceKey, mergeSources, persistDurableBundle, clipboardImageFiles, bind, renderBundlePreview, nativeDrop });
}));
