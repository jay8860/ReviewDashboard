import os
import uuid
import logging
import mimetypes
from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Form
from typing import Optional
from fastapi.responses import FileResponse, RedirectResponse
from datetime import datetime, date
from sqlalchemy import MetaData, Table
from sqlalchemy.orm import Session

from database import get_db
import models
from attachment_utils import is_bot_photo

router = APIRouter()
logger = logging.getLogger(__name__)

# Use the Railway persistent volume so files survive redeploys
_IS_RAILWAY = any(os.environ.get(k) for k in ("RAILWAY_ENVIRONMENT", "RAILWAY_PROJECT_ID", "RAILWAY_SERVICE_ID"))
_DATA_DIR = "/app/backend/data" if _IS_RAILWAY else os.path.join(os.path.dirname(os.path.dirname(__file__)), "data")
UPLOAD_DIR = os.path.join(_DATA_DIR, "uploads", "task_attachments")
os.makedirs(UPLOAD_DIR, exist_ok=True)

MAX_FILE_SIZE = 25 * 1024 * 1024  # 25 MB


def _fallback_value(column, values: dict):
    """Value for a legacy NOT NULL column that this version does not know about."""
    name = column.name.lower()
    if name in ("file_url", "url", "image_url", "path"):
        return values.get("file_url") or ""
    try:
        py = column.type.python_type
    except NotImplementedError:
        return ""
    if py is bool:
        return False
    if py in (int, float):
        return 0
    if py is datetime:
        return datetime.utcnow()
    if py is date:
        return date.today()
    return ""


def insert_attachment(db: Session, values: dict) -> models.TaskAttachment:
    """Insert into task_attachments using the REAL table definition, so databases
    created by older dashboard versions (extra NOT NULL columns) still accept rows."""
    table = Table("task_attachments", MetaData(), autoload_with=db.get_bind())
    row = {key: val for key, val in values.items() if key in table.c}
    for column in table.c:
        if column.name in row or column.primary_key:
            continue
        if column.nullable or column.default is not None or column.server_default is not None:
            continue
        row[column.name] = _fallback_value(column, values)
    result = db.execute(table.insert().values(**row))
    db.commit()
    att_id = result.inserted_primary_key[0]
    if "file_url" in table.c and "__ID__" in str(row.get("file_url", "")):
        db.execute(
            table.update().where(table.c.id == att_id).values(
                file_url=str(row["file_url"]).replace("__ID__", str(att_id))
            )
        )
        db.commit()
    return db.query(models.TaskAttachment).filter(models.TaskAttachment.id == att_id).first()


def _attachment_values(task_id, original_filename, stored_name, dest, mime, ext, size, source, caption=None):
    return {
        "task_id": task_id,
        "original_filename": original_filename,
        "stored_filename": stored_name,
        "file_path": dest,
        "mime_type": mime,
        "file_extension": ext,
        "file_size": size,
        "source": source,
        "caption": caption,
        "file_url": f"/api/tasks/{task_id}/attachments/__ID__/download",
        "file_type": mime,
        "uploaded_at": datetime.utcnow(),
    }


@router.get("/{task_id}/attachments")
def list_attachments(task_id: int, db: Session = Depends(get_db)):
    task = db.query(models.Task).filter(models.Task.id == task_id).first()
    if not task:
        raise HTTPException(status_code=404, detail="Task not found")
    return [_att_to_dict(a) for a in task.attachments if not is_bot_photo(a)]


@router.post("/{task_id}/attachments")
async def upload_attachment(
    task_id: int,
    file: UploadFile = File(...),
    source: str = Form("telegram"),
    db: Session = Depends(get_db),
):
    task = db.query(models.Task).filter(models.Task.id == task_id).first()
    if not task:
        raise HTTPException(status_code=404, detail="Task not found")

    content = await file.read()
    logger.info("Attachment upload task=%s name=%r size=%s source=%s", task_id, file.filename, len(content), source)
    if len(content) > MAX_FILE_SIZE:
        raise HTTPException(status_code=413, detail="File too large (max 25 MB)")

    ext = os.path.splitext(file.filename or "")[1].lower() or ""
    stored_name = f"{uuid.uuid4().hex}{ext}"
    dest = os.path.join(UPLOAD_DIR, stored_name)
    try:
        with open(dest, "wb") as f:
            f.write(content)
        mime = file.content_type or mimetypes.guess_type(file.filename or "")[0] or "application/octet-stream"
        att = insert_attachment(db, _attachment_values(
            task_id, file.filename or stored_name, stored_name, dest, mime,
            ext.lstrip(".") if ext else None, len(content), "portal" if source == "portal" else "telegram",
        ))
    except Exception as exc:
        db.rollback()
        logger.exception("Attachment upload failed for task %s", task_id)
        raise HTTPException(status_code=500, detail=f"Attachment save failed: {type(exc).__name__}: {exc}")
    return _att_to_dict(att)


@router.post("/{task_id}/image")
async def upload_task_image(task_id: int, image: UploadFile = File(...), db: Session = Depends(get_db)):
    """Photo upload used by the Telegram task bot (multipart field "image")."""
    task = db.query(models.Task).filter(models.Task.id == task_id).first()
    if not task:
        raise HTTPException(status_code=404, detail="Task not found")

    content = await image.read()
    if not content:
        raise HTTPException(status_code=400, detail="Empty image")
    if len(content) > MAX_FILE_SIZE:
        raise HTTPException(status_code=413, detail="File too large (max 25 MB)")

    filename = image.filename or "photo.png"
    ext = os.path.splitext(filename)[1].lower() or ".png"
    mime = image.content_type if (image.content_type or "").startswith("image/") else (
        mimetypes.guess_type(filename)[0] or "image/png"
    )
    stored_name = f"{uuid.uuid4().hex}{ext}"
    dest = os.path.join(UPLOAD_DIR, stored_name)
    try:
        with open(dest, "wb") as f:
            f.write(content)
        att = insert_attachment(db, _attachment_values(
            task_id, filename, stored_name, dest, mime, ext.lstrip("."), len(content), "telegram",
        ))
    except Exception as exc:
        db.rollback()
        logger.exception("Bot image save failed for task %s", task_id)
        raise HTTPException(status_code=500, detail=f"Image save failed: {type(exc).__name__}: {exc}")
    logger.info("Bot image saved task=%s att=%s size=%s", task_id, att.id, len(content))
    return {**_att_to_dict(att), "image_url": f"/api/tasks/{task_id}/attachments/{att.id}/download"}


def _resolve_attachment_path(att: models.TaskAttachment) -> Optional[str]:
    candidates = []
    if att.file_path:
        candidates.append(att.file_path)
    for raw in (att.stored_filename, att.file_url, att.original_filename):
        name = os.path.basename(str(raw or "").split("?")[0])
        if name:
            candidates += [
                os.path.join(UPLOAD_DIR, name),
                os.path.join(_DATA_DIR, "uploads", name),
                os.path.join(_DATA_DIR, name),
            ]
    return next((c for c in candidates if c and os.path.isfile(c)), None)


@router.get("/{task_id}/attachments/{att_id}/download")
def download_attachment(task_id: int, att_id: int, db: Session = Depends(get_db)):
    att = db.query(models.TaskAttachment).filter(
        models.TaskAttachment.id == att_id,
        models.TaskAttachment.task_id == task_id,
    ).first()
    if not att:
        raise HTTPException(status_code=404, detail="Attachment not found")
    path = _resolve_attachment_path(att)
    if not path:
        if (att.file_url or "").lower().startswith(("http://", "https://")):
            return RedirectResponse(att.file_url)
        raise HTTPException(status_code=404, detail="File missing on disk")
    filename = att.original_filename or os.path.basename(path)
    return FileResponse(
        path,
        media_type=att.mime_type or att.file_type or mimetypes.guess_type(filename)[0] or "application/octet-stream",
        filename=filename,
    )


@router.delete("/{task_id}/attachments/{att_id}")
def delete_attachment(task_id: int, att_id: int, db: Session = Depends(get_db)):
    att = db.query(models.TaskAttachment).filter(
        models.TaskAttachment.id == att_id,
        models.TaskAttachment.task_id == task_id,
    ).first()
    if not att:
        raise HTTPException(status_code=404, detail="Attachment not found")
    try:
        if os.path.exists(att.file_path):
            os.remove(att.file_path)
    except OSError:
        pass
    db.delete(att)
    db.commit()
    return {"message": "Deleted"}


def _att_to_dict(a: models.TaskAttachment) -> dict:
    return {
        "file_available": bool(_resolve_attachment_path(a)) or (a.file_url or "").lower().startswith(("http://", "https://")),
        "id": a.id,
        "task_id": a.task_id,
        "original_filename": a.original_filename,
        "mime_type": a.mime_type or a.file_type,
        "file_extension": a.file_extension,
        "file_size": a.file_size,
        "source": a.source,
        "caption": a.caption,
        "created_at": str(a.created_at),
    }
