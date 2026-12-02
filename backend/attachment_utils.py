"""Helpers that decide how an attachment row is shown.

Bot photos (sent through the Telegram task bot) belong to the task's photo
column only; the Attachments panel is for files people upload themselves.
"""
from sqlalchemy import and_, func, not_, or_

import models

IMAGE_EXTS = (".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".heic")


def is_image_attachment(a) -> bool:
    mime = (a.mime_type or a.file_type or "").lower()
    if mime.startswith("image/"):
        return True
    name = (a.original_filename or a.stored_filename or a.file_url or "").lower().split("?")[0]
    return name.endswith(IMAGE_EXTS)


def is_bot_attachment(a) -> bool:
    # Bot uploads are tagged "telegram"; rows from older dashboard versions carry no file_path.
    return a.source == "telegram" or not a.file_path


def is_bot_photo(a) -> bool:
    return is_bot_attachment(a) and is_image_attachment(a)


def visible_attachment_condition():
    """SQL twin of `not is_bot_photo(a)` for TaskAttachment rows."""
    A = models.TaskAttachment
    bot = or_(func.coalesce(A.source, "") == "telegram", func.coalesce(A.file_path, "") == "")
    image = or_(
        func.lower(func.coalesce(A.mime_type, "")).like("image/%"),
        func.lower(func.coalesce(A.file_type, "")).like("image/%"),
        *[func.lower(func.coalesce(A.original_filename, "")).like(f"%{ext}") for ext in IMAGE_EXTS],
    )
    return not_(and_(bot, image))
