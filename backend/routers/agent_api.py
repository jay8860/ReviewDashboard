"""Agent API: read and edit tasks with an API key (AGENT_API_KEY), tasks only.

Every endpoint requires `Authorization: Bearer <AGENT_API_KEY>` (router-level dependency).
Every field changed through this API is written to `agent_audit_log` so it can be undone.
There is deliberately no delete endpoint.
"""
import contextvars
import json
import re
import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import and_, func, or_
from sqlalchemy.orm import Session, joinedload, selectinload

import models
import whatsapp_links
from agent_auth import require_agent_key
from database import get_db
from routers.tasks import ONGOING_REASON, _normalize_assignee_payload, apply_task_update, ongoing_condition

router = APIRouter(dependencies=[Depends(require_agent_key)])

# Who is making the change; set by the MCP server (OAuth user) and defaults to the API key.
audit_context: contextvars.ContextVar = contextvars.ContextVar("agent_audit_context", default=None)

OPEN_EXCLUDED = ("Completed", "Closed", "Provisional Complete")
STATUSES = {"pending": "Pending", "overdue": "Overdue", "completed": "Completed", "closed": "Closed",
            "provisional complete": "Provisional Complete"}
PRIORITIES = {"low": "Low", "normal": "Normal", "high": "High", "critical": "Critical"}
MAX_BULK = 200

# Fields the agent may edit (task identity fields such as task_number/description are not editable).
SNAP_FIELDS = ["deadline_date", "allocated_date", "time_given", "status", "priority", "steno_comment", "remarks",
               "closure_reason", "completion_date", "is_pinned", "is_today", "assigned_agency", "assigned_employee_ids"]
TEXT_LIMITS = {"steno_comment": 10000, "remarks": 5000, "closure_reason": 1000, "assigned_agency": 255, "time_given": 100}


# ───────────────────────────── comments (dated entries) ─────────────────────────────

_MONTH = r"(?P<m>Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)"
_ENTRY_START = re.compile(
    r"^\s*(?:(?P<d>\d{1,2})(?:st|nd|rd|th)?[\s.]+" + _MONTH + r"\.?(?:[\s,]+(?P<y>\d{4}))?"
    r"|(?P<d2>\d{1,2})[./-](?P<m2>\d{1,2})[./-](?P<y2>\d{4}))\s*[-–—:]\s*",
    re.IGNORECASE,
)
_MONTHS = {k: i for i, k in enumerate(["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"], 1)}


def parse_comments(text: Optional[str], ref: Optional[date]) -> List[dict]:
    """Split the comment log into dated entries. Entries start on a line beginning with a date such as
    "9th October - ..." or "4 Dec 2026 — ...". A missing year is inferred from the task's allocation date."""
    if not text or not text.strip():
        return []
    entries: List[dict] = []
    current: Optional[dict] = None

    def finish():
        if current is not None:
            current["text"] = "\n".join(current.pop("_lines")).strip()
            if current["text"] or current["date_text"]:
                entries.append(current)

    for line in text.replace("\r\n", "\n").split("\n"):
        m = _ENTRY_START.match(line)
        if m:
            finish()
            day = int(m.group("d") or m.group("d2"))
            month = _MONTHS[m.group("m").lower()[:3]] if m.group("m") else int(m.group("m2"))
            year_txt = m.group("y") or m.group("y2")
            year, inferred = (int(year_txt), False) if year_txt else ((ref or date.today()).year, True)
            parsed: Optional[date]
            try:
                parsed = date(year, month, day)
                if inferred and ref and parsed < ref - timedelta(days=45):
                    parsed = date(year + 1, month, day)
            except ValueError:
                parsed = None
            current = {"date": parsed.isoformat() if parsed else None, "date_text": line[:m.end()].strip(" -–—:"),
                       "date_inferred": bool(parsed and inferred), "_lines": [line[m.end():]]}
        else:
            if current is None:
                current = {"date": None, "date_text": "", "date_inferred": False, "_lines": []}
            current["_lines"].append(line)
    finish()
    return entries


# ───────────────────────────── task views and snapshots ─────────────────────────────

def _iso(value):
    return value.isoformat() if isinstance(value, (date, datetime)) else value


def _assignee_ids(task: models.Task) -> List[int]:
    return [i for i in (task.assigned_employee_id, task.secondary_assigned_employee_id,
                        task.tertiary_assigned_employee_id) if i]


def _snapshot(task: models.Task) -> dict:
    return {
        "deadline_date": _iso(task.deadline_date), "allocated_date": _iso(task.allocated_date),
        "time_given": task.time_given, "status": task.status, "priority": task.priority,
        "steno_comment": task.steno_comment, "remarks": task.remarks, "closure_reason": task.closure_reason,
        "completion_date": task.completion_date, "is_pinned": bool(task.is_pinned), "is_today": bool(task.is_today),
        "assigned_agency": task.assigned_agency, "assigned_employee_ids": _assignee_ids(task),
    }


def _diff(before: dict, after: dict) -> List[dict]:
    return [{"field": k, "old": before[k], "new": after[k]} for k in SNAP_FIELDS if before[k] != after[k]]


def _is_overdue(task: models.Task, today: date) -> bool:
    return bool(task.deadline_date and task.deadline_date < today and not task.completion_date
                and (task.status or "Pending") not in OPEN_EXCLUDED)


def _task_view(task: models.Task, today: date) -> dict:
    ref = task.allocated_date or (task.created_at.date() if task.created_at else None)
    comments = parse_comments(task.steno_comment, ref)
    dated = [c["date"] for c in comments if c["date"]]
    overdue = _is_overdue(task, today)
    return {
        "id": task.id,
        "task_number": task.task_number,
        "description": task.description,
        "allocated_date": _iso(task.allocated_date),
        "deadline_date": _iso(task.deadline_date),
        "time_given": task.time_given,
        "status": task.status,
        "priority": task.priority,
        "overdue": overdue,
        "days_overdue": (today - task.deadline_date).days if overdue else None,
        "ongoing": task.closure_reason == ONGOING_REASON and not task.completion_date
                   and (task.status or "Pending") in ("Pending", "Overdue", "In Progress"),
        "closure_reason": task.closure_reason,
        "completion_date": task.completion_date,
        "assigned_agency": task.assigned_agency,
        "assignees": [{"id": e.id, "name": e.name, "designation": e.display_username}
                      for e in (task.assigned_employee, task.secondary_assigned_employee,
                                task.tertiary_assigned_employee) if e],
        "remarks": task.remarks,
        "comments": comments,
        "comment_count": len(comments),
        "last_comment_date": max(dated) if dated else None,
        "comments_raw": task.steno_comment,
        "comments_updated_at": _iso(task.steno_comment_updated_at),
        "is_pinned": bool(task.is_pinned),
        "is_today": bool(task.is_today),
        "created_at": _iso(task.created_at),
    }


def _load_options():
    return (joinedload(models.Task.assigned_employee), joinedload(models.Task.secondary_assigned_employee),
            joinedload(models.Task.tertiary_assigned_employee), selectinload(models.Task.attachments))


# ───────────────────────────── validation of edits ─────────────────────────────

def _coerce(key: str, value: Any):
    if key in ("deadline_date", "allocated_date"):
        if value is None:
            return None
        try:
            return date.fromisoformat(str(value))
        except ValueError:
            raise ValueError("must be YYYY-MM-DD or null")
    if key == "completion_date":
        if value in (None, ""):
            return None
        try:
            return date.fromisoformat(str(value)).isoformat()
        except ValueError:
            raise ValueError("must be YYYY-MM-DD or null")
    if key == "status":
        canon = STATUSES.get(str(value).strip().lower())
        if not canon:
            raise ValueError(f"must be one of {sorted(STATUSES.values())}")
        return canon
    if key == "priority":
        canon = PRIORITIES.get(str(value).strip().lower())
        if not canon:
            raise ValueError(f"must be one of {sorted(PRIORITIES.values())}")
        return canon
    if key in ("is_pinned", "is_today"):
        if not isinstance(value, bool):
            raise ValueError("must be true or false")
        return value
    if key == "assigned_employee_ids":
        if not isinstance(value, list) or not all(isinstance(i, int) and not isinstance(i, bool) for i in value):
            raise ValueError("must be a list of employee ids")
        if len(value) > 3:
            raise ValueError("at most 3 assignees")
        return value
    if key in TEXT_LIMITS:
        if value is None:
            return None
        if not isinstance(value, str):
            raise ValueError("must be text or null")
        if len(value) > TEXT_LIMITS[key]:
            raise ValueError(f"too long (max {TEXT_LIMITS[key]} characters)")
        return value
    raise ValueError("not an editable field")


def _clean_fields(task: models.Task, fields: Dict[str, Any]):
    errors: List[str] = []
    payload: Dict[str, Any] = {}
    fields = dict(fields or {})
    add_comment = fields.pop("add_comment", None)
    for key, value in fields.items():
        if key not in SNAP_FIELDS:
            errors.append(f"'{key}' is not an editable field (editable: {', '.join(SNAP_FIELDS)}, add_comment)")
            continue
        try:
            payload[key] = _coerce(key, value)
        except ValueError as exc:
            errors.append(f"{key}: {exc}")
    if add_comment is not None:
        text = str(add_comment).strip()
        if "steno_comment" in payload:
            errors.append("use either steno_comment or add_comment, not both")
        elif not text or len(text) > 2000:
            errors.append("add_comment: must be 1-2000 characters")
        else:
            today = date.today()
            stamp = f"{today.day} {today.strftime('%b')} {today.year} — {text}"
            existing = (task.steno_comment or "").rstrip()
            payload["steno_comment"] = f"{existing}\n{stamp}" if existing else stamp
    if not payload and not errors:
        errors.append("no fields to update")
    return payload, errors


def _apply_one(db: Session, task: models.Task, fields: Dict[str, Any]):
    before = _snapshot(task)
    payload, errors = _clean_fields(task, fields)
    if errors:
        return before, before, errors
    try:
        apply_task_update(db, task, payload)
    except HTTPException as exc:
        return before, before, [str(exc.detail)]
    return before, _snapshot(task), []


def _write_audit(db: Session, batch_id: str, task: models.Task, changes: List[dict], note: Optional[str],
                 endpoint: str, undo_of: Optional[int] = None):
    ctx = audit_context.get() or {}
    for ch in changes:
        db.add(models.AgentAuditLog(
            batch_id=batch_id, task_id=task.id, task_number=task.task_number, field=ch["field"],
            old_value=json.dumps(ch["old"], ensure_ascii=False), new_value=json.dumps(ch["new"], ensure_ascii=False),
            actor=ctx.get("actor", "agent-key"), note=note, endpoint=ctx.get("via") or endpoint, undo_of=undo_of))


def _get_task(db: Session, task_id: int) -> models.Task:
    task = db.query(models.Task).options(*_load_options()).filter(models.Task.id == task_id).first()
    if not task:
        raise HTTPException(status_code=404, detail="Task not found")
    return task


# ───────────────────────────── read endpoints ─────────────────────────────

@router.get("/ping")
def ping():
    """Cheap check that the key is accepted."""
    return {"ok": True}


def _overdue_condition(today: date):
    return and_(
        models.Task.deadline_date.isnot(None),
        models.Task.deadline_date < today,
        models.Task.completion_date.is_(None),
        func.coalesce(models.Task.status, "Pending").notin_(OPEN_EXCLUDED),
    )


@router.get("/tasks")
def list_tasks(
    overdue: Optional[bool] = Query(None, description="true: only overdue open tasks; false: exclude them"),
    status: Optional[str] = Query(None, description="comma-separated statuses"),
    ongoing: Optional[bool] = None,
    search: Optional[str] = None,
    limit: int = Query(200, ge=1, le=1000),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
):
    today = date.today()
    q = db.query(models.Task).options(*_load_options())
    if overdue is True:
        q = q.filter(_overdue_condition(today))
    elif overdue is False:
        q = q.filter(~_overdue_condition(today))
    if status:
        wanted = [STATUSES.get(s.strip().lower(), s.strip()) for s in status.split(",") if s.strip()]
        q = q.filter(models.Task.status.in_(wanted))
    if ongoing is True:
        q = q.filter(ongoing_condition())
    elif ongoing is False:
        q = q.filter(~ongoing_condition())
    if search:
        like = f"%{search.strip()}%"
        q = q.filter(or_(models.Task.task_number.ilike(like), models.Task.description.ilike(like),
                         models.Task.steno_comment.ilike(like)))
    total = q.count()
    rows = (q.order_by(models.Task.deadline_date.asc().nullslast(), models.Task.id.asc())
            .offset(offset).limit(limit).all())
    views = [_task_view(t, today) for t in rows]
    ceos: list = []
    for t, v in zip(rows, views):
        # fetch the Janpad CEO list once, only if some task is assigned to "All CEOs"
        if not ceos and any(a and whatsapp_links.is_all_ceos(a) for a in (t.assigned_employee, t.secondary_assigned_employee, t.tertiary_assigned_employee)):
            ceos.extend(whatsapp_links.jp_ceos(db))
        whatsapp_links.decorate_task_view(db, t, v, _ceo_cache=ceos or None)
    return {"total": total, "count": len(rows), "offset": offset, "today": today.isoformat(), "tasks": views}


@router.get("/tasks/{task_id}")
def get_task(task_id: int, db: Session = Depends(get_db)):
    task = _get_task(db, task_id)
    view = _task_view(task, date.today())
    whatsapp_links.decorate_task_view(db, task, view)
    return view


@router.get("/tasks/{task_id}/whatsapp")
def whatsapp_link(task_id: int, employee_id: Optional[int] = None, text: Optional[str] = Query(None, max_length=whatsapp_links.MAX_TEXT),
                  db: Session = Depends(get_db)):
    """Read-only: click-to-chat WhatsApp links for the task's assignees (or one of them). Nothing is sent."""
    task = _get_task(db, task_id)
    custom = text is not None and text.strip() != ""
    message = text.strip() if custom else whatsapp_links.default_message(task)
    emps = [e for e in (task.assigned_employee, task.secondary_assigned_employee, task.tertiary_assigned_employee) if e]
    if employee_id is not None:
        emps = [e for e in emps if e.id == employee_id]
        if not emps:
            raise HTTPException(status_code=404, detail="That employee is not an assignee of this task")
    links, no_number, ceos = [], [], None
    for emp in emps:
        if whatsapp_links.is_all_ceos(emp):
            ceos = whatsapp_links.jp_ceos(db) if ceos is None else ceos
            for c in ceos:
                p = whatsapp_links._person(c, message)
                (links if p["whatsapp_url"] else no_number).append({**p, "via": "All CEOs"})
            continue
        p = whatsapp_links._person(emp, message)
        (links if p["whatsapp_url"] else no_number).append(p)
    return {"task_id": task.id, "task_number": task.task_number, "text": message, "text_is_default": not custom,
            "links": links, "no_number_on_record": [{"id": p["id"], "name": p["name"]} for p in no_number],
            "pick_a_contact_url": whatsapp_links.build_url("", message),
            "note": "Read-only: open a link on the phone to get WhatsApp with the message ready. Nothing was sent."}


# ───────────────────────────── edit endpoints ─────────────────────────────

class TaskPatch(BaseModel):
    fields: Dict[str, Any] = Field(..., description="field -> new value (see editable fields); add_comment appends a dated comment")
    note: Optional[str] = Field(None, max_length=1000, description="why the change was made; stored in the audit log")
    dry_run: bool = False


class BulkItem(BaseModel):
    id: int
    fields: Dict[str, Any]


class BulkPatch(BaseModel):
    updates: List[BulkItem]
    note: Optional[str] = Field(None, max_length=1000)
    dry_run: bool = False


@router.patch("/tasks/{task_id}")
def update_one(task_id: int, body: TaskPatch, db: Session = Depends(get_db)):
    task = _get_task(db, task_id)
    before, after, errors = _apply_one(db, task, body.fields)
    if errors:
        db.rollback()
        raise HTTPException(status_code=422, detail={"errors": errors})
    changes = _diff(before, after)
    result = {"task_id": task.id, "task_number": task.task_number, "dry_run": body.dry_run, "changes": changes}
    if body.dry_run or not changes:
        db.rollback()
        return {**result, "saved": False}
    batch_id = uuid.uuid4().hex
    _write_audit(db, batch_id, task, changes, body.note, f"PATCH /api/agent/tasks/{task_id}")
    db.commit()
    return {**result, "saved": True, "batch_id": batch_id}


@router.post("/tasks/bulk-update")
def bulk_update(body: BulkPatch, db: Session = Depends(get_db)):
    if not body.updates:
        raise HTTPException(status_code=422, detail="updates is empty")
    if len(body.updates) > MAX_BULK:
        raise HTTPException(status_code=422, detail=f"at most {MAX_BULK} updates per request")
    ids = [u.id for u in body.updates]
    if len(set(ids)) != len(ids):
        raise HTTPException(status_code=422, detail="each task id may appear only once")

    results, staged, failed = [], [], False
    for item in body.updates:
        task = db.query(models.Task).options(*_load_options()).filter(models.Task.id == item.id).first()
        if not task:
            results.append({"id": item.id, "ok": False, "errors": ["Task not found"], "changes": []})
            failed = True
            continue
        before, after, errors = _apply_one(db, task, item.fields)
        changes = _diff(before, after)
        results.append({"id": task.id, "task_number": task.task_number, "ok": not errors,
                        "errors": errors, "changes": changes})
        failed = failed or bool(errors)
        if not errors and changes:
            staged.append((task, changes))

    summary = {"dry_run": body.dry_run, "requested": len(body.updates),
               "tasks_changed": len(staged), "fields_changed": sum(len(c) for _, c in staged)}
    if failed:
        db.rollback()
        payload = {**summary, "saved": False, "ok": False, "results": results}
        if body.dry_run:
            return payload
        raise HTTPException(status_code=422, detail=payload)
    if body.dry_run or not staged:
        db.rollback()
        return {**summary, "saved": False, "ok": True, "results": results}
    batch_id = uuid.uuid4().hex
    for task, changes in staged:
        _write_audit(db, batch_id, task, changes, body.note, "POST /api/agent/tasks/bulk-update")
    db.commit()
    return {**summary, "saved": True, "ok": True, "batch_id": batch_id, "results": results}


# ───────────────────────────── audit log and undo ─────────────────────────────

def _entry_view(e: models.AgentAuditLog) -> dict:
    return {"id": e.id, "batch_id": e.batch_id, "task_id": e.task_id, "task_number": e.task_number,
            "field": e.field, "old": json.loads(e.old_value) if e.old_value is not None else None,
            "new": json.loads(e.new_value) if e.new_value is not None else None,
            "changed_at": _iso(e.changed_at), "actor": e.actor, "note": e.note, "endpoint": e.endpoint,
            "undone_at": _iso(e.undone_at), "undo_of": e.undo_of}


@router.get("/audit")
def audit_log(
    task_id: Optional[int] = None,
    batch_id: Optional[str] = None,
    since: Optional[datetime] = None,
    include_undone: bool = True,
    limit: int = Query(100, ge=1, le=500),
    db: Session = Depends(get_db),
):
    q = db.query(models.AgentAuditLog)
    if task_id is not None:
        q = q.filter(models.AgentAuditLog.task_id == task_id)
    if batch_id:
        q = q.filter(models.AgentAuditLog.batch_id == batch_id)
    if since is not None:
        q = q.filter(models.AgentAuditLog.changed_at >= since)
    if not include_undone:
        q = q.filter(models.AgentAuditLog.undone_at.is_(None))
    rows = q.order_by(models.AgentAuditLog.id.desc()).limit(limit).all()
    return {"count": len(rows), "entries": [_entry_view(e) for e in rows]}


def _restore(db: Session, task: models.Task, field: str, value: Any):
    """Put one field back exactly as it was (no side effects)."""
    if field in ("deadline_date", "allocated_date"):
        value = date.fromisoformat(value) if value else None
    if field == "assigned_employee_ids":
        fields = {"assigned_employee_ids": list(value or [])}
        _normalize_assignee_payload(db, fields, task)
        for k in ("assigned_employee_id", "secondary_assigned_employee_id", "tertiary_assigned_employee_id"):
            setattr(task, k, fields[k])
        return
    setattr(task, field, value)
    if field == "steno_comment":
        task.steno_comment_updated_at = datetime.utcnow()


def _undo(db: Session, entries: List[models.AgentAuditLog], force: bool, dry_run: bool, endpoint: str):
    results, staged, failed = [], [], False
    for e in sorted(entries, key=lambda x: x.id, reverse=True):          # newest first
        row = {"entry_id": e.id, "task_id": e.task_id, "field": e.field}
        if e.undone_at is not None:
            results.append({**row, "ok": False, "error": "already undone"}); failed = True; continue
        task = db.query(models.Task).options(*_load_options()).filter(models.Task.id == e.task_id).first()
        if not task:
            results.append({**row, "ok": False, "error": "task no longer exists"}); failed = True; continue
        current = _snapshot(task)[e.field]
        logged_new = json.loads(e.new_value) if e.new_value is not None else None
        if current != logged_new and not force:
            results.append({**row, "ok": False, "error": "value changed since this edit; pass force=true to override",
                            "current": current, "logged_new": logged_new}); failed = True; continue
        old = json.loads(e.old_value) if e.old_value is not None else None
        before = _snapshot(task)
        try:
            _restore(db, task, e.field, old)
        except (HTTPException, ValueError) as exc:
            results.append({**row, "ok": False, "error": str(getattr(exc, "detail", exc))}); failed = True; continue
        changes = _diff(before, _snapshot(task))
        results.append({**row, "ok": True, "restores": old, "changes": changes})
        staged.append((task, changes, e))
    summary = {"dry_run": dry_run, "requested": len(entries)}
    if failed:
        db.rollback()
        payload = {**summary, "saved": False, "ok": False, "results": results}
        if dry_run:
            return payload
        raise HTTPException(status_code=409, detail=payload)
    if dry_run or not staged:
        db.rollback()
        return {**summary, "saved": False, "ok": True, "results": results}
    batch_id = uuid.uuid4().hex
    now = datetime.now(timezone.utc)
    for task, changes, e in staged:
        e.undone_at = now
        _write_audit(db, batch_id, task, changes, f"undo of audit entry {e.id}", endpoint, undo_of=e.id)
    db.commit()
    return {**summary, "saved": True, "ok": True, "batch_id": batch_id, "results": results}


@router.post("/audit/{entry_id}/undo")
def undo_entry(entry_id: int, dry_run: bool = False, force: bool = False, db: Session = Depends(get_db)):
    entry = db.query(models.AgentAuditLog).filter(models.AgentAuditLog.id == entry_id).first()
    if not entry:
        raise HTTPException(status_code=404, detail="Audit entry not found")
    return _undo(db, [entry], force, dry_run, f"POST /api/agent/audit/{entry_id}/undo")


@router.post("/audit/batches/{batch_id}/undo")
def undo_batch(batch_id: str, dry_run: bool = False, force: bool = False, db: Session = Depends(get_db)):
    entries = db.query(models.AgentAuditLog).filter(models.AgentAuditLog.batch_id == batch_id).all()
    if not entries:
        raise HTTPException(status_code=404, detail="Batch not found")
    return _undo(db, entries, force, dry_run, f"POST /api/agent/audit/batches/{batch_id}/undo")
