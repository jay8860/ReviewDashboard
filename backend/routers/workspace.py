"""Data for the new design (served at /new).

GET  /api/workspace/state    every row the signed-in user may see, in one answer
POST /api/workspace/changes  only the fields that changed, applied together or not at all
PUT  /api/workspace/pages    the order in which this user wants the tabs

Both designs read and write the same tables, so a user can switch between them at any time.
"""
import gzip
import hashlib
import json
import logging
import os
import re
import shutil
import sqlite3
import threading
from collections import OrderedDict
from dataclasses import dataclass, field
from datetime import date, datetime
from typing import Any, Dict, FrozenSet, List, Literal, Optional, Set, Type, Union

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel
from sqlalchemy import Boolean, Date, DateTime, Float, Integer, select
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session

import models
from database import engine, get_db
from routers.auth import get_current_user, parse_module_access, user_to_dict
from routers.field_visits import _ensure_default_gp_master
from routers.guard import remember_browser
from routers.planner import _get_or_create_settings, _normalize_event_type, _normalize_status
from routers.sheets import FIGURES, log_point
from routers.tasks import _normalize_task_status, _sync_task_statuses, generate_task_number

router = APIRouter()
logger = logging.getLogger(__name__)

ANY: FrozenSet[str] = frozenset()  # empty set of modules = everyone who is signed in
NEVER_WRITTEN = {"id", "created_at", "updated_at"}
APPEND_COLUMNS = {"steno_comment", "notes", "note_text", "remarks", "details"}
TEXT_LIMIT = 200_000


def mods(*names: str) -> FrozenSet[str]:
    return frozenset(names)


@dataclass(frozen=True)
class Spec:
    model: Type
    read: FrozenSet[str]
    insert: Optional[FrozenSet[str]] = None  # None = not through this endpoint
    change: Optional[FrozenSet[str]] = None
    hidden: Set[str] = field(default_factory=set)      # never sent to the page
    read_only: Set[str] = field(default_factory=set)   # sent, but not accepted back


_DEPT = mods("departments")
_DEPT_READ = mods("departments", "overview", "planner")
_TASK_READ = mods("tasks", "overview", "analytics", "employees", "departments", "planner", "todos", "field_visits")

# Order matters: a row may only point at rows of tables above it.
TABLES: "OrderedDict[str, Spec]" = OrderedDict([
    ("departments", Spec(models.Department, ANY, _DEPT, _DEPT)),
    ("employees", Spec(models.Employee, ANY, mods("employees"), mods("employees"))),
    ("department_meetings", Spec(models.DepartmentMeeting, _DEPT_READ, mods("departments", "planner"), mods("departments", "planner"))),
    ("dept_data_grids", Spec(models.DeptDataGrid, _DEPT, _DEPT, _DEPT)),
    ("tasks", Spec(models.Task, _TASK_READ, mods("tasks", "todos", "departments"), mods("tasks"), read_only={"steno_comment_updated_at"})),
    ("agenda_points", Spec(models.AgendaPoint, _DEPT_READ, _DEPT, _DEPT)),
    ("review_programs", Spec(models.ReviewProgram, _DEPT_READ, _DEPT, _DEPT)),
    ("review_sessions", Spec(models.ReviewSession, _DEPT_READ, _DEPT, _DEPT)),
    ("action_points", Spec(models.ActionPoint, _DEPT_READ | mods("tasks"), _DEPT, _DEPT)),
    ("checklist_templates", Spec(models.ChecklistTemplate, _DEPT, _DEPT, _DEPT)),
    ("checklist_responses", Spec(models.ChecklistResponse, _DEPT, _DEPT, _DEPT)),
    ("planner_events", Spec(models.PlannerEvent, mods("planner", "overview", "departments", "field_visits"),
                            mods("planner", "departments", "field_visits", "tasks"), mods("planner", "departments", "field_visits"))),
    ("planner_settings", Spec(models.PlannerSettings, mods("planner", "overview", "field_visits", "departments", "tasks"),
                              None, mods("planner"), read_only={"outbound_ics_token", "last_ics_sync_at"})),
    ("field_visit_drafts", Spec(models.FieldVisitDraft, mods("field_visits", "overview", "planner"),
                                mods("field_visits", "planner"), mods("field_visits", "planner"))),
    ("field_visit_planning_notes", Spec(models.FieldVisitPlanningNote, mods("field_visits", "tasks", "todos"),
                                        mods("field_visits", "tasks", "todos"), mods("field_visits", "tasks", "todos"))),
    ("todo_items", Spec(models.TodoItem, mods("todos"), mods("todos"), mods("todos", "tasks"))),
    ("gram_panchayats", Spec(models.GramPanchayat, mods("field_visits", "tasks"), mods("field_visits"), mods("field_visits"))),
    ("field_visit_gp_visits", Spec(models.FieldVisitGPVisit, mods("field_visits"), mods("field_visits"), mods("field_visits"))),
    # Files have their own upload, download and delete endpoints.
    ("document_attachments", Spec(models.DocumentAttachment, _DEPT, hidden={"extracted_text", "analysis_output", "file_path", "stored_filename"})),
    ("task_attachments", Spec(models.TaskAttachment, _TASK_READ, hidden={"file_path", "stored_filename", "telegram_file_id"})),
])


def _user_modules(user: models.User) -> Set[str]:
    return set(parse_module_access(user.module_access, user.role))


def _allowed(user_modules: Set[str], needed: Optional[FrozenSet[str]]) -> bool:
    return needed is not None and (not needed or bool(user_modules & needed))


def _plain(value: Any) -> Any:
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    return value


def _row_dict(row: Any, spec: Spec) -> Dict[str, Any]:
    return {c.name: _plain(getattr(row, c.name)) for c in spec.model.__table__.columns if c.name not in spec.hidden}


def _read_table(db: Session, spec: Spec) -> List[Dict[str, Any]]:
    cols = [c for c in spec.model.__table__.columns if c.name not in spec.hidden]
    rows = db.execute(select(*cols).order_by(spec.model.__table__.c.id.asc())).mappings().all()
    return [{key: _plain(value) for key, value in row.items()} for row in rows]


def packed(request: Request, body: bytes, media_type: str, headers: Optional[Dict[str, str]] = None) -> Response:
    """Send text compressed when the browser accepts it: it is about a fifth of the size on a phone connection."""
    headers = {"Vary": "Accept-Encoding", **(headers or {})}
    if len(body) > 1000 and "gzip" in request.headers.get("accept-encoding", "").lower():
        body, headers["Content-Encoding"] = gzip.compress(body, 5), "gzip"
    return Response(content=body, media_type=media_type, headers=headers)


PAGES = ("today", "tasks", "planner", "departments", "visits", "todos", "officers", "trends")


def _page_order(user: models.User) -> List[str]:
    try:
        order = json.loads(user.page_order or "[]")
    except ValueError:
        return []
    return [p for p in order if p in PAGES] if isinstance(order, list) else []


class PageOrder(BaseModel):
    order: List[str]  # empty: back to the usual order


@router.put("/pages")
def set_page_order(body: PageOrder, db: Session = Depends(get_db), user: models.User = Depends(get_current_user)):
    if len(set(body.order)) != len(body.order) or any(p not in PAGES for p in body.order):
        raise HTTPException(status_code=422, detail="This order of tabs cannot be used")
    user.page_order = json.dumps(body.order) if body.order else None
    db.commit()
    return {"order": _page_order(user)}


@router.get("/state")
def get_state(
    request: Request,
    have: Optional[str] = Query(default=None, description="Hash of the copy the page already holds"),
    db: Session = Depends(get_db),
    user: models.User = Depends(get_current_user),
):
    allowed = _user_modules(user)
    _sync_task_statuses(db)
    if _allowed(allowed, TABLES["planner_settings"].read):
        _get_or_create_settings(db)
    if "field_visits" in allowed:
        _ensure_default_gp_master(db)

    tables: Dict[str, List[Dict[str, Any]]] = {}
    for name, spec in TABLES.items():
        if not _allowed(allowed, spec.read):
            continue
        rows = _read_table(db, spec)
        if name == "planner_settings" and "planner" not in allowed:
            for row in rows:  # the subscription link is a secret of the planner module
                row["outbound_ics_token"] = None
                row["apple_ics_url"] = None
        tables[name] = rows

    me = {**user_to_dict(user), "page_order": _page_order(user)}
    digest = hashlib.sha256(json.dumps([me, tables], default=str, sort_keys=True).encode("utf-8")).hexdigest()[:32]
    if have and have == digest:
        return {"same": True, "hash": digest}
    answer = {
        "hash": digest,
        "user": me,
        "tables": tables,
        "write": {name: {"insert": _allowed(allowed, spec.insert), "change": _allowed(allowed, spec.change)} for name, spec in TABLES.items()},
        "read_at": datetime.utcnow().isoformat() + "Z",
    }
    response = packed(request, json.dumps(answer, ensure_ascii=False).encode("utf-8"), "application/json", {"Cache-Control": "no-store"})
    remember_browser(request, response, request.headers["authorization"].split(" ", 1)[1].strip())
    return response


class Change(BaseModel):
    table: str
    op: Literal["insert", "update", "delete"]
    id: Union[int, str]
    values: Dict[str, Any] = {}
    was: Dict[str, Any] = {}
    add: Dict[str, str] = {}  # text to put below what is already there


class ChangeRequest(BaseModel):
    changes: List[Change]


def _fail(detail: str, code: int = 400):
    raise HTTPException(status_code=code, detail=detail)


def _coerce(column, value: Any) -> Any:
    kind = column.type
    if isinstance(value, str) and not value.strip() and (column.nullable or not isinstance(kind, (Date, DateTime, Integer, Float, Boolean))):
        value = None if column.nullable else ""
    if value is None:
        if column.nullable:
            return None
        if isinstance(kind, (Integer, Float)) and not column.foreign_keys:
            return 0
        if isinstance(kind, Boolean):
            return False
        if isinstance(kind, (Date, DateTime)) or column.foreign_keys:
            _fail(f"{column.table.name}: {column.name} is needed")
        return ""
    try:
        if isinstance(kind, Boolean):
            return value if isinstance(value, bool) else str(value).strip().lower() in {"1", "true", "yes"}
        if isinstance(kind, DateTime):
            return value if isinstance(value, datetime) else datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        if isinstance(kind, Date):
            return date.fromisoformat(str(value)[:10])
        if isinstance(kind, Integer):
            return int(str(value).strip())
        if isinstance(kind, Float):
            return float(value)
    except (TypeError, ValueError):
        _fail(f"{column.table.name}: {column.name} has a value that cannot be used ({str(value)[:40]})")
    if isinstance(value, (dict, list)):
        value = json.dumps(value, ensure_ascii=False)
    text = str(value)
    if len(text) > TEXT_LIMIT:
        _fail(f"{column.table.name}: {column.name} is too long")
    return text


def _same(a: Any, b: Any) -> bool:
    if a in (None, "", False) and b in (None, "", False):
        return True
    return str(_plain(a)).replace("\r\n", "\n") == str(_plain(b)).replace("\r\n", "\n")


def _tidy(table: str, values: Dict[str, Any]) -> None:
    """The same rules the current screens apply before saving."""
    if table == "tasks" and "status" in values:
        values["status"] = _normalize_task_status(values["status"])
    if table == "planner_events":
        if "event_type" in values:
            values["event_type"] = _normalize_event_type(values["event_type"])
        if "status" in values:
            values["status"] = _normalize_status(values["status"])
        if values.get("duration_minutes") is not None:
            values["duration_minutes"] = max(15, int(values["duration_minutes"]))
    if table == "gram_panchayats" and "sample_villages" in values:
        values["village_count"] = len([v for v in re.split(r"[,;]", values["sample_villages"] or "") if v.strip()])
    if table == "field_visit_gp_visits" and "visit_type" in values:
        values["visit_type"] = "legacy" if values["visit_type"] == "legacy" else "exact"
        values["source"] = "legacy" if values["visit_type"] == "legacy" else values.get("source") or "manual"


def _free_number(db: Session, wanted: str) -> Optional[str]:
    """The next free number with the same letters, when two people took the same one at the same time."""
    m = re.fullmatch(r"(.+?-)(\d+)", wanted or "")
    if not m:
        return None
    used = [n for (n,) in db.query(models.Task.task_number).filter(models.Task.task_number.like(f"{m.group(1)}%")).all()]
    highest = max([int(n[len(m.group(1)):]) for n in used if n and n[len(m.group(1)):].isdigit()] + [0])
    return f"{m.group(1)}{highest + 1:0{len(m.group(2))}d}"


# If an answer is lost on a bad connection the page sends the same entry again. It must not be added twice.
_recent: "OrderedDict[tuple, int]" = OrderedDict()
_recent_lock = threading.Lock()


OPEN_WORDS = {None, "", "Pending", "Overdue", "In Progress"}


def _daily_copy() -> None:
    """Before the first change of a day, keep a copy of a file database for a week."""
    path = engine.url.database if engine.url.get_backend_name() == "sqlite" else None
    if not path or path == ":memory:" or not os.path.isfile(path):
        return
    folder = os.path.join(os.path.dirname(os.path.abspath(path)), "backups")
    target = os.path.join(folder, f"tasks-{date.today().isoformat()}.db")
    if os.path.exists(target):
        return
    try:
        os.makedirs(folder, exist_ok=True)
        if shutil.disk_usage(folder).free < os.path.getsize(path) * 3:
            logger.warning("Daily copy skipped: not enough free space")
            return
        part = target + ".part"
        src, dst = sqlite3.connect(path), sqlite3.connect(part)
        try:
            src.backup(dst)
        finally:
            dst.close()
            src.close()
        os.replace(part, target)
        for old in sorted(f for f in os.listdir(folder) if re.fullmatch(r"tasks-\d{4}-\d\d-\d\d\.db", f))[:-7]:
            os.remove(os.path.join(folder, old))
    except (OSError, sqlite3.Error) as exc:
        logger.warning("Daily copy failed: %s", exc)


@router.post("/changes")
def save_changes(
    data: ChangeRequest,
    db: Session = Depends(get_db),
    user: models.User = Depends(get_current_user),
):
    if not data.changes:
        return {"ids": {}, "rows": {}, "kept": []}
    if len(data.changes) > 5000:
        _fail("Too many changes at once")
    allowed = _user_modules(user)
    order = {name: i for i, name in enumerate(TABLES)}
    for ch in data.changes:
        spec = TABLES.get(ch.table)
        if not spec:
            _fail(f"Unknown table: {ch.table}")
        if not _allowed(allowed, spec.insert if ch.op == "insert" else spec.change):
            _fail(f"{user.username} may not change {ch.table.replace('_', ' ')}", 403)

    _daily_copy()
    ids: Dict[str, int] = {}
    kept: List[Dict[str, Any]] = []
    touched: List[tuple] = []

    def usable(spec: Spec, raw: Dict[str, Any]) -> Dict[str, Any]:
        columns = spec.model.__table__.c
        out: Dict[str, Any] = {}
        for key, value in raw.items():
            if key not in columns or key in NEVER_WRITTEN or key in spec.hidden or key in spec.read_only:
                continue
            column = columns[key]
            if column.foreign_keys and isinstance(value, str) and value in ids:
                value = ids[value]
            out[key] = _coerce(column, value)
        return out

    try:
        inserts = sorted((c for c in data.changes if c.op == "insert"), key=lambda c: order[c.table])
        for ch in inserts:
            spec = TABLES[ch.table]
            text_id = str(ch.id)
            sent_before = _recent.get((user.id, ch.table, text_id))
            if sent_before and db.get(spec.model, sent_before):
                ids[text_id] = sent_before
                touched.append((ch.table, db.get(spec.model, sent_before)))
                continue
            values = usable(spec, ch.values)
            _tidy(ch.table, values)
            if ch.table == "tasks":
                number = (values.get("task_number") or "").strip()
                taken = number and db.query(models.Task.id).filter(models.Task.task_number == number).first()
                if not number or taken:
                    values["task_number"] = _free_number(db, number) or generate_task_number(db, values.get("assigned_agency"), values.get("department_id"))
                if values.get("steno_comment"):
                    values["steno_comment_updated_at"] = datetime.utcnow()
                values["allocated_date"] = values.get("allocated_date") or date.today()
            row = spec.model(**values)
            if text_id.isdigit():  # a deleted row that is being brought back keeps its number
                if db.get(spec.model, int(text_id)):
                    continue
                row.id = int(text_id)
            db.add(row)
            db.flush()
            ids[text_id] = row.id
            if ch.table == "agenda_points" and any(values.get(k) for k in FIGURES):
                log_point(db, row)
            touched.append((ch.table, row))

        for ch in data.changes:
            if ch.op != "update":
                continue
            spec = TABLES[ch.table]
            real = ids.get(str(ch.id), ch.id)
            row = db.get(spec.model, int(real)) if str(real).isdigit() else None
            if not row:
                kept.append({"table": ch.table, "id": ch.id, "why": "gone"})
                continue
            values = usable(spec, ch.values)
            _tidy(ch.table, values)
            before = [getattr(row, k) for k in FIGURES] if ch.table == "agenda_points" else None
            for key, value in values.items():
                now = getattr(row, key)
                if key in ch.was and not _same(now, ch.was[key]) and not _same(now, value):
                    was, new = ch.was[key] or "", value or ""
                    if key == "status" and {now, ch.was[key]} <= OPEN_WORDS:
                        pass
                    elif key in APPEND_COLUMNS and isinstance(new, str) and new.startswith(was):
                        value = f"{now}\n{new[len(was):].lstrip()}" if now else new
                    else:
                        kept.append({"table": ch.table, "id": row.id, "column": key, "why": "changed"})
                        continue
                if key == "steno_comment" and not _same(now, value):
                    row.steno_comment_updated_at = datetime.utcnow()
                setattr(row, key, value)
            for key, text in ch.add.items():
                if key not in APPEND_COLUMNS or key not in spec.model.__table__.c or not text.strip():
                    continue
                now = (getattr(row, key) or "").rstrip()
                if f"\n{text.strip()}\n" in f"\n{now}\n".replace("\r\n", "\n"):
                    continue  # already there: the answer to an earlier try was lost
                setattr(row, key, _coerce(spec.model.__table__.c[key], f"{now}\n{text}" if now else text))
                if key == "steno_comment":
                    row.steno_comment_updated_at = datetime.utcnow()
            if before is not None and before != [getattr(row, k) for k in FIGURES]:
                log_point(db, row)
            touched.append((ch.table, row))
        db.flush()

        # A planner event remembers the visit it came from by number.
        for table, row in touched:
            if table == "planner_events" and (row.source or "").startswith("field_visit_draft:"):
                old = row.source.split(":", 1)[1]
                if old in ids:
                    row.source = f"field_visit_draft:{ids[old]}"

        deletes = sorted((c for c in data.changes if c.op == "delete"), key=lambda c: -order[c.table])
        for ch in deletes:
            real = ids.get(str(ch.id), ch.id)
            row = db.get(TABLES[ch.table].model, int(real)) if str(real).isdigit() else None
            if row:
                if ch.table == "tasks":
                    db.query(models.TodoItem).filter(models.TodoItem.linked_task_id == row.id).update({"linked_task_id": None}, synchronize_session=False)
                    db.query(models.AgendaPoint).filter(models.AgendaPoint.direction_task_id == row.id).update({"direction_task_id": None}, synchronize_session=False)
                if ch.table == "department_meetings":
                    db.query(models.PlannerEvent).filter(models.PlannerEvent.department_meeting_id == row.id).update({"department_meeting_id": None}, synchronize_session=False)
                if ch.table == "planner_events":
                    db.query(models.FieldVisitDraft).filter(models.FieldVisitDraft.planner_event_id == row.id).update({"planner_event_id": None}, synchronize_session=False)
                db.delete(row)
                db.flush()
        db.commit()
        with _recent_lock:
            for ch in inserts:
                if not str(ch.id).isdigit() and str(ch.id) in ids:
                    _recent[(user.id, ch.table, str(ch.id))] = ids[str(ch.id)]
            while len(_recent) > 5000:
                _recent.popitem(last=False)
    except HTTPException:
        db.rollback()
        raise
    except IntegrityError as exc:
        db.rollback()
        logger.info("Change refused: %s", exc.orig)
        text = str(exc.orig).lower()
        what = "This task number" if "task_number" in text else "This designation" if "display_username" in text else "This department name" if "departments" in text else "This panchayat" if "gram_panchayats" in text else "This entry"
        _fail(f"{what} is already used" if "unique" in text else "Something this entry refers to no longer exists", 409)
    except SQLAlchemyError as exc:
        db.rollback()
        logger.exception("Change failed")
        _fail(f"The change could not be saved ({exc.__class__.__name__})", 500)

    rows: Dict[str, Dict[str, Any]] = {}
    for table, row in touched:
        if row in db:  # rows removed in the same request are left out
            db.refresh(row)
            rows.setdefault(table, {})[str(row.id)] = _row_dict(row, TABLES[table])
    return {"ids": ids, "rows": rows, "kept": kept}
