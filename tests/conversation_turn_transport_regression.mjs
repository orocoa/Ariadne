import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Transport = require("../public/conversation-turn-transport.js");
const originalAttachments = globalThis.AriadneConversationAttachments;
const originalTransport = globalThis.AriadneTransport;
const originalComposer = globalThis.AriadneAIComposer;

try {
  const events = [];
  globalThis.AriadneConversationAttachments = {
    async prepare(request, domain) { events.push(["prepare", request.request_id, domain]); return { ...request, attachments: { files: [1] } }; },
    stage(request, stage) { events.push(["stage", request.request_id, stage]); },
    dispatch(request) { events.push(["dispatch", request.request_id]); },
    finish(request, ok, error, result) { events.push(["finish", request.request_id, ok, error?.message || null, result?.answer || null]); },
  };
  globalThis.AriadneTransport = {
    async fetch(endpoint, options) {
      events.push(["fetch", endpoint, JSON.parse(options.body).attachments.files.length]);
      return { ok: true, async json() { return { answer: "ready" }; } };
    },
  };
  const request = { request_id: "turn-1", runtime_snapshot: { provider: "codex", model: "sol" } };
  assert.deepEqual(await Transport.execute({ request, domain: "JOB", endpoint: "/api/job-conversation-turn" }), { answer: "ready" });
  assert.equal(events.some(([event]) => event === "finish"), false, "HTTP success is pending domain validation and persistence");
  Transport.settle(request, true);
  Transport.settle(request, true); // idempotent
  assert.deepEqual(events, [
    ["prepare", "turn-1", "JOB"],
    ["stage", "turn-1", "MODEL_REQUEST"],
    ["fetch", "/api/job-conversation-turn", 1],
    ["dispatch", "turn-1"],
    ["finish", "turn-1", true, null, "ready"],
  ]);

  events.length = 0;
  globalThis.AriadneTransport.fetch = async () => ({ ok: false, async json() { return { error: "provider_failed", failure_layer: "transport" }; } });
  await assert.rejects(
    Transport.execute({ request, domain: "JOB", endpoint: "/api/job-conversation-turn", fallback_error: "JOB_FAILED" }),
    (error) => error.code === "provider_failed" && error.failure_layer === "transport",
  );
  Transport.settle(request, false);
  assert.deepEqual(events.slice(0, 3), [["prepare", "turn-1", "JOB"], ["stage", "turn-1", "MODEL_REQUEST"], ["dispatch", "turn-1"]]);
  assert.deepEqual(events.at(-1), ["finish", "turn-1", false, "provider_failed", null]);

  events.length = 0;
  globalThis.AriadneTransport.fetch = () => { throw new Error("fetch_not_created"); };
  await assert.rejects(
    Transport.execute({ request, domain: "JOB", endpoint: "/api/job-conversation-turn" }),
    /fetch_not_created/,
  );
  Transport.settle(request, false);
  assert.equal(events.some(([event]) => event === "dispatch"), false, "composer dispatch requires a created request");
  assert.deepEqual(events.at(-1), ["finish", "turn-1", false, "fetch_not_created", null]);

  events.length = 0;
  globalThis.AriadneTransport.fetch = async (_endpoint, options) => {
    assert.equal("attachments" in JSON.parse(options.body), false);
    return { ok: true, async json() { return { answer: "no attachment" }; } };
  };
  await Transport.execute({ request, domain: "CANDIDATE", endpoint: "/api/candidate-conversation-turn", include_attachments: false });
  Transport.settle(request, true);
  assert.equal(events.length, 0, "attachment lifecycle is bypassed only when explicitly requested");

  // The mode is captured before asynchronous attachment work can change UI state.
  let search = false;
  globalThis.AriadneAIComposer = { prepareRequest: value => ({ ...value, conversation_options: { web_search: search } }) };
  globalThis.AriadneConversationAttachments.prepare = async value => { search = true; return { ...value, attachments: { files: [1] } }; };
  globalThis.AriadneTransport.fetch = async (_endpoint, options) => {
    assert.equal(JSON.parse(options.body).conversation_options.web_search, false);
    assert.equal('conversation_options' in request, false, 'capturing mode must not mutate the domain request');
    return { ok: true, async json() { return { answer: 'frozen mode' }; } };
  };
  await Transport.execute({ request, domain: 'JOB', endpoint: '/api/job-conversation-turn' });
  const validationError = new Error('DOMAIN_RESULT_INVALID');
  Transport.settle(request, false, validationError);
  assert.deepEqual(events.at(-1), ['finish', 'turn-1', false, 'DOMAIN_RESULT_INVALID', 'frozen mode']);
} finally {
  if (originalAttachments === undefined) delete globalThis.AriadneConversationAttachments;
  else globalThis.AriadneConversationAttachments = originalAttachments;
  if (originalTransport === undefined) delete globalThis.AriadneTransport;
  else globalThis.AriadneTransport = originalTransport;
  if (originalComposer === undefined) delete globalThis.AriadneAIComposer;
  else globalThis.AriadneAIComposer = originalComposer;
}

console.log("conversation_turn_transport_shared_lifecycle=PASS");
