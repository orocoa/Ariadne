"""Real disk originals and full PDF preparation, without a provider invocation."""
import base64
import copy
import hashlib
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from src.codex_conversations import Conversation, validate_data
from src.workspace_storage import WorkspaceStorage

ROOT = Path(__file__).resolve().parents[1]
SNAPSHOT = {"operation": "JOB_OVERVIEW_TURN", "provider": "codex", "model": "gpt-6.1-sol"}


class OriginalFileTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.env = patch.dict(os.environ, {"ARIADNE_WORKSPACE_ROOT": self.temporary.name})
        self.env.start()
        self.store = WorkspaceStorage()
        self.data = {"workspace": "d" * 32, "scope": "JOB_OVERVIEW_TURN", "version": "sha256:" + "a" * 64,
                     "materials": [], "user_utterances": [], "history": [], "files": []}

    def tearDown(self):
        self.env.stop(); self.temporary.cleanup()

    def save(self, raw, filename, mime):
        digest = hashlib.sha256(raw).hexdigest()
        source = {"contract_id": "ariadne-source-document-v1", "source_document_id": "source-candidate-" + digest,
                  "filename": filename, "mime_type": mime, "content_hash": "sha256:" + digest, "material_type": "CANDIDATE"}
        payload = {"source_document_id": "raw-source-payload-v1::" + source["source_document_id"],
                   "record_type": "ARIADNE_CANONICAL_RAW_SOURCE_V1", "canonical_source_document_id": source["source_document_id"],
                   "content_hash": source["content_hash"], "filename": filename, "mime_type": mime,
                   "file_blob": {"$blob": "base64", "data": base64.b64encode(raw).decode(), "type": mime}}
        state = self.store.read(self.data["workspace"], "job-radar-local-first-v1", ["source_documents"])
        self.store.commit(self.data["workspace"], "job-radar-local-first-v1", state["versions"] or {"source_documents": None},
                          [{"store": "source_documents", "operation": "add", "value": entry} for entry in [source, payload]], initialize=not state["initialized"])
        self.data["files"].append({key: value for key, value in source.items() if key != "contract_id"})
        return source["source_document_id"]

    def test_complete_pdf_is_ordered_visual_original_and_read_only(self):
        source_id = self.save((ROOT / "public/provider-visual-check.pdf").read_bytes(), "resume.pdf", "application/pdf")
        validate_data(self.data, SNAPSHOT)
        head = self.store.directory(self.data["workspace"]) / "HEAD.json"
        before = head.read_bytes()
        conversation = Conversation(self.data, SNAPSHOT)
        result = conversation.call("read_file", {"source_document_id": source_id})
        self.assertTrue(result["success"])
        images = [item for item in result["contentItems"] if item["type"] == "inputImage"]
        self.assertEqual(len(images), 2)
        self.assertTrue(all(item["imageUrl"].startswith("data:image/jpeg;base64,") for item in images))
        labels = [item["text"] for item in result["contentItems"] if item["type"] == "inputText"]
        self.assertEqual(labels[1:], ["PDF page 1 of 2", "PDF page 2 of 2"])
        self.assertEqual(head.read_bytes(), before)
        self.assertIn(source_id, conversation.read_refs)

    def test_unorganized_text_keeps_tail_and_requires_workspace_membership_and_hash(self):
        text = "A resume not yet organized into cards\n" + "Full experience\n" * 2000 + "UNIQUE_FINAL_EDUCATION_DETAIL"
        source_id = self.save(text.encode(), "resume.txt", "text/plain")
        conversation = Conversation(self.data, SNAPSHOT)
        result = conversation.call("read_file", {"source_document_id": source_id})
        self.assertEqual(result["contentItems"][1]["text"], text)
        self.assertFalse(conversation.call("read_file", {"source_document_id": "/etc/passwd"})["success"])
        foreign = copy.deepcopy(self.data); foreign["workspace"] = "e" * 32
        self.assertFalse(Conversation(foreign, SNAPSHOT).call("read_file", {"source_document_id": source_id})["success"])
        stale = copy.deepcopy(self.data); stale["files"][0]["content_hash"] = "sha256:" + "f" * 64
        failed = Conversation(stale, SNAPSHOT).call("read_file", {"source_document_id": source_id})
        self.assertFalse(failed["success"])
        self.assertNotIn("UNIQUE_FINAL", json.dumps(failed))

    def test_changed_bytes_are_not_served_and_no_arbitrary_path_tool(self):
        source_id = self.save(b"original source", "resume.txt", "text/plain")
        blob = self.store.read_record(self.data["workspace"], "job-radar-local-first-v1", "source_documents", "raw-source-payload-v1::" + source_id)["record"]["file_blob"]
        (self.store.directory(self.data["workspace"]) / blob["path"]).write_bytes(b"tampered")
        conversation = Conversation(self.data, SNAPSHOT)
        self.assertFalse(conversation.call("read_file", {"source_document_id": source_id})["success"])
        with self.assertRaises(ValueError): conversation.call("read_file", {"path": blob["path"]})

    def test_historical_conversation_source_ids_and_focus_metadata(self):
        entry = {"source_document_id": "source-candidate-conversation-" + "a" * 64,
                 "filename": "saved-human.txt", "content_hash": "sha256:" + "b" * 64,
                 "material_type": "CANDIDATE", "mime_type": "text/plain", "category": "other", "created_at": None, "selected": True}
        self.data["files"] = [entry]
        validate_data(self.data, SNAPSHOT)
        self.assertIn('"selected": true', Conversation(self.data, SNAPSHOT).guidance())
        self.data["files"].append(copy.deepcopy(entry))
        with self.assertRaises(ValueError): validate_data(self.data, SNAPSHOT)

    def test_materials_link_only_their_available_personal_originals(self):
        source_id = self.save(b"original education", "resume.txt", "text/plain")
        ref = "confirmed-candidate-1"
        self.data["materials"] = [{"candidate_ref": ref, "authority": "CONFIRMED", "title": "Education"}]
        self.data["material_sources"] = {ref: [source_id]}
        validate_data(self.data, SNAPSHOT)
        conversation = Conversation(self.data, SNAPSHOT)
        for name, arguments in [("list_materials", {}), ("read_materials", {"refs": [ref]})]:
            value = json.loads(conversation.call(name, arguments)["contentItems"][0]["text"])
            self.assertEqual(value[0]["original_files"][0]["filename"], "resume.txt")
            self.assertEqual(value[0]["original_files"][0]["source_document_id"], source_id)
        for mapping in ({"confirmed-candidate-2": [source_id]}, {ref: ["outside-workspace"]}, {ref: [source_id, source_id]}):
            with self.assertRaises(ValueError): validate_data({**self.data, "material_sources": mapping}, SNAPSHOT)


if __name__ == "__main__": unittest.main()
