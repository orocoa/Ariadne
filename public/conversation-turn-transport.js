"use strict";

(function attach(root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.AriadneConversationTurnTransport = api;
}(typeof globalThis !== "undefined" ? globalThis : this, function create(root) {
  const STREAM = "application/x-ariadne-turn+ndjson";
  const steeringObservers = new WeakMap();
  const effectiveHumans = new WeakMap();
  const pendingTurns = new WeakMap();
  const formTurns = new WeakMap();
  const FORM_IDS = { CANDIDATE: ["candidate-workspace-composer", "candidate-conversation-form"], JOB: ["job-workspace-composer", "job-conversation-form"], PERSONAL: ["personal-conversation-form"], JOB_OVERVIEW: ["job-overview-form"] };
  const tr = (zh, en) => root.document?.documentElement.lang?.startsWith("en") ? en : zh;

  function feedback(domain) {
    const doc = root.document;
    const form = FORM_IDS[domain]?.map(id => doc?.getElementById(id)).find(Boolean);
    const pane = form?.closest(".v1-conversation-pane, .v1-ariadne-pane") || form?.parentElement;
    const messages = pane?.querySelector(".v1-conversation-messages") || pane?.querySelector(".v1-workspace-history");
    if (!messages) return { event() {}, finish() {} };
    messages.dispatchEvent(new doc.defaultView.Event("ariadne-conversation-reply-settled"));
    if (!doc.querySelector('link[data-turn-feedback]')) {
      const css = doc.createElement("link"); css.rel = "stylesheet"; css.href = "/conversation-feedback.css?v=status-smooth-20261110"; css.dataset.turnFeedback = ""; doc.head.append(css);
    }
    pane.querySelectorAll(".v1-turn-feedback").forEach(node => node.remove());
    const panel = doc.createElement("section"); panel.className = "v1-turn-feedback is-active";
    panel.setAttribute("aria-label", tr("模型动态", "Model activity"));
    const activityUI = root.AriadneConversationActivity;
    const indicator = activityUI?.createStatus(doc);
    const status = indicator?.node || doc.createElement("div"); status.classList.add("v1-conversation-status");
    const stage = (copy, state = "thinking", detail = null) => indicator ? indicator.update(state, copy, { detail }) : root.AriadneProcessingIndicator?.set(status, { active: true, copy });
    stage(tr("正在准备本轮对话", "Preparing the conversation"), "analyzing");
    const thoughts = doc.createElement("details"); thoughts.className = "v1-turn-commentary"; thoughts.hidden = true;
    const heading = doc.createElement("summary"); heading.className = "v1-turn-commentary-heading"; heading.textContent = tr("查看执行说明", "View activity notes"); thoughts.append(heading);
    const preview = doc.createElement("p"); preview.className = "v1-turn-preview"; preview.hidden = true;
    panel.append(status, thoughts, preview); messages.after(panel);
    const commentary = new Map(), activities = new Map();
    let search = null;
    const labels = { compacting: ["正在整理较早对话", "Compacting earlier conversation"], material: ["正在读取个人资料", "Reading personal materials"], thinking: ["正在思考", "Thinking"], search: ["正在搜索公开网页", "Searching public websites"], reading: ["正在读取公开网页", "Reading a public page"], finding: ["正在查找网页内容", "Finding information on a page"] };
    // Protocol validation/Steer receipts remain synchronous. Only presentation
    // is coalesced, so a burst of deltas performs at most one DOM pass per frame.
    const view = doc.defaultView || root;
    const requestFrame = callback => view.requestAnimationFrame(callback);
    const cancelFrame = id => view.cancelAnimationFrame(id);
    const pendingNotes = new Map();
    let frame = null, ended = false, nextStage = null, lastStage = null, nextPreview = null, searchWanted = false;
    const scroll = panel.closest(".v1-conversation-scroll, .v1-workspace-history");
    const updateText = (node, text) => {
      const previous = node.textContent;
      if (text === previous) return;
      const child = node.firstChild;
      if (child?.nodeType === 3 && node.childNodes.length === 1) {
        if (text.startsWith(previous)) child.appendData(text.slice(previous.length));
        else child.data = text;
      } else node.replaceChildren(doc.createTextNode(text));
    };
    const setStage = (copy, state = "thinking", detail = null) => { nextStage = { copy, state, detail }; };
    function paint(terminal = false, keepPreview = false) {
      frame = null;
      if (!panel.isConnected) return;
      const follow = scroll && scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 80;
      if (!terminal && nextStage) {
        const key = JSON.stringify(nextStage);
        if (key !== lastStage) { stage(nextStage.copy, nextStage.state, nextStage.detail); lastStage = key; }
      }
      nextStage = null;
      if (searchWanted && !search && activityUI) { search = activityUI.createSearch(doc, { status: "searching" }); status.after(search.node); }
      else if (!searchWanted && search) { search.node.remove(); search = null; }
      if (pendingNotes.size) thoughts.hidden = false;
      for (const [id, text] of pendingNotes) {
        let item = commentary.get(id);
        if (!item) { item = doc.createElement("p"); thoughts.append(item); commentary.set(id, item); }
        updateText(item, text);
      }
      pendingNotes.clear();
      if ((!terminal || keepPreview) && nextPreview !== null) {
        preview.hidden = false; updateText(preview, nextPreview); messages.dataset.liveReply = "true";
      }
      nextPreview = null;
      if (follow) scroll.scrollTop = scroll.scrollHeight;
    }
    const live = {
      event(event) {
        if (ended || !panel.isConnected) return;
        let dirty = true;
        if (event.type === "model_started") setStage(tr("正在等待模型回应", "Waiting for the model"));
        else if (event.type === "input_ready") setStage(tr("正在分析本轮资料", "Analyzing the supplied material"), "analyzing");
        else if (event.type === "activity") {
          if (event.state === "started") activities.set(event.id, event.activity); else activities.delete(event.id);
          const active = [...activities.values()].at(-1);
          setStage(active && active !== "thinking" ? tr("正在检索", "Researching") : active ? tr(...labels[active]) : tr("正在整理回应", "Preparing the response"), active === "thinking" ? "thinking" : active ? "researching" : "analyzing", active && active !== "thinking" ? tr(...labels[active]) : null);
          if (["search", "reading", "finding"].includes(event.activity)) searchWanted = true;
        } else if (event.type === "update") setStage(event.text);
        else if (event.type === "commentary") pendingNotes.set(event.id, event.text);
        else if (event.type === "preview") {
          setStage(tr("正在生成回答", "Writing the reply"), "writing");
          if (![...activities.values()].some(value => ["search", "reading", "finding"].includes(value))) searchWanted = false;
          nextPreview = event.text;
        } else if (event.type === "checking") setStage(tr("正在核对回答", "Checking the reply"), "analyzing");
        else dirty = false;
        if (dirty && frame === null) frame = requestFrame(() => paint());
      },
      finish(ok) {
        if (ended) return; ended = true;
        if (frame !== null) cancelFrame(frame);
        // Keep every public commentary byte even if the result beats the next
        // animation frame, but do not flash a preview immediately before removal.
        paint(true, ok);
        panel.classList.remove("is-active");
        if (indicator) indicator.finish(ok); else root.AriadneProcessingIndicator?.clear(status);
        if (search) { if (ok) search.node.remove(); else search.update({ status: "error", sources: [] }); }
        const clearPreview = () => { preview.replaceChildren(); preview.hidden = true; delete panel.dataset.awaitingReply; delete messages.dataset.liveReply; };
        // Domain persistence can outlive this HTTP response. Keep the real
        // preview until its final message is mounted, avoiding a blank jump.
        if (ok && preview.textContent) { panel.dataset.awaitingReply = "true"; messages.addEventListener("ariadne-conversation-reply-settled", clearPreview, { once: true }); }
        else clearPreview();
        if (!ok) delete messages.dataset.liveReply;
        // Only public model commentary remains; domain UI owns final answers/errors.
        if (!indicator && (!ok || !commentary.size)) panel.remove();
      },
    };
    return live;
  }

  async function readStream(response, onEvent) {
    const reader = response.body?.getReader();
    if (!reader) throw fallbackError({ error: "CONVERSATION_STREAM_UNAVAILABLE" });
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let buffer = "", size = 0, sequence = 0, terminal = null, previewText = "";
    const commentaryText = new Map();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) { buffer += decoder.decode(); break; }
        size += value.byteLength;
        if (size > 16000000) throw Error("CONVERSATION_STREAM_LIMIT");
        buffer += decoder.decode(value, { stream: true });
        let end;
        while ((end = buffer.indexOf("\n")) !== -1) {
          const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
          if (!line.trim()) continue;
          const event = JSON.parse(line);
          if (terminal || event.seq !== ++sequence) throw Error("CONVERSATION_STREAM_SEQUENCE_INVALID");
          if (event.type === "result") {
            if (!Number.isInteger(event.status) || !event.result || typeof event.result !== "object") throw Error("CONVERSATION_STREAM_RESULT_INVALID");
            terminal = event;
          } else if (event.type === "steer_accepted") {
            if (typeof event.id !== "string" || event.id.length > 100 || typeof event.text !== "string" || !event.text.trim() || event.text.length > 64000) throw Error("CONVERSATION_STREAM_EVENT_INVALID");
            await onEvent(event);
          } else if (["received", "input_ready", "model_started", "checking", "control_ready"].includes(event.type)) {
            if (event.type === "input_ready" && (!Number.isInteger(event.images) || event.images < 0 || event.images > 80)) throw Error("CONVERSATION_STREAM_EVENT_INVALID");
            await onEvent(event);
          } else if (event.type === "activity") {
            if (!["thinking", "search", "reading", "finding"].includes(event.activity) || !["started", "completed"].includes(event.state)
              || typeof event.id !== "string" || !event.id || event.id.length > 200 || Object.keys(event).some(key => !["seq", "type", "id", "activity", "state"].includes(key))) throw Error("CONVERSATION_STREAM_EVENT_INVALID");
            await onEvent(event);
          } else if (["update", "preview", "preview_delta", "commentary", "commentary_delta"].includes(event.type) && typeof event.text === "string" && event.text.length <= 12000) {
            if (["commentary", "commentary_delta"].includes(event.type) && (typeof event.id !== "string" || !event.id || event.id.length > 200 || Object.keys(event).some(key => !["seq", "type", "id", "text"].includes(key)))) throw Error("CONVERSATION_STREAM_EVENT_INVALID");
            if (event.type === "preview" || event.type === "preview_delta") {
              if (event.type === "preview_delta" && !previewText) throw Error("CONVERSATION_STREAM_EVENT_INVALID");
              previewText = event.type === "preview" ? event.text : previewText + event.text;
              if (previewText.length > 12000) throw Error("CONVERSATION_STREAM_EVENT_INVALID");
              await onEvent({ ...event, type: "preview", text: previewText });
            } else if (["commentary", "commentary_delta"].includes(event.type)) {
              const previous = commentaryText.get(event.id);
              if (event.type === "commentary_delta" && previous === undefined) throw Error("CONVERSATION_STREAM_EVENT_INVALID");
              const text = event.type === "commentary" ? event.text : previous + event.text;
              if (text.length > 12000 || (!commentaryText.has(event.id) && commentaryText.size >= 200)) throw Error("CONVERSATION_STREAM_EVENT_INVALID");
              commentaryText.set(event.id, text);
              await onEvent({ ...event, type: "commentary", text });
            } else onEvent(event);
          } else throw Error("CONVERSATION_STREAM_EVENT_INVALID");
        }
      }
      if (buffer.trim() || !terminal) throw Error("CONVERSATION_STREAM_INCOMPLETE");
      return terminal;
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
  function fallbackError(result, fallback) {
    const code = result?.error || fallback;
    const error = new Error(code);
    error.code = code;
    error.failure_layer = result?.failure_layer || "runtime";
    error.network_call_made = result?.network_call_made === true;
    error.diagnostics = result?.diagnostics;
    return error;
  }

  async function execute({
    request,
    domain,
    endpoint,
    fallback_error: fallback = "CONVERSATION_TURN_FAILED",
    malformed_error: malformed = "MALFORMED_RESPONSE",
    include_attachments: includeAttachments = true,
    create_error: createError = null,
    on_event: onEvent = null,
  }) {
    if (!request || typeof domain !== "string" || !domain || typeof endpoint !== "string" || !endpoint.startsWith("/api/")) {
      throw new Error("CONVERSATION_TURN_TRANSPORT_INPUT_INVALID");
    }
    const attachments = includeAttachments ? root.AriadneConversationAttachments : null;
    const control = root.AriadneConversationControl;
    const session = control?.session(domain);
    const signal = session?.controller?.signal;
    const check = () => { if (signal?.aborted) throw fallbackError({ error: "EXECUTION_CANCELLED" }); };
    const accepted = new Map();
    const accept = async item => {
      if (!item || typeof item.id !== "string" || typeof item.text !== "string" || !item.text.trim() || item.text.length > 64000) throw Error("CONVERSATION_STEERING_INVALID");
      if (accepted.has(item.id)) { if (accepted.get(item.id) !== item.text) throw Error("CONVERSATION_STEERING_INVALID"); return; }
      const previous = effectiveHumans.get(request) || request.human_message;
      if (accepted.size >= 32 || previous.length + item.text.length + 2 > 64000) throw Error("CONVERSATION_STEERING_INVALID");
      accepted.set(item.id, item.text);
      const human = previous + `\n\n${item.text}`;
      effectiveHumans.set(request, human);
      control?.event(domain, { type: "steer_accepted", id: item.id, text: item.text });
      await steeringObservers.get(request)?.(human, item);
    };
    const live = request.phase && request.phase !== "DISCUSS" ? { event() {}, finish() {} } : feedback(domain);
    const form = session?.form || FORM_IDS[domain]?.map(id => root.document?.getElementById(id)).find(Boolean);
    const turn = { request, form, attachments, live, result: null, error: null, settled: false };
    pendingTurns.set(request, turn);
    if (form) {
      if (!formTurns.has(form)) formTurns.set(form, new Set());
      formTurns.get(form).add(turn);
    }
    try {
      check();
      control?.event(domain, { type: "preparing" });
      let prepared = root.AriadneAIComposer?.prepareRequest(request, domain) || request;
      if (root.AriadneProduct?.kind === "skill" && request.runtime_snapshot?.provider === "codex"
          && (!request.phase || request.phase === "DISCUSS") && root.AriadnePersonalContext?.conversationData) {
        prepared = { ...prepared, conversation_data: await root.AriadnePersonalContext.conversationData(request) };
      }
      if (session && (!request.phase || request.phase === "DISCUSS") && request.runtime_snapshot?.provider === "codex") prepared = { ...prepared, conversation_control: { token: session.token }, ...(session.settings ? { conversation_options: session.settings } : {}) };
      let outbound = attachments ? await attachments.prepare(prepared, domain) : prepared;
      check();
      if (root.AriadneResumeTaskSupport) outbound = await root.AriadneResumeTaskSupport.prepare(request, domain, outbound);
      check();
      if (root.AriadneResumeTaskSupport) outbound = await root.AriadneResumeTaskSupport.beforeDispatch(request, outbound);
      check();
      attachments?.stage(request, "MODEL_REQUEST");
      const responsePromise = (root.AriadneTransport || root).fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: request.phase && request.phase !== "DISCUSS" ? "application/json" : STREAM },
        body: JSON.stringify(outbound),
        ...(signal ? { signal } : {}),
      });
      attachments?.dispatch(request);
      let response = await responsePromise;
      const streamed = response.headers?.get("Content-Type")?.split(";")[0] === STREAM;
      let result;
      if (streamed) {
        const terminal = await readStream(response, async event => {
          check();
          if (event.type === "steer_accepted") await accept(event);
          else control?.event(domain, event);
          live.event(event); onEvent?.(event);
        });
        result = terminal.result;
        response = { ok: terminal.status >= 200 && terminal.status < 300, status: terminal.status };
      } else result = await response.json().catch(() => ({ error: malformed }));
      check();
      if (!response.ok || result?.error) {
        root.AriadneTransport?.noteError?.(result?.error);
        throw createError ? createError({ response, result }) : fallbackError(result, fallback);
      }
      if (result.steering !== undefined) {
        if (!Array.isArray(result.steering)) throw Error("CONVERSATION_STEERING_INVALID");
        for (const item of result.steering) await accept(item); delete result.steering;
      }
      control?.event(domain, { type: "applying" });
      turn.result = result;
      // A response is not complete until the domain validates and persists it.
      live.event({ type: "checking" });
      return result;
    } catch (error) {
      turn.error = error;
      if (signal?.aborted) throw fallbackError({ error: "EXECUTION_CANCELLED" });
      throw error;
    }
  }

  function settle(target, success, error = null) {
    const turns = pendingTurns.has(target) ? [pendingTurns.get(target)] : [...(formTurns.get(target) || [])];
    const ok = Boolean(success) && turns.every(turn => !turn.error);
    for (const turn of turns) {
      if (turn.settled) continue;
      turn.settled = true;
      turn.attachments?.finish(turn.request, ok, error || turn.error, turn.result);
      turn.live.finish(ok);
      pendingTurns.delete(turn.request);
      if (turn.form) {
        formTurns.get(turn.form)?.delete(turn);
        if (!formTurns.get(turn.form)?.size) formTurns.delete(turn.form);
      }
    }
    return turns.length ? ok : undefined;
  }

  return Object.freeze({ execute, fallbackError, readStream, STREAM, settle, watchSteering(request, callback) { steeringObservers.set(request, callback); }, effectiveRequest(request) { return effectiveHumans.has(request) ? { ...request, human_message: effectiveHumans.get(request) } : request; } });
}));
