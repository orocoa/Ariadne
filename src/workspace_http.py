"""Workspace HTTP boundary. Persistence and conflict rules live in WorkspaceStorage."""
import json
from http import HTTPStatus


class WorkspaceHTTPHandlers:
    def handle_workspace(self) -> None:
        from src.workspace_storage import WorkspaceStorage, WorkspaceError
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 256 * 1024 * 1024 or self.headers.get_content_type() != "application/json":
                raise WorkspaceError("WORKSPACE_REQUEST_INVALID")
            request = json.loads(self.rfile.read(length))
            library = WorkspaceStorage()
            workspace, database = request["workspace"], request["database"]
            action = request["action"]
            if action == "status":
                result = library.status(workspace, database)
            elif action == "read":
                result = library.read(workspace, database, request["stores"], include_blobs=not request.get("metadata_only", False))
            elif action == "get":
                result = library.read_record(workspace, database, request["store"], request["key"])
            elif action == "batch_get":
                result = library.read_records(workspace, database, request["store"], request["keys"])
            elif action == "query":
                result = library.query_records(workspace, database, request["store"],
                    where=request.get("where"), job_context_id=request.get("job_context_id"), metadata_only=request.get("metadata_only", False))
            elif action == "read_scope":
                result = library.read_scope(workspace, database, request["queries"])
            elif action == "stage_blob":
                result = library.stage_blob(workspace, request["value"], request.get("filename"))
            elif action == "blob":
                result = library.blob(workspace, request["entry"])
            elif action == "draft_get":
                result = library.read_draft(workspace, database, request["key"])
            elif action == "draft_put":
                result = library.save_draft(workspace, database, request["key"], request["record"], request["expected_revision"], request["transaction_id"])
            elif action == "commit":
                result = library.commit(workspace, database, request["expected"], request["writes"], initialize=request.get("initialize", False), transaction_id=request["transaction_id"])
            else:
                raise WorkspaceError("WORKSPACE_ACTION_INVALID")
            self.send_json(HTTPStatus.OK, result)
        except WorkspaceError as error:
            # Only operation identifiers, never source names, IDs or content.
            from src.workspace_storage import CONTRACT
            self.log_message("workspace_error code=%s action=%s database=%s", error.code,
                             action if "action" in locals() and isinstance(action, str) and action in {"status", "read", "get", "batch_get", "query", "blob", "stage_blob", "commit"} else "invalid",
                             database if "database" in locals() and isinstance(database, str) and database in CONTRACT["databases"] else "invalid")
            self.send_json(error.status, {"error": error.code})
        except (ValueError, KeyError, TypeError):
            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "WORKSPACE_REQUEST_INVALID"})
        except OSError:
            self.send_json(HTTPStatus.SERVICE_UNAVAILABLE, {"error": "WORKSPACE_STORAGE_UNAVAILABLE"})
