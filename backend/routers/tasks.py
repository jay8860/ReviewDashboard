from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session, joinedload, selectinload
from sqlalchemy import and_, func, or_, case
from pydantic import BaseModel, Field
from typing import Optional, List
from datetime import date, datetime, timedelta
import re

from database import get_db
import models
from agent_auth import require_user_or_agent
from attachment_utils import is_bot_photo, visible_attachment_condition

router = APIRouter()


class TaskCreate(BaseModel):
    task_number: Optional[str] = Field(None, max_length=50)
    description: Optional[str] = Field(None, max_length=5000)
    assigned_agency: Optional[str] = Field(None, max_length=255)
    allocated_date: Optional[date] = None
    time_given: Optional[str] = Field(None, max_length=100)
    deadline_date: Optional[date] = None
    completion_date: Optional[str] = Field(None, max_length=255)
    status: Optional[str] = "Pending"
    priority: Optional[str] = "Normal"
    is_pinned: Optional[bool] = False
    is_today: Optional[bool] = False
    steno_comment: Optional[str] = Field(None, max_length=10000)
    remarks: Optional[str] = Field(None, max_length=5000)
    closure_reason: Optional[str] = Field(None, max_length=1000)
    department_id: Optional[int] = None
    assigned_employee_id: Optional[int] = None
    secondary_assigned_employee_id: Optional[int] = None
    tertiary_assigned_employee_id: Optional[int] = None
    assigned_employee_ids: Optional[List[int]] = None


class TaskUpdate(BaseModel):
    task_number: Optional[str] = Field(None, max_length=50)
    description: Optional[str] = Field(None, max_length=5000)
    assigned_agency: Optional[str] = Field(None, max_length=255)
    allocated_date: Optional[date] = None
    time_given: Optional[str] = Field(None, max_length=100)
    deadline_date: Optional[date] = None
    completion_date: Optional[str] = Field(None, max_length=255)
    status: Optional[str] = None
    priority: Optional[str] = None
    is_pinned: Optional[bool] = None
    is_today: Optional[bool] = None
    steno_comment: Optional[str] = Field(None, max_length=10000)
    remarks: Optional[str] = Field(None, max_length=5000)
    closure_reason: Optional[str] = Field(None, max_length=1000)
    department_id: Optional[int] = None
    assigned_employee_id: Optional[int] = None
    secondary_assigned_employee_id: Optional[int] = None
    tertiary_assigned_employee_id: Optional[int] = None
    assigned_employee_ids: Optional[List[int]] = None


class BulkUpdateRequest(BaseModel):
    updates: List[dict]


def _normalize_task_status(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    text = str(value).strip().lower()
    if text in {"in progress", "in_progress", "progress"}:
        return "Pending"
    if text in {"completed", "done"}:
        return "Completed"
    if text in {"overdue"}:
        return "Overdue"
    if text in {"closed", "close", "not feasible", "dropped"}:
        return "Closed"
    if text in {"provisional complete", "provisional_complete", "provisional", "awaiting approval"}:
        return "Provisional Complete"
    if text in {"pending", ""}:
        return "Pending"
    return "Pending"


def _coerce_date_field(value, field_name: str) -> Optional[date]:
    if value in (None, "", "null", "None"):
        return None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value

    text = str(value).strip()
    if not text:
        return None

    # Try common formats first.
    for fmt in ("%Y-%m-%d", "%m/%d/%Y", "%m/%d/%y", "%d/%m/%Y", "%d/%m/%y"):
        try:
            return datetime.strptime(text, fmt).date()
        except ValueError:
            continue

    # Fallback for ISO-like datetime strings.
    try:
        return datetime.fromisoformat(text.replace("Z", "+00:00")).date()
    except ValueError:
        raise HTTPException(status_code=400, detail=f"Invalid {field_name} value: {value}")


def _coerce_int_field(value):
    if value in (None, "", "null", "None"):
        return None
    if isinstance(value, int):
        return value
    try:
        return int(str(value).strip())
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail=f"Invalid numeric value: {value}")


def _canonical_text(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    text = " ".join(str(value).strip().split())
    return text or None


def _agency_key(value: Optional[str]) -> Optional[str]:
    text = _canonical_text(value)
    if not text:
        return None
    key = re.sub(r"[^a-z0-9]+", "", text.casefold())
    return key or text.casefold()


MAX_ASSIGNEES = 3
_ASSIGNEE_KEYS = ("assigned_employee_id", "secondary_assigned_employee_id", "tertiary_assigned_employee_id")


def _normalize_assignee_payload(db: Session, data: dict, current: Optional[models.Task] = None) -> None:
    """Turn assigned_employee_ids (or the individual slot fields) into the three
    assignee columns: de-duplicated, compacted, capped at MAX_ASSIGNEES."""
    if not any(k in data for k in ("assigned_employee_ids",) + _ASSIGNEE_KEYS):
        return
    given = data.pop("assigned_employee_ids", None)
    if given is not None:
        raw = list(given)
    else:
        raw = [
            data[k] if k in data else (getattr(current, k) if current is not None else None)
            for k in _ASSIGNEE_KEYS
        ]
    ids: List[int] = []
    for value in raw:
        emp_id = _coerce_int_field(value)
        if emp_id and emp_id not in ids:
            ids.append(emp_id)
    ids = ids[:MAX_ASSIGNEES]
    if ids:
        found = {row[0] for row in db.query(models.Employee.id).filter(models.Employee.id.in_(ids)).all()}
        missing = [i for i in ids if i not in found]
        if missing:
            raise HTTPException(status_code=400, detail=f"Unknown employee id(s): {missing}")
    padded = (ids + [None] * MAX_ASSIGNEES)[:MAX_ASSIGNEES]
    for key, value in zip(_ASSIGNEE_KEYS, padded):
        data[key] = value


def _task_assignees(task: models.Task) -> List[models.Employee]:
    return [
        emp for emp in (task.assigned_employee, task.secondary_assigned_employee, task.tertiary_assigned_employee)
        if emp
    ]


def _employee_agency_label(emp: Optional[models.Employee]) -> Optional[str]:
    if not emp:
        return None
    return _canonical_text(emp.display_username) or _canonical_text(emp.name)


def _task_agency_keys(task: models.Task) -> set:
    keys = {_agency_key(_effective_agency_value(task))}
    for emp in (task.secondary_assigned_employee, task.tertiary_assigned_employee):
        label = _employee_agency_label(emp)
        if label:
            keys.add(_agency_key(label))
    return keys


def _effective_agency_expr():
    return func.coalesce(
        func.nullif(func.trim(models.Task.assigned_agency), ""),
        func.nullif(func.trim(models.Employee.display_username), ""),
        func.nullif(func.trim(models.Employee.name), ""),
        "Unassigned",
    )


def _effective_agency_value(task: models.Task) -> str:
    if task.assigned_agency and task.assigned_agency.strip():
        return _canonical_text(task.assigned_agency) or "Unassigned"
    if task.assigned_employee:
        if task.assigned_employee.display_username and task.assigned_employee.display_username.strip():
            return _canonical_text(task.assigned_employee.display_username) or "Unassigned"
        if task.assigned_employee.name and task.assigned_employee.name.strip():
            return _canonical_text(task.assigned_employee.name) or "Unassigned"
    return "Unassigned"


def _pick_group_label(task: models.Task, group_key: str) -> tuple[str, int]:
    emp = task.assigned_employee
    if emp and emp.display_username:
        label = _canonical_text(emp.display_username)
        if label and _agency_key(label) == group_key:
            return label, 0
    if task.assigned_agency:
        label = _canonical_text(task.assigned_agency)
        if label and _agency_key(label) == group_key:
            return label, 1
    if emp and emp.name:
        label = _canonical_text(emp.name)
        if label and _agency_key(label) == group_key:
            return label, 2
    return "Unassigned", 3


def _aggregate_agencies(tasks: List[models.Task], include_unassigned: bool = True) -> List[dict]:
    unassigned_key = _agency_key("Unassigned")
    grouped = {}

    for task in tasks:
        effective_value = _effective_agency_value(task)
        key = _agency_key(effective_value) or unassigned_key
        label, priority = _pick_group_label(task, key)

        row = grouped.get(key)
        if not row:
            grouped[key] = {"agency": label, "count": 1, "_priority": priority}
        else:
            row["count"] += 1
            if priority < row["_priority"]:
                row["agency"] = label
                row["_priority"] = priority

        for emp in (task.secondary_assigned_employee, task.tertiary_assigned_employee):
            extra_label = _employee_agency_label(emp)
            extra_key = _agency_key(extra_label) if extra_label else None
            if not extra_key or extra_key == key:
                continue
            extra_row = grouped.get(extra_key)
            if not extra_row:
                grouped[extra_key] = {"agency": extra_label, "count": 1, "_priority": 0}
            else:
                extra_row["count"] += 1

    rows = []
    for key, row in grouped.items():
        if not include_unassigned and key == unassigned_key:
            continue
        rows.append({"agency": row["agency"], "count": row["count"]})
    rows.sort(key=lambda item: item["agency"].casefold())
    return rows


def generate_task_number(db: Session, assigned_agency: Optional[str], department_id: Optional[int]) -> str:
    prefix = "TSK"
    if assigned_agency:
        letters = re.sub(r'[^A-Za-z]', '', assigned_agency)
        if len(letters) >= 3:
            prefix = letters[:3].upper()
        elif len(letters) > 0:
            prefix = letters.upper().ljust(3, 'X')
    elif department_id:
        dept = db.query(models.Department).filter(models.Department.id == department_id).first()
        if dept:
            short = dept.short_name or dept.name
            letters = re.sub(r'[^A-Za-z]', '', short)
            if len(letters) >= 3:
                prefix = letters[:3].upper()

    # Fetch only task_number column (not full rows) to find the next available sequence.
    rows = db.query(models.Task.task_number).filter(
        models.Task.task_number.like(f"{prefix}-%")
    ).all()
    used_nums = set()
    for (tn,) in rows:
        m = re.match(rf'^{re.escape(prefix)}-(\d+)$', tn or '')
        if m:
            used_nums.add(int(m.group(1)))
    seq = 1
    while seq in used_nums and seq <= 9999:
        seq += 1
    return f"{prefix}-{str(seq).zfill(3)}"


ONGOING_REASON = "Task is ongoing"


def ongoing_condition():
    """Open tasks the user has marked "Task is ongoing" — tracked separately from Pending/Overdue."""
    return and_(
        func.coalesce(models.Task.closure_reason, "") == ONGOING_REASON,  # null-safe so ~ works
        models.Task.completion_date == None,
        or_(models.Task.status == None, models.Task.status.in_(["Pending", "Overdue", "In Progress"])),
    )


def task_to_dict(t: models.Task) -> dict:
    atts = (t.attachments or []) if hasattr(t, 'attachments') and t.attachments is not None else []
    att_count = sum(1 for a in atts if not is_bot_photo(a))
    first_img = next((a for a in atts if is_bot_photo(a)), None)
    return {
        "id": t.id,
        "task_number": t.task_number,
        "description": t.description,
        "assigned_agency": t.assigned_agency,
        "allocated_date": str(t.allocated_date) if t.allocated_date else None,
        "time_given": t.time_given,
        "deadline_date": str(t.deadline_date) if t.deadline_date else None,
        "completion_date": t.completion_date,
        "status": t.status,
        "priority": t.priority,
        "is_pinned": t.is_pinned or False,
        "is_today": t.is_today or False,
        "steno_comment": t.steno_comment,
        "remarks": t.remarks,
        "closure_reason": t.closure_reason,
        "department_id": t.department_id,
        "source": t.source,
        "assigned_employee_id": t.assigned_employee_id,
        "assigned_employee_name": t.assigned_employee.name if t.assigned_employee else None,
        "assigned_employee_display_username": t.assigned_employee.display_username if t.assigned_employee else None,
        "secondary_assigned_employee_id": t.secondary_assigned_employee_id,
        "tertiary_assigned_employee_id": t.tertiary_assigned_employee_id,
        "secondary_assigned_employee_name": t.secondary_assigned_employee.name if t.secondary_assigned_employee else None,
        "secondary_assigned_employee_display_username": t.secondary_assigned_employee.display_username if t.secondary_assigned_employee else None,
        "assigned_employee_ids": [e.id for e in _task_assignees(t)],
        "assignees": [
            {"id": e.id, "name": e.name, "display_username": e.display_username}
            for e in _task_assignees(t)
        ],
        "created_at": str(t.created_at),
        "attachment_count": att_count,
        "first_image_id": first_img.id if first_img else None,
        "first_image_mime_type": (first_img.mime_type or first_img.file_type) if first_img else None,
        "steno_comment_updated_at": t.steno_comment_updated_at.isoformat() if t.steno_comment_updated_at else None,
    }


def _sync_task_statuses(db: Session) -> None:
    today = date.today()
    changed = False

    in_progress_count = db.query(models.Task).filter(
        models.Task.status == "In Progress"
    ).update({"status": "Pending"}, synchronize_session=False)
    if in_progress_count:
        changed = True

    pending_to_overdue = db.query(models.Task).filter(
        models.Task.deadline_date < today,
        models.Task.status == "Pending",
        models.Task.completion_date == None,
        models.Task.status != "Closed"
    ).update({"status": "Overdue"}, synchronize_session=False)
    if pending_to_overdue:
        changed = True

    overdue_to_pending = db.query(models.Task).filter(
        models.Task.status == "Overdue",
        models.Task.completion_date == None,
        or_(models.Task.deadline_date == None, models.Task.deadline_date >= today)
    ).update({"status": "Pending"}, synchronize_session=False)
    if overdue_to_pending:
        changed = True

    if changed:
        db.commit()


@router.get("/")
def get_tasks(
    department_id: Optional[int] = None,
    agency: Optional[str] = None,
    status: Optional[str] = None,
    priority: Optional[str] = None,
    is_today: Optional[bool] = None,
    is_pinned: Optional[bool] = None,
    has_attachments: Optional[bool] = None,
    ongoing: Optional[bool] = None,
    search: Optional[str] = None,
    sort_by: Optional[str] = "deadline_date",
    sort_dir: Optional[str] = "asc",
    db: Session = Depends(get_db)
):
    _sync_task_statuses(db)

    agency_expr = _effective_agency_expr()
    q = (
        db.query(models.Task)
        .outerjoin(models.Employee, models.Task.assigned_employee_id == models.Employee.id)
        .options(joinedload(models.Task.assigned_employee), joinedload(models.Task.secondary_assigned_employee), joinedload(models.Task.tertiary_assigned_employee), selectinload(models.Task.attachments))
    )
    if department_id:
        q = q.filter(models.Task.department_id == department_id)
    selected_agency_key = _agency_key(agency) if agency else None
    if status:
        raw_statuses = [s.strip() for s in status.split(',') if s.strip()]
        statuses = [_normalize_task_status(s) for s in raw_statuses]
        statuses = [s for s in statuses if s]
        if statuses:
            q = q.filter(models.Task.status.in_(statuses))
    if priority:
        q = q.filter(models.Task.priority == priority)
    if is_today is not None:
        q = q.filter(models.Task.is_today == is_today)
    if is_pinned is not None:
        q = q.filter(models.Task.is_pinned == is_pinned)
    if ongoing is True:
        q = q.filter(ongoing_condition())
    elif ongoing is False:
        q = q.filter(~ongoing_condition())
    if has_attachments is True:
        q = q.filter(models.Task.attachments.any(visible_attachment_condition()))
    elif has_attachments is False:
        q = q.filter(~models.Task.attachments.any(visible_attachment_condition()))
    if search:
        search_term = _canonical_text(search) or search
        q = q.filter(or_(
            models.Task.task_number.ilike(f"%{search_term}%"),
            models.Task.description.ilike(f"%{search_term}%"),
            models.Task.assigned_agency.ilike(f"%{search_term}%"),
            models.Task.steno_comment.ilike(f"%{search_term}%"),
            models.Employee.name.ilike(f"%{search_term}%"),
            models.Employee.display_username.ilike(f"%{search_term}%"),
            agency_expr.ilike(f"%{search_term}%"),
            models.Task.secondary_assigned_employee.has(or_(
                models.Employee.name.ilike(f"%{search_term}%"),
                models.Employee.display_username.ilike(f"%{search_term}%"),
            )),
            models.Task.tertiary_assigned_employee.has(or_(
                models.Employee.name.ilike(f"%{search_term}%"),
                models.Employee.display_username.ilike(f"%{search_term}%"),
            )),
        ))

    direction = (sort_dir or "asc").strip().lower()
    is_desc = direction == "desc"

    if sort_by == "priority":
        priority_order = case(
            (models.Task.priority == "Critical", 0),
            (models.Task.priority == "High", 1),
            (models.Task.priority == "Normal", 2),
            (models.Task.priority == "Low", 3),
            else_=4
        )
        q = q.order_by(priority_order.desc() if is_desc else priority_order.asc())
    elif sort_by == "task_number":
        q = q.order_by(models.Task.task_number.desc().nullslast() if is_desc else models.Task.task_number.asc().nullslast())
    elif sort_by == "description":
        q = q.order_by(models.Task.description.desc().nullslast() if is_desc else models.Task.description.asc().nullslast())
    elif sort_by == "assigned_agency":
        q = q.order_by(agency_expr.desc() if is_desc else agency_expr.asc())
    elif sort_by == "allocated_date":
        q = q.order_by(models.Task.allocated_date.desc().nullslast() if is_desc else models.Task.allocated_date.asc().nullslast())
    elif sort_by == "created_at":
        q = q.order_by(models.Task.created_at.desc() if is_desc else models.Task.created_at.asc())
    else:  # deadline_date
        q = q.order_by(models.Task.deadline_date.desc().nullslast() if is_desc else models.Task.deadline_date.asc().nullslast())

    tasks = q.all()
    if selected_agency_key:
        tasks = [
            task for task in tasks
            if selected_agency_key in _task_agency_keys(task)
        ]

    return [task_to_dict(t) for t in tasks]


@router.get("/stats")
def get_stats(db: Session = Depends(get_db), _auth=Depends(require_user_or_agent)):
    _sync_task_statuses(db)
    total = db.query(func.count(models.Task.id)).scalar()
    completed = db.query(func.count(models.Task.id)).filter(
        or_(models.Task.status == "Completed", models.Task.completion_date != None)
    ).scalar()
    pending = db.query(func.count(models.Task.id)).filter(
        models.Task.completion_date == None,
        or_(models.Task.status == None, models.Task.status != "Completed"),
        ~ongoing_condition(),
    ).scalar()
    overdue = db.query(func.count(models.Task.id)).filter(
        models.Task.status == "Overdue", models.Task.completion_date == None,
        ~ongoing_condition(),
    ).scalar()
    ongoing_count = db.query(func.count(models.Task.id)).filter(ongoing_condition()).scalar()
    important = db.query(func.count(models.Task.id)).filter(
        models.Task.priority.in_(["High", "Critical"]), models.Task.completion_date == None
    ).scalar()
    agency_tasks = db.query(models.Task).options(joinedload(models.Task.assigned_employee), joinedload(models.Task.secondary_assigned_employee), joinedload(models.Task.tertiary_assigned_employee)).all()
    by_agency = _aggregate_agencies(agency_tasks, include_unassigned=True)
    return {
        "total": total, "completed": completed, "pending": pending,
        "overdue": overdue, "important": important, "ongoing": ongoing_count,
        "by_agency": by_agency,
    }


@router.get("/agencies")
def get_agencies(db: Session = Depends(get_db)):
    tasks = db.query(models.Task).options(joinedload(models.Task.assigned_employee), joinedload(models.Task.secondary_assigned_employee), joinedload(models.Task.tertiary_assigned_employee)).all()
    rows = _aggregate_agencies(tasks, include_unassigned=False)
    return [item["agency"] for item in rows]


@router.post("/")
def create_task(data: TaskCreate, db: Session = Depends(get_db)):
    task_data = data.dict()
    _normalize_assignee_payload(db, task_data)
    task_data["status"] = _normalize_task_status(task_data.get("status"))
    if not task_data.get("task_number"):
        task_data["task_number"] = generate_task_number(db, task_data.get("assigned_agency"), task_data.get("department_id"))
    if not task_data.get("allocated_date"):
        task_data["allocated_date"] = date.today()
    deadline = task_data.get("deadline_date")
    if deadline is None or deadline < task_data["allocated_date"]:
        given = (task_data.get("time_given") or "").strip()
        days = int(given) if given.isdigit() and int(given) > 0 else 7
        task_data["deadline_date"] = task_data["allocated_date"] + timedelta(days=days)
    if task_data.get("completion_date"):
        task_data["status"] = "Completed"
    task = models.Task(**task_data)
    db.add(task)
    db.commit()
    db.refresh(task)
    return task_to_dict(task)


@router.put("/bulk/update")
def bulk_update(data: BulkUpdateRequest, db: Session = Depends(get_db)):
    updated = []
    try:
        for item in data.updates:
            task_id = item.get("id")
            task = db.query(models.Task).filter(models.Task.id == task_id).first()
            if not task:
                continue

            item = dict(item)
            _normalize_assignee_payload(db, item, task)
            for k, v in item.items():
                if k == "id" or not hasattr(task, k):
                    continue

                if k == "status":
                    v = _normalize_task_status(v)
                elif k in {"allocated_date", "deadline_date"}:
                    v = _coerce_date_field(v, k)
                elif k == "completion_date":
                    # completion_date is stored as string in this schema.
                    parsed = _coerce_date_field(v, k)
                    v = parsed.isoformat() if parsed else None
                elif k in {"department_id", "assigned_employee_id"}:
                    v = _coerce_int_field(v)

                setattr(task, k, v)

            # Keep completion and status consistent.
            if item.get("completion_date") not in (None, "", "null", "None"):
                if task.status not in {"Completed", "Closed"}:
                    task.status = "Completed"
            elif item.get("status") in {"Pending", "Overdue"}:
                task.completion_date = None
                task.closure_reason = None
            elif item.get("status") == "Closed" and not task.completion_date:
                task.completion_date = str(date.today())

            updated.append(task_id)

        db.commit()
    except HTTPException:
        db.rollback()
        raise
    except Exception as exc:
        db.rollback()
        raise HTTPException(status_code=500, detail=f"Bulk update failed: {exc}")

    return {"updated": updated}


def apply_task_update(db: Session, task: models.Task, payload: dict) -> None:
    """Apply a partial update to a task (no commit). Shared by the UI endpoint and the agent API."""
    _normalize_assignee_payload(db, payload, task)
    if payload.get("closure_reason") == ONGOING_REASON and payload.get("status") in ("Closed", "Completed"):
        # "Task is ongoing" never closes or completes a task: keep status/completion as they are.
        payload.pop("status", None)
        payload.pop("completion_date", None)
    if "status" in payload:
        payload["status"] = _normalize_task_status(payload.get("status"))

    if "completion_date" in payload:
        if payload["completion_date"] in ("", None):
            payload["completion_date"] = None

    old_steno = task.steno_comment
    for k, v in payload.items():
        setattr(task, k, v)

    if "steno_comment" in payload and payload["steno_comment"] != old_steno:
        task.steno_comment_updated_at = datetime.utcnow()

    # Keep completion_date and status consistent in both directions.
    if payload.get("status") in {"Completed", "Closed"}:
        if not task.completion_date:
            task.completion_date = str(date.today())
    elif "status" in payload and payload.get("status") in {"Pending", "Overdue"}:
        task.completion_date = None
        task.closure_reason = None
    elif "completion_date" in payload and payload.get("completion_date") is None and task.status == "Completed":
        task.status = "Pending"


@router.put("/{task_id}")
def update_task(task_id: int, data: TaskUpdate, db: Session = Depends(get_db)):
    task = db.query(models.Task).filter(models.Task.id == task_id).first()
    if not task:
        raise HTTPException(status_code=404, detail="Task not found")
    apply_task_update(db, task, data.dict(exclude_unset=True))
    db.commit()
    db.refresh(task)
    return task_to_dict(task)


@router.delete("/{task_id}")
def delete_task(task_id: int, db: Session = Depends(get_db)):
    task = db.query(models.Task).filter(models.Task.id == task_id).first()
    if not task:
        raise HTTPException(status_code=404, detail="Task not found")
    db.query(models.AgendaPoint).filter(models.AgendaPoint.direction_task_id == task_id).update({"direction_task_id": None}, synchronize_session=False)
    db.delete(task)
    db.commit()
    return {"message": "Deleted"}
