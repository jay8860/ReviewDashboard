import os
import uuid
import logging
import mimetypes
from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Form
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session

from database import get_db
import models

router = APIRouter()
logger = logging.getLogger(__name__)

# Use the Railway persistent volume so files survive redeploys
_IS_RAILWAY = any(os.environ.get(k) for k in ("RAILWAY_ENVIRONMENT", "RAILWAY_PROJECT_ID", "RAILWAY_SERVICE_ID"))
_DATA_DIR = "/app/backend/data" if _IS_RAILWAY else os.path.join(os.path.dirname(os.path.dirname(__file__)), "data")
UPLOAD_DIR = os.path.join(_DATA_DIR, "uploads", "task_attachments")
os.makedirs(UPLOAD_DIR, exist_ok=True)

MAX_FILE_SIZE = 25 * 1024 * 1024  # 25 MB


@router.get("/{task_id}/attachments")
def list_attachments(task_id: int, db: Session = Depends(get_db)):
    task = db.query(models.Task).filter(models.Task.id == task_id).first()
    if not task:
        raise HTTPException(status_code=404, detail="Task not found")
    return [_att_to_dict(a) for a in task.attachments]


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
    with open(dest, "wb") as f:
        f.write(content)

    mime = file.content_type or mimetypes.guess_type(file.filename or "")[0] or "application/octet-stream"
    att = models.TaskAttachment(
        task_id=task_id,
        original_filename=file.filename or stored_name,
        stored_filename=stored_name,
        file_path=dest,
        mime_type=mime,
        file_extension=ext.lstrip(".") if ext else None,
        file_size=len(content),
        source="portal" if source == "portal" else "telegram",
    )
    db.add(att)
    db.commit()
    db.refresh(att)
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
    with open(dest, "wb") as f:
        f.write(content)

    att = models.TaskAttachment(
        task_id=task_id,
        original_filename=filename,
        stored_filename=stored_name,
        file_path=dest,
        mime_type=mime,
        file_extension=ext.lstrip("."),
        file_size=len(content),
        source="telegram",
    )
    db.add(att)
    db.commit()
    db.refresh(att)
    logger.info("Bot image saved task=%s att=%s size=%s", task_id, att.id, len(content))
    return {**_att_to_dict(att), "image_url": f"/api/tasks/{task_id}/attachments/{att.id}/download"}


@router.get("/{task_id}/attachments/{att_id}/download")
def download_attachment(task_id: int, att_id: int, db: Session = Depends(get_db)):
    att = db.query(models.TaskAttachment).filter(
        models.TaskAttachment.id == att_id,
        models.TaskAttachment.task_id == task_id,
    ).first()
    if not att:
        raise HTTPException(status_code=404, detail="Attachment not found")
    if not os.path.exists(att.file_path):
        raise HTTPException(status_code=404, detail="File missing on disk")
    return FileResponse(
        att.file_path,
        media_type=att.mime_type or "application/octet-stream",
        filename=att.original_filename,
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
        "id": a.id,
        "task_id": a.task_id,
        "original_filename": a.original_filename,
        "mime_type": a.mime_type,
        "file_extension": a.file_extension,
        "file_size": a.file_size,
        "source": a.source,
        "caption": a.caption,
        "created_at": str(a.created_at),
    }
