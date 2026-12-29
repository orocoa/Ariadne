"""Scoped reads use disposable metadata while canonical writes retain full guards."""
import json
from pathlib import Path
import tempfile
from unittest.mock import patch

from src.workspace_storage import WorkspaceStorage, WorkspaceError, digest, encoded


with tempfile.TemporaryDirectory() as temporary:
    library = WorkspaceStorage(temporary)
    workspace, database, store = "a" * 32, "job-radar-local-first-v1", "job_conversation_messages"
    rows = [{"message_id": f"m-{i:04}", "conversation_id": f"c-{i % 100}", "content": f"original wording {i}"} for i in range(1000)]
    library.commit(workspace, database, {store: None}, [{"store": store, "operation": "add", "value": row} for row in rows], initialize=True)
    scope = {"conversation_id": "c-7"}
    wanted = [row for row in rows if row["conversation_id"] == "c-7"]
    with patch.object(library, "_load_record", wraps=library._load_record) as loaded:
        assert library.query_records(workspace, database, store, where=scope)["records"] == wanted
        assert loaded.call_count == 1000, "one verified scan builds the index"
    directory = Path(temporary) / workspace
    before = (directory / "HEAD.json").read_bytes()
    with patch.object(library, "_load_record", wraps=library._load_record) as loaded:
        assert library.query_records(workspace, database, store, where=scope)["records"] == wanted
        assert loaded.call_count == 10, "warm scope reads only its ten documents"
    assert (directory / "HEAD.json").read_bytes() == before
    versions = library.read(workspace, database, [store], include_blobs=False)["versions"]
    changed = {**rows[7], "conversation_id": "another", "content": "exact edit"}
    library.commit(workspace, database, versions, [{"store": store, "operation": "put", "value": changed}, {"store": store, "operation": "delete", "key": rows[107]["message_id"]}])
    with patch.object(library, "_load_record", wraps=library._load_record) as loaded:
        assert len(library.query_records(workspace, database, store, where=scope)["records"]) == 8
        assert loaded.call_count == 8, "commits update an existing cache incrementally"
    cache = directory / f".indexes/{database}/{store}.json"
    for corruption in ("{truncated", '{"records":[]}'):
        cache.write_text(corruption)
        assert len(library.query_records(workspace, database, store, where=scope)["records"]) == 8
    # Disposable index failures after HEAD was committed cannot turn that
    # commit into a reported failure or substitute the old cached contents.
    versions = library.read(workspace, database, [store], include_blobs=False)["versions"]
    with patch.object(library, "_atomic_json", side_effect=WorkspaceError("WORKSPACE_PATH_INVALID")):
        result = library.commit(workspace, database, versions, [{"store": store, "operation": "put", "value": rows[7]}])
        assert result["ok"] and len(library.query_records(workspace, database, store, where=scope)["records"]) == 9
    assert len(library.query_records(workspace, database, store, where=scope)["records"]) == 9
    head = json.loads((directory / "HEAD.json").read_text())
    path = directory / head["databases"][database][store][rows[8]["message_id"]]["path"]
    path.write_text("external change to another conversation")
    assert len(library.query_records(workspace, database, store, where=scope)["records"]) == 9
    try:
        latest = {store: digest(encoded(head["databases"][database][store]))}
        library.commit(workspace, database, latest, [])
        raise AssertionError("Human Save must still verify all read documents")
    except WorkspaceError as error:
        assert error.code == "WORKSPACE_FILE_CHANGED"
    for where in ({"content": "wording"}, {"conversation_id": []}, []):
        try:
            library.query_records(workspace, database, store, where=where)
            raise AssertionError("invalid query must fail")
        except WorkspaceError as error:
            assert error.code == "WORKSPACE_QUERY_INVALID"
print("PASS scoped index: 1000→10 verified document reads; incremental edits/deletes, corrupt-cache rebuild, full Save integrity, strict query scope")
