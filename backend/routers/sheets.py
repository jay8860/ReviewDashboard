"""The review sheet of a department: links that departments fill without a sign-in, history, and figures from files.

/api/sheets/...      for signed-in users with the Departments page
/api/fill/{key}      for whoever holds the link. The key opens one department (or one block or part of it), shows only
                     its own lines, and stops working when the link closes.
"""
import hashlib
import hmac
import json
import os
import re
import secrets
import threading
import time
from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone
from typing import Any, Deque, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

import models
from database import get_db
from routers.auth import get_current_user
from services.figures import FiguresError, find_figures

router = APIRouter()
fill_router = APIRouter()

BLOCKS = ["Dhamtari", "Kurud", "Magarlod", "Nagri"]
STEPS = {"not_started", "in_progress", "done", "stuck"}
CHALLENGES = "Challenges"  # every sheet has this column, filled through its link
FIGURES = ("target", "achieved", "step", "remark", "extra")
_saving = threading.Lock()


def _now() -> datetime:
    return datetime.utcnow().replace(microsecond=0)


def _utc(value: Optional[datetime]) -> Optional[datetime]:
    return value.astimezone(timezone.utc).replace(tzinfo=None) if value and value.tzinfo else value


def _stamp(value: Optional[datetime]) -> Optional[str]:
    return _utc(value).isoformat() + "Z" if value else None


def figures_of(text: Optional[str]) -> Dict[str, float]:
    try:
        value = json.loads(text) if text else {}
    except ValueError:
        return {}
    return {k: v for k, v in value.items() if k in {"all", *BLOCKS} and isinstance(v, (int, float))} if isinstance(value, dict) else {}


def _pack(values: Dict[str, float]) -> Optional[str]:
    """The same order every time, as the page writes it, so equal figures are equal text."""
    out = {k: values[k] for k in ["all", *BLOCKS] if values.get(k) is not None}
    return json.dumps(out, separators=(",", ":")) if out else None


def extra_of(text: Optional[str]) -> Dict[str, str]:
    try:
        value = json.loads(text) if text else {}
    except ValueError:
        return {}
    return {str(k): str(v) for k, v in value.items()} if isinstance(value, dict) else {}


def _added_columns(dept: Optional[models.Department]) -> List[str]:
    """The columns added to this department's sheet that were marked for the department to fill."""
    try:
        value = json.loads(dept.sheet_columns) if dept and dept.sheet_columns else []
    except ValueError:
        value = []
    added = [str(c["n"]) for c in value if isinstance(c, dict) and c.get("n") and c.get("l")] if isinstance(value, list) else []
    return [CHALLENGES] + [n for n in added if n.strip().lower() != CHALLENGES.lower()]


def log_point(db: Session, point: models.AgendaPoint, by: Optional[str] = None, via: Optional[str] = None) -> None:
    db.add(models.AgendaUpdate(
        agenda_point_id=point.id, target=point.target, achieved=point.achieved, step=point.step, remark=point.remark, extra=point.extra,
        by=by or point.reported_by, via=via or point.reported_via, created_at=_now(),
    ))


# ---- the address of a link: its number and a signature, so no secret is kept in the database ----

def _sign(link: models.SheetLink) -> str:
    secret = os.getenv("SECRET_KEY", "governance-dashboard-secret-key-change-in-production")
    return hmac.new(f"fill:{secret}".encode(), f"{link.id}:{link.department_id}:{link.nonce}".encode(), hashlib.sha256).hexdigest()[:32]


def _chosen(link: models.SheetLink) -> Optional[set]:
    try:
        value = json.loads(link.points) if link.points else None
    except ValueError:
        return None
    return {int(i) for i in value if isinstance(i, int)} if isinstance(value, list) and value else None


def _scope(link: models.SheetLink, points: List[models.AgendaPoint]) -> List[models.AgendaPoint]:
    chosen = _chosen(link)
    rows = [p for p in points if (p.status or "Open") == "Open" and (not link.part or (p.part or "") == link.part) and (chosen is None or p.id in chosen)]
    if link.block:
        rows = [p for p in rows if p.by_block and (p.kind or "") == "number" and not _not_here(p, link.block)]
    return rows


def _not_here(point: models.AgendaPoint, block: str) -> bool:
    """A block with a target of nought has nothing to report."""
    return figures_of(point.target).get(block) == 0


def _points(db: Session, department_id: int) -> List[models.AgendaPoint]:
    return db.query(models.AgendaPoint).filter(models.AgendaPoint.department_id == department_id).order_by(
        models.AgendaPoint.order_index.asc(), models.AgendaPoint.id.asc()).all()


def _link_dict(db: Session, link: models.SheetLink, points: List[models.AgendaPoint]) -> Dict[str, Any]:
    scope = {p.id for p in _scope(link, points)}
    done = {i for (i,) in db.query(models.AgendaUpdate.agenda_point_id).filter(models.AgendaUpdate.via == f"link {link.id}").distinct()}
    return {
        "id": link.id, "label": link.label, "block": link.block or "", "part": link.part or "", "key": f"{link.id}-{_sign(link)}",
        "closes_at": _stamp(link.closes_at), "open": bool(link.is_open) and _utc(link.closes_at) > _now(),
        "created_at": _stamp(link.created_at), "opened_at": _stamp(link.opened_at), "saved_at": _stamp(link.saved_at),
        "lines": len(scope), "filled": len(scope & done), "chosen": _chosen(link) is not None,
    }


class NewLink(BaseModel):
    label: str = Field(min_length=1, max_length=80)
    block: str = ""
    part: str = Field(default="", max_length=120)
    closes_at: datetime
    points: Optional[List[int]] = Field(default=None, max_length=1000)


class LinkChange(BaseModel):
    closes_at: Optional[datetime] = None
    is_open: Optional[bool] = None


def _good_end(value: datetime) -> datetime:
    end = _utc(value).replace(microsecond=0)
    if end <= _now():
        raise HTTPException(status_code=422, detail="Choose a time that is still to come")
    if end > _now() + timedelta(days=120):
        raise HTTPException(status_code=422, detail="A link can stay open for at most 120 days")
    return end


@router.get("/points/{point_id}/history")
def point_history(point_id: int, db: Session = Depends(get_db)):
    rows = db.query(models.AgendaUpdate).filter(models.AgendaUpdate.agenda_point_id == point_id).order_by(models.AgendaUpdate.id.desc()).limit(40).all()
    return [{"at": _stamp(r.created_at), "target": r.target, "achieved": r.achieved, "step": r.step or "", "remark": r.remark or "", "extra": extra_of(r.extra),
             "by": r.by or "", "via": re.sub(r"^link \d+$", "link", r.via or "")} for r in rows]


@router.put("/links/{link_id}")
def change_link(link_id: int, data: LinkChange, db: Session = Depends(get_db)):
    link = db.get(models.SheetLink, link_id)
    if not link:
        raise HTTPException(status_code=404, detail="This link no longer exists")
    if data.closes_at is not None:
        link.closes_at, link.is_open = _good_end(data.closes_at), True
    if data.is_open is not None:
        link.is_open = data.is_open
    db.commit()
    return _link_dict(db, link, _points(db, link.department_id))


@router.get("/{department_id}/links")
def list_links(department_id: int, db: Session = Depends(get_db)):
    points = _points(db, department_id)
    links = db.query(models.SheetLink).filter(models.SheetLink.department_id == department_id).order_by(models.SheetLink.id.desc()).limit(40).all()
    return [_link_dict(db, link, points) for link in links]


@router.post("/{department_id}/links")
def create_links(department_id: int, data: List[NewLink], db: Session = Depends(get_db), user: models.User = Depends(get_current_user)):
    if not db.get(models.Department, department_id):
        raise HTTPException(status_code=404, detail="Department not found")
    if not data or len(data) > 20:
        raise HTTPException(status_code=422, detail="Choose who will fill the sheet")
    links = []
    for item in data:
        if item.block and item.block not in BLOCKS:
            raise HTTPException(status_code=422, detail="Unknown block")
        link = models.SheetLink(department_id=department_id, label=item.label.strip(), block=item.block or None, part=item.part.strip() or None,
                                points=json.dumps(sorted(set(item.points))) if item.points else None,
                                nonce=secrets.token_hex(8), closes_at=_good_end(item.closes_at), is_open=True, created_by=user.username, created_at=_now())
        db.add(link)
        links.append(link)
    db.commit()
    points = _points(db, department_id)
    return [_link_dict(db, link, points) for link in links]


class FromFile(BaseModel):
    document_id: int
    part: str = ""


@router.post("/{department_id}/figures")
def figures_from_file(department_id: int, data: FromFile, db: Session = Depends(get_db)):
    doc = db.query(models.DocumentAttachment).filter(models.DocumentAttachment.id == data.document_id, models.DocumentAttachment.department_id == department_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="This document is no longer here")
    if not os.path.exists(doc.file_path or ""):
        raise HTTPException(status_code=404, detail="This file is missing on the server. Please add it again.")
    lines = [{"id": p.id, "line": p.title, "by_block": bool(p.by_block), **({"unit": p.unit} if p.unit else {}), **({"part": p.part} if p.part else {}),
              **({"target": figures_of(p.target)} if p.target else {})}
             for p in _points(db, department_id) if (p.status or "Open") == "Open" and p.kind == "number" and (not data.part or p.part == data.part)]
    if not lines:
        raise HTTPException(status_code=422, detail="This sheet has no line with a number yet")
    name = doc.department.name if doc.department else ""
    path, extension, filename = doc.file_path, (doc.file_extension or "").lower(), doc.original_filename
    db.rollback()  # the reader takes a while; hold nothing open meanwhile
    try:
        return {"name": filename, **find_figures(name, filename, path, extension, lines, BLOCKS)}
    except FiguresError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


# ---- what the holder of a link can do ----

_hits: Dict[str, Deque[float]] = defaultdict(deque)
_hits_lock = threading.Lock()


def _slow_down(name: str, limit: int, seconds: int = 60) -> None:
    now = time.monotonic()
    with _hits_lock:
        if len(_hits) > 5000:
            _hits.clear()
        seen = _hits[name]
        while seen and seen[0] < now - seconds:
            seen.popleft()
        if len(seen) >= limit:
            raise HTTPException(status_code=429, detail="Too many tries. Wait a minute.")
        seen.append(now)


def _open_link(db: Session, key: str, request: Request) -> models.SheetLink:
    m = re.fullmatch(r"(\d{1,9})-([0-9a-f]{32})", key)
    link = db.get(models.SheetLink, int(m.group(1))) if m else None
    if not link or not hmac.compare_digest(_sign(link), m.group(2)):
        caller = (request.headers.get("x-forwarded-for") or (request.client.host if request.client else "")).split(",")[0].strip()
        _slow_down(f"wrong:{caller}", 20)
        raise HTTPException(status_code=404, detail="This link is not right. Ask for it again.")
    _slow_down(f"link:{link.id}", 90)
    if not link.is_open or _utc(link.closes_at) <= _now():
        raise HTTPException(status_code=410, detail="This link is closed. Ask the CEO's office if you still need to send figures.")
    return link


def _own_words(remark: Optional[str], block: Optional[str]) -> str:
    """Each block keeps its own line in the shared remark: "Kurud: material awaited"."""
    if not block:
        return remark or ""
    return next((line.split(":", 1)[1].strip() for line in (remark or "").splitlines() if line.startswith(f"{block}:")), "")


def _with_words(remark: Optional[str], block: Optional[str], words: str) -> Optional[str]:
    words = re.sub(r"\s+", " ", words).strip()[:600]
    if not block:
        return words or None
    rest = [line for line in (remark or "").splitlines() if line.strip() and not line.startswith(f"{block}:")]
    return "\n".join(rest + ([f"{block}: {words}"] if words else [])) or None


def _keys(point: models.AgendaPoint, link: models.SheetLink) -> List[str]:
    if (point.kind or "") != "number":
        return []
    if not point.by_block:
        return ["all"]
    return [link.block] if link.block else [b for b in BLOCKS if not _not_here(point, b)]


def _free_targets(db: Session, link: models.SheetLink, points: List[models.AgendaPoint]) -> Dict[int, List[str]]:
    """Which targets the holder may write: those nobody has given yet, and those this very link gave last."""
    last: Dict[int, Dict[str, str]] = defaultdict(dict)
    seen: Dict[int, Dict[str, float]] = defaultdict(dict)
    ids = [p.id for p in points if p.kind == "number"]
    for row in db.query(models.AgendaUpdate).filter(models.AgendaUpdate.agenda_point_id.in_(ids)).order_by(models.AgendaUpdate.id.asc()):
        target = figures_of(row.target)
        for k, v in target.items():
            if seen[row.agenda_point_id].get(k) != v:
                last[row.agenda_point_id][k] = row.via or ""
        seen[row.agenda_point_id] = target
    out = {}
    for p in points:
        target = figures_of(p.target)
        out[p.id] = [k for k in _keys(p, link) if (k == "all" or "all" not in target) and (k not in target or last[p.id].get(k) == f"link {link.id}")]
    return out


def _sheet_for(db: Session, link: models.SheetLink) -> Dict[str, Any]:
    pick = lambda values, keys: {k: values[k] for k in keys if k in values}
    points = _scope(link, _points(db, link.department_id))
    free = _free_targets(db, link, points)
    done = {i for (i,) in db.query(models.AgendaUpdate.agenda_point_id).filter(models.AgendaUpdate.via == f"link {link.id}").distinct()}
    dept = db.get(models.Department, link.department_id)
    columns = [] if link.block else _added_columns(dept)
    lines = []
    for p in points:
        keys, target = _keys(p, link), figures_of(p.target)
        lines.append({
            "id": p.id, "section": p.section or "", "part": p.part or "", "title": p.title, "officers": p.officers or "", "kind": "number" if p.kind == "number" else "step",
            "unit": p.unit or "", "by_block": bool(p.by_block), "keys": keys, "target": target if not link.block else pick(target, [link.block]), "note": p.target_note or "",
            "set_target": free[p.id],
            "achieved": pick(figures_of(p.achieved), keys), "step": p.step or "", "remark": _own_words(p.remark, link.block),
            "direction": p.direction or "", "direction_due": p.direction_due.isoformat() if p.direction_due else "",
            "done": p.id in done,
            **({"extra": pick(extra_of(p.extra), columns)} if columns else {}),
        })
    return {"department": dept.name if dept else "", "label": link.label, "block": link.block or "", "part": link.part or "", "closes_at": _stamp(link.closes_at), "columns": columns, "lines": lines}


def _private(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Robots-Tag"] = "noindex, nofollow"


@fill_router.get("/{key}")
def open_sheet(key: str, request: Request, response: Response, db: Session = Depends(get_db)):
    link = _open_link(db, key, request)
    _private(response)
    link.opened_at = _now()
    db.commit()
    return _sheet_for(db, link)


class FilledLine(BaseModel):
    id: int
    achieved: Optional[Dict[str, Optional[float]]] = None
    target: Optional[Dict[str, Optional[float]]] = None
    step: Optional[str] = None
    remark: Optional[str] = Field(default=None, max_length=1000)
    extra: Optional[Dict[str, str]] = None


class Filled(BaseModel):
    lines: List[FilledLine] = Field(max_length=400)


def _clean(values: Dict[str, Optional[float]], allowed: List[str]) -> Dict[str, Optional[float]]:
    out: Dict[str, Optional[float]] = {}
    for k, v in values.items():
        if k not in allowed:
            continue
        if v is not None and not 0 <= v <= 1e12:  # also refuses NaN
            raise HTTPException(status_code=422, detail="One of the figures cannot be right")
        out[k] = None if v is None else int(v) if v == int(v) else round(v, 2)
    return out


@fill_router.post("/{key}")
def save_sheet(key: str, data: Filled, request: Request, response: Response, db: Session = Depends(get_db)):
    _private(response)
    with _saving:
        link = _open_link(db, key, request)
        mine = {p.id: p for p in _scope(link, _points(db, link.department_id))}
        free = _free_targets(db, link, list(mine.values()))
        columns = [] if link.block else _added_columns(db.get(models.Department, link.department_id))
        saved = []
        for line in data.lines:
            point = mine.get(line.id)
            if not point:
                continue
            keys = _keys(point, link)
            if line.target and keys:
                point.target = _pack({**figures_of(point.target), **_clean(line.target, free[point.id])})
            if line.achieved is not None and keys:
                now = figures_of(point.achieved)
                if point.by_block:
                    now.pop("all", None)
                point.achieved = _pack({**now, **_clean(line.achieved, keys)})
            if line.step is not None and not keys:
                if line.step and line.step not in STEPS:
                    raise HTTPException(status_code=422, detail="Unknown status")
                point.step = line.step or None
            if line.extra and columns:
                texts = {**extra_of(point.extra), **{k: re.sub(r"\s+", " ", v).strip()[:300] for k, v in line.extra.items() if k in columns}}
                point.extra = json.dumps({k: v for k, v in texts.items() if v}, ensure_ascii=False, separators=(",", ":")) if any(texts.values()) else None
            if line.remark is not None:
                point.remark = _with_words(point.remark, link.block, line.remark)
            point.reported_at, point.reported_by, point.reported_via = _now(), link.label, "link"
            db.flush()
            log_point(db, point, by=link.label, via=f"link {link.id}")
            saved.append(point.id)
        if saved:
            link.saved_at = _now()
        db.commit()
        db.refresh(link)
        return {"saved": saved, **_sheet_for(db, link)}
