"""Remote MCP server (streamable HTTP, JSON responses) exposing the task tools.

Endpoint: POST /mcp. Authentication is OAuth 2.1 (see routers/oauth.py); there is no static secret.
Tools mirror /api/agent and reuse its code, so the audit log, validation and dry-run rules are identical.
There is deliberately no delete tool.
"""
import json
import logging
from datetime import datetime
from typing import Any, Dict, Optional
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse, Response
from pydantic import ValidationError

from database import SessionLocal
from routers import agent_api as svc
from routers.oauth import _allowed_redirect_hosts, base_url, resource_url, verify_access_token

logger = logging.getLogger(__name__)
router = APIRouter()

SUPPORTED_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"]
MAX_RESULT_CHARS = 400_000
INSTRUCTIONS = (
    "Tools for the Review Dashboard task list. Dates are YYYY-MM-DD. Comments are returned as dated entries. "
    "Prefer dry_run before bulk edits (bulk_update_tasks defaults to dry_run=true). Every change is logged "
    "and can be reverted with undo_change / undo_batch. Tasks cannot be deleted. list_tasks/get_task include a WhatsApp link per assignee (read-only, nothing is sent); "
    "whatsapp_link builds one with custom text."
)

EDITABLE_DESC = ("Fields to change. Allowed: deadline_date (YYYY-MM-DD or null), allocated_date, time_given, status "
                 "(Pending, Overdue, Completed, Closed, Provisional Complete), priority (Low, Normal, High, Critical), "
                 "steno_comment (replaces the whole comment log), remarks, closure_reason, completion_date, is_pinned, "
                 "is_today, assigned_agency, assigned_employee_ids (list of up to 3 employee ids), "
                 "add_comment (appends a dated comment line).")
FIELDS_SCHEMA = {"type": "object", "description": EDITABLE_DESC, "minProperties": 1}


def _tool(name, description, properties, required=(), read_only=False):
    return {"name": name, "description": description,
            "inputSchema": {"type": "object", "properties": properties, "required": list(required), "additionalProperties": False},
            "annotations": {"readOnlyHint": read_only, "destructiveHint": False, "idempotentHint": read_only, "openWorldHint": False}}


TOOLS = [
    _tool("list_tasks", "List tasks with deadline, status, assigned officers and all comments split into dated entries. "
          "Use overdue=true for open tasks past their deadline.",
          {"overdue": {"type": "boolean", "description": "true: only open tasks past their deadline; false: exclude them"},
           "status": {"type": "string", "description": "Comma-separated: Pending, Overdue, Completed, Closed, Provisional Complete"},
           "ongoing": {"type": "boolean", "description": "true: only tasks marked 'Task is ongoing'"},
           "search": {"type": "string", "description": "Text to find in task number, description or comments"},
           "limit": {"type": "integer", "minimum": 1, "maximum": 200, "default": 50},
           "offset": {"type": "integer", "minimum": 0, "default": 0}}, read_only=True),
    _tool("get_task", "Get one task with its full comment log (comments_raw plus dated entries).",
          {"id": {"type": "integer"}}, ["id"], read_only=True),
    _tool("whatsapp_link", "Read-only: WhatsApp click-to-chat links for a task's assignees, same as the dashboard's WhatsApp "
          "button (nothing is sent; opening a link on the phone shows WhatsApp with the message ready). Optionally pick one "
          "assignee with employee_id and/or supply your own short text instead of the default status-nudge.",
          {"id": {"type": "integer", "description": "Task id"},
           "employee_id": {"type": "integer", "description": "Only this assignee (must be on the task)"},
           "text": {"type": "string", "maxLength": 1500, "description": "Custom message; default is the button's text"}},
          ["id"], read_only=True),
    _tool("update_task", "Change fields of one task. Set dry_run=true to preview before/after without saving. "
          "Records every changed field in the audit log.",
          {"id": {"type": "integer"}, "fields": FIELDS_SCHEMA,
           "note": {"type": "string", "description": "Why the change is made (stored in the audit log)"},
           "dry_run": {"type": "boolean", "default": False}}, ["id", "fields"]),
    _tool("bulk_update_tasks", "Change fields of up to 200 tasks in one all-or-nothing request. dry_run defaults to TRUE: "
          "it returns before/after for every task and saves nothing; pass dry_run=false to save.",
          {"updates": {"type": "array", "minItems": 1, "maxItems": 200, "items": {
              "type": "object", "properties": {"id": {"type": "integer"}, "fields": FIELDS_SCHEMA},
              "required": ["id", "fields"], "additionalProperties": False}},
           "note": {"type": "string"}, "dry_run": {"type": "boolean", "default": True}}, ["updates"]),
    _tool("add_comment", "Append a dated comment (today's date is added automatically) to a task's comment log.",
          {"id": {"type": "integer"}, "text": {"type": "string", "maxLength": 2000}, "note": {"type": "string"},
           "dry_run": {"type": "boolean", "default": False}}, ["id", "text"]),
    _tool("list_audit", "List the audit log of changes made through this connector: task, field, old value, new value, time, who.",
          {"task_id": {"type": "integer"}, "batch_id": {"type": "string"},
           "since": {"type": "string", "description": "ISO date/time; only entries at or after it"},
           "include_undone": {"type": "boolean", "default": True},
           "limit": {"type": "integer", "minimum": 1, "maximum": 500, "default": 50}}, read_only=True),
    _tool("undo_change", "Revert one audit-log entry. Refused if the field changed since, unless force=true.",
          {"entry_id": {"type": "integer"}, "dry_run": {"type": "boolean", "default": False},
           "force": {"type": "boolean", "default": False}}, ["entry_id"]),
    _tool("undo_batch", "Revert every change made by one request (batch_id from an update result or list_audit).",
          {"batch_id": {"type": "string"}, "dry_run": {"type": "boolean", "default": False},
           "force": {"type": "boolean", "default": False}}, ["batch_id"]),
]


class ToolError(Exception):
    pass


# ───────────────────────────── argument helpers ─────────────────────────────

def _int(args: dict, key: str, default: Optional[int] = None, lo: int = 0, hi: int = 10 ** 9, required: bool = False) -> Optional[int]:
    value = args.get(key)
    if value is None:
        if required:
            raise ToolError(f"'{key}' is required")
        return default
    if isinstance(value, bool) or not isinstance(value, int):
        raise ToolError(f"'{key}' must be an integer")
    if not lo <= value <= hi:
        raise ToolError(f"'{key}' must be between {lo} and {hi}")
    return value


def _bool(args: dict, key: str, default: Optional[bool] = None) -> Optional[bool]:
    value = args.get(key)
    if value is None:
        return default
    if not isinstance(value, bool):
        raise ToolError(f"'{key}' must be true or false")
    return value


def _str(args: dict, key: str, required: bool = False, max_len: int = 1000) -> Optional[str]:
    value = args.get(key)
    if value is None:
        if required:
            raise ToolError(f"'{key}' is required")
        return None
    if not isinstance(value, str) or (required and not value.strip()):
        raise ToolError(f"'{key}' must be text")
    if len(value) > max_len:
        raise ToolError(f"'{key}' is too long")
    return value


def _dict(args: dict, key: str) -> Dict[str, Any]:
    value = args.get(key)
    if not isinstance(value, dict) or not value:
        raise ToolError(f"'{key}' must be a non-empty object")
    return value


# ───────────────────────────── tools ─────────────────────────────

def _t_list_tasks(args, db):
    res = svc.list_tasks(overdue=_bool(args, "overdue"), status=_str(args, "status"), ongoing=_bool(args, "ongoing"),
                         search=_str(args, "search"), limit=_int(args, "limit", 50, 1, 200),
                         offset=_int(args, "offset", 0, 0), db=db)
    for task in res["tasks"]:
        task.pop("comments_raw", None)           # the dated entries carry the same text
    return res


def _t_get_task(args, db):
    return svc.get_task(_int(args, "id", required=True), db)


def _t_whatsapp_link(args, db):
    emp = args.get("employee_id")
    if emp is not None and (isinstance(emp, bool) or not isinstance(emp, int)):
        raise ToolError("'employee_id' must be an integer")
    return svc.whatsapp_link(_int(args, "id", required=True), emp, _str(args, "text", max_len=1500), db)


def _t_update_task(args, db):
    body = svc.TaskPatch(fields=_dict(args, "fields"), note=_str(args, "note"), dry_run=_bool(args, "dry_run", False))
    return svc.update_one(_int(args, "id", required=True), body, db)


def _t_bulk(args, db):
    raw = args.get("updates")
    if not isinstance(raw, list) or not raw:
        raise ToolError("'updates' must be a non-empty list")
    items = []
    for entry in raw:
        if not isinstance(entry, dict) or "id" not in entry or "fields" not in entry:
            raise ToolError("each update needs 'id' and 'fields'")
        items.append(svc.BulkItem(id=entry["id"], fields=entry["fields"]))
    return svc.bulk_update(svc.BulkPatch(updates=items, note=_str(args, "note"), dry_run=_bool(args, "dry_run", True)), db)


def _t_add_comment(args, db):
    body = svc.TaskPatch(fields={"add_comment": _str(args, "text", required=True, max_len=2000)},
                         note=_str(args, "note"), dry_run=_bool(args, "dry_run", False))
    return svc.update_one(_int(args, "id", required=True), body, db)


def _t_list_audit(args, db):
    since = None
    if args.get("since"):
        try:
            since = datetime.fromisoformat(str(args["since"]).replace("Z", "+00:00"))
        except ValueError:
            raise ToolError("'since' must be an ISO date or date-time")
    return svc.audit_log(task_id=_int(args, "task_id"), batch_id=_str(args, "batch_id"), since=since,
                         include_undone=_bool(args, "include_undone", True), limit=_int(args, "limit", 50, 1, 500), db=db)


def _t_undo_change(args, db):
    return svc.undo_entry(_int(args, "entry_id", required=True), _bool(args, "dry_run", False), _bool(args, "force", False), db)


def _t_undo_batch(args, db):
    return svc.undo_batch(_str(args, "batch_id", required=True), _bool(args, "dry_run", False), _bool(args, "force", False), db)


HANDLERS = {"list_tasks": _t_list_tasks, "get_task": _t_get_task, "whatsapp_link": _t_whatsapp_link, "update_task": _t_update_task,
            "bulk_update_tasks": _t_bulk, "add_comment": _t_add_comment, "list_audit": _t_list_audit,
            "undo_change": _t_undo_change, "undo_batch": _t_undo_batch}


def _result(payload: Any, is_error: bool = False) -> dict:
    text = json.dumps(payload, ensure_ascii=False, default=str)
    if len(text) > MAX_RESULT_CHARS:
        text, is_error = json.dumps({"error": "Result too large; narrow it with filters or a smaller limit."}), True
    return {"content": [{"type": "text", "text": text}], "isError": is_error}


def _call_tool(params: dict, ctx: dict, db) -> dict:
    name, args = params.get("name"), params.get("arguments") or {}
    handler = HANDLERS.get(name)
    if handler is None:
        raise KeyError(name)
    if not isinstance(args, dict):
        return _result({"error": "arguments must be an object"}, True)
    actor = f"{ctx['username']} via {ctx.get('client_name') or 'MCP client'}"
    marker = svc.audit_context.set({"actor": actor, "via": f"MCP {name}"})
    try:
        return _result(handler(args, db))
    except ToolError as exc:
        return _result({"error": str(exc)}, True)
    except ValidationError as exc:
        return _result({"error": "invalid arguments", "details": [e["msg"] for e in exc.errors()]}, True)
    except HTTPException as exc:
        db.rollback()
        return _result({"error": exc.detail, "status": exc.status_code}, True)
    except Exception:
        db.rollback()
        logger.exception("MCP tool %s failed", name)
        return _result({"error": "internal error"}, True)
    finally:
        svc.audit_context.reset(marker)


# ───────────────────────────── JSON-RPC plumbing ─────────────────────────────

def _rpc_error(mid, code: int, message: str) -> dict:
    return {"jsonrpc": "2.0", "id": mid, "error": {"code": code, "message": message}}


def _dispatch(msg: Any, ctx: dict, db) -> Optional[dict]:
    if not isinstance(msg, dict) or msg.get("jsonrpc") != "2.0":
        return _rpc_error(None, -32600, "Invalid Request")
    if "method" not in msg:
        return None                                   # a client response/ack: nothing to do
    method, mid, params = msg["method"], msg.get("id"), msg.get("params") or {}
    notification = "id" not in msg
    if not isinstance(params, dict):
        return None if notification else _rpc_error(mid, -32602, "params must be an object")
    if method.startswith("notifications/"):
        return None
    if method == "initialize":
        wanted = params.get("protocolVersion")
        version = wanted if wanted in SUPPORTED_VERSIONS else SUPPORTED_VERSIONS[0]
        result = {"protocolVersion": version, "capabilities": {"tools": {"listChanged": False}},
                  "serverInfo": {"name": "review-dashboard", "version": "1.0.0"}, "instructions": INSTRUCTIONS}
    elif method == "ping":
        result = {}
    elif method == "tools/list":
        result = {"tools": TOOLS}
    elif method == "tools/call":
        try:
            result = _call_tool(params, ctx, db)
        except KeyError as exc:
            return _rpc_error(mid, -32602, f"Unknown tool: {exc.args[0]}")
    else:
        return None if notification else _rpc_error(mid, -32601, f"Method not found: {method}")
    return None if notification else {"jsonrpc": "2.0", "id": mid, "result": result}


def _origin_ok(request: Request) -> bool:
    origin = request.headers.get("origin")
    if not origin:
        return True
    host = (urlsplit(origin).hostname or "").lower()
    request_host = (request.headers.get("x-forwarded-host") or request.headers.get("host") or "").split(",")[0].split(":")[0].lower()
    allowed = _allowed_redirect_hosts() + ["localhost", "127.0.0.1"]
    return host == request_host or any(host == h or host.endswith("." + h) for h in allowed)


def _unauthorized(request: Request) -> JSONResponse:
    return JSONResponse({"error": "invalid_token", "error_description": "Missing or invalid access token"}, status_code=401, headers={
        "WWW-Authenticate": f'Bearer resource_metadata="{base_url(request)}/.well-known/oauth-protected-resource/mcp"',
        "Cache-Control": "no-store"})


def _bearer(request: Request) -> Optional[str]:
    header = request.headers.get("authorization") or ""
    return header.split(" ", 1)[1].strip() if header.lower().startswith("bearer ") else None


def _process(body: bytes, token: Optional[str], resource: str):
    db = SessionLocal()
    try:
        ctx = verify_access_token(db, token or "", resource)
        if ctx is None:
            return 401, None
        try:
            payload = json.loads(body)
        except (ValueError, UnicodeDecodeError):
            return 400, _rpc_error(None, -32700, "Parse error")
        if isinstance(payload, list):
            replies = [r for r in (_dispatch(m, ctx, db) for m in payload) if r is not None]
            return (200, replies) if replies else (202, None)
        reply = _dispatch(payload, ctx, db)
        return (200, reply) if reply is not None else (202, None)
    finally:
        db.close()


@router.post("/mcp")
@router.post("/mcp/")
async def mcp_post(request: Request):
    if not _origin_ok(request):
        return JSONResponse({"error": "forbidden origin"}, status_code=403)
    status, payload = await run_in_threadpool(_process, await request.body(), _bearer(request), resource_url(request))
    if status == 401:
        return _unauthorized(request)
    if payload is None:
        return Response(status_code=status)
    return JSONResponse(payload, status_code=status, headers={"Cache-Control": "no-store"})


@router.get("/mcp")
@router.get("/mcp/")
@router.delete("/mcp")
@router.delete("/mcp/")
async def mcp_other(request: Request):
    # No server-initiated stream and no sessions: only POST is supported.
    db = SessionLocal()
    try:
        authed = verify_access_token(db, _bearer(request) or "", resource_url(request)) is not None
    finally:
        db.close()
    if not authed:
        return _unauthorized(request)
    return JSONResponse({"error": "method not allowed"}, status_code=405, headers={"Allow": "POST"})
