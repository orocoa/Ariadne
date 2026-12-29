"""Current reads use derived indexes, preserve immutable history and expose no write token."""
from pathlib import Path
import tempfile
from unittest.mock import patch
from src.workspace_storage import WorkspaceStorage, WorkspaceError


with tempfile.TemporaryDirectory() as temporary:
    library = WorkspaceStorage(temporary)
    workspace, database, store = "7" * 32, "job-radar-local-first-v1", "candidate_context_revisions"
    rows = [{"revision_id": f"revision-{group}-{version}", "context_id": f"context-{group}",
             "version": version, "payload": {"items": [{"summary": "historical material " * 30}]}}
            for group in range(4) for version in range(1, 251)]
    library.commit(workspace, database, {store: None},
                   [{"store": store, "operation": "add", "value": row} for row in rows], initialize=True)
    head = Path(temporary, workspace, "HEAD.json").read_bytes()
    query = {store: {"where": {}, "latest": True}}
    current = library.read_scope(workspace, database, query)
    assert len(current["stores"][store]) == 4
    assert all(row["version"] == 250 for row in current["stores"][store])
    with patch.object(library, "_load_record", wraps=library._load_record) as load:
        selected = library.read_scope(workspace, database, {store: {"where": {"context_id": "context-2"}, "latest": True}})
        assert load.call_count == 1, "warm scoped read decodes only the current document"
        assert selected["stores"][store][0]["revision_id"] == "revision-2-250"
    assert "versions" not in selected, "scoped reads cannot stand in for write transaction guards"
    assert len(library.read_scope(workspace, database, {store: {"where": {"context_id": "context-2"}}})["stores"][store]) == 250
    assert Path(temporary, workspace, "HEAD.json").read_bytes() == head, "reads only build disposable indexes"
    for invalid in ({"where": {}, "latest": "yes"}, {"keys": [], "latest": True},
                    {"where": None, "latest": True}, {"where": {"version": "250"}, "latest": True}):
        try:
            library.read_scope(workspace, database, {store: invalid})
            raise AssertionError("invalid query accepted")
        except WorkspaceError as error:
            assert error.code == "WORKSPACE_QUERY_INVALID"
print("current-record storage PASS: 1000 retained revisions, four heads, one warm point load, no writes and strict query scope")
