import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const Edit = require("../public/detail-edit.js");
const Edits = require("../public/card-edit-domain.js");

const card = { title: "测试卡", summary: "研究记录", facts: [{ value: "用户访谈" }, { value: "手工原型" }] };
assert.deepEqual(Edit.changes("candidate", card, { ...card, title: " 测试卡 " }), []);
assert.deepEqual(Edit.changes("candidate", card, { ...card, facts: Edits.facts(card.facts, "用户访谈\n数字原型") }),
  [{ label: "事实", index: 2, before: "手工原型", after: "数字原型" }]);
assert.deepEqual(Edit.changes("candidate", card, { ...card, summary: "" }), [{ label: "摘要", before: "研究记录", after: "" }]);
const job = { title: "UX 研究员", requirements: [{ detail: "一" }, { detail: "二" }] };
assert.deepEqual(Edit.changes("job", job, { ...job, requirements: [{ detail: "二" }, { detail: "一" }] }), [
  { label: "任职要求", index: 1, before: "一", after: "二" },
  { label: "任职要求", index: 2, before: "二", after: "一" },
]);
assert.deepEqual(Edit.changes("job", job, { ...job, requirements: [] }).map(r => r.after), ["", ""]);

const scope = "abcdef".repeat(5) + "ab";
let current = scope, connections = 0;
const history = new Map(), notices = [];
globalThis.localStorage = { getItem: key => { assert.equal(key, "test-workspace"); return current; } };
globalThis.AriadneContentDatabase = {
  WORKSPACE_KEY: "test-workspace",
  async open(name) {
    assert.equal(name, "ariadne-composer-drafts-v1");
    connections++;
    return { workspace: current, close() { connections--; },
      async getDraft(key) { return structuredClone(history.get(key) || { revision: 0 }); },
      async putDraft(key, record, revision) {
        assert.equal(record.authority, "UNSENT_USER_DRAFT");
        assert.equal(record.draft_id, key);
        if (revision !== (history.get(key)?.revision || 0)) throw Error("WORKSPACE_VERSION_CONFLICT");
        const value = { record, revision: revision + 1 };
        history.set(key, structuredClone(value));
        return value;
      },
    };
  },
};
const repo = (kind = "candidate", item = "one") => Edit.openDraft(kind, ["ctx", item], state => notices.push(state));
const first = await repo(), other = await repo();
for (const text of ["first", "second", "third", "last"]) first.send({ text });
await first.flush();
assert.equal((await repo()).data.text, "last");
assert.equal(history.size, 1);
assert.equal((await repo("action")).data, undefined);
assert.equal((await repo("job")).data, undefined);
assert.equal((await repo("candidate", "two")).data, undefined);
other.send(null);
await other.flush();
assert.equal(notices.at(-1), "conflict");
assert.equal((await repo()).data.text, "last");
other.send({ text: "must not replace" });
await other.flush();
assert.equal((await repo()).data.text, "last");
const image = new Blob(["synthetic"], { type: "image/png" });
const details = await repo("job");
details.send({ followup: { images: [{ name: "one.png", file: image }] } });
await details.flush();
assert.equal(await (await repo("job")).data.followup.images[0].file.text(), "synthetic");
first.send(null);
await first.flush();
assert.equal((await repo()).data, null);
assert.equal(notices.at(-1), "cleared");
current = "0".repeat(32);
assert.equal(details.isCurrent(), false);
details.send(null);
await details.flush();
assert.equal(notices.at(-1), "conflict");
assert.equal((await repo("job")).data, undefined, "a workspace switch cannot leak an unsent draft");
current = scope;
assert.ok((await repo("job")).data.followup);
assert.equal(connections, 0);

let attempts = 0, events = [];
const store = Edit.writer({ revision: 0, notify: value => events.push(value), persist: async (data, revision) => {
  assert.equal(revision, 0);
  if (!attempts++) throw Error("temporary");
  assert.equal(data.text, "recovered");
  return { revision: 1 };
} });
store.send({ text: "first" });
await store.flush();
assert.equal(events.at(-1), "failed");
store.send({ text: "recovered" });
await store.flush();
assert.equal(events.at(-1), "saved");
console.log("Field differences, unsent drafts, conflicts, coalescing, workspace isolation and retries passed.");
