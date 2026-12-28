"""Read-only WhatsApp links that match the dashboard's WhatsApp follow-up button (TaskTable.jsx).

Nothing is sent: these are click-to-chat URLs a person opens on their phone. Keep the message text and the
number handling in step with `buildTaskWhatsAppMessage`, `normalizeWhatsAppNumber` and
`getRecipientNumbersForEmployee` in frontend/src/components/TaskTable.jsx.
"""
import re
from typing import Dict, List, Optional
from urllib.parse import quote

import models
from attachment_utils import is_bot_photo

AREA_ALIASES = {
    "dantewada": ["dantewada", "dnt", "dtw"],
    "geedam": ["geedam", "gidam", "gdm"],
    "kuakonda": ["kuakonda", "kua", "kuak"],
    "katekalyan": ["katekalyan", "katakalyan", "kateklyan", "katek"],
}
MAX_TEXT = 1500


def normalize_number(value) -> str:
    digits = re.sub(r"\D", "", str(value or ""))
    if not digits:
        return ""
    if digits.startswith("00"):
        digits = digits[2:]
    if len(digits) == 10:
        digits = "91" + digits
    return digits


def build_url(number: str, text: str) -> str:
    """Same URL shapes as the button; encodeURIComponent-compatible encoding."""
    encoded = quote(str(text or "").strip(), safe="!~*'()")
    if number:
        return f"https://api.whatsapp.com/send/?phone={number}&text={encoded}&type=phone_number&app_absent=0"
    return f"https://api.whatsapp.com/send/?text={encoded}&type=custom_url&app_absent=0"


def assigned_text(task: models.Task) -> str:
    emp = task.assigned_employee
    name = (emp.name or "").strip() if emp else ""
    designation = (emp.display_username or "").strip() if emp else ""
    if name and designation:
        return f"{name} ({designation})"
    if name:
        return name
    return (task.assigned_agency or "").strip()


def attachment_count(task: models.Task) -> int:
    return sum(1 for a in (task.attachments or []) if not is_bot_photo(a))


def default_message(task: models.Task) -> str:
    name = (task.description or "").strip() or "Task"
    msg = f"What's the status of this task? - '{name}' assigned to '{assigned_text(task) or 'Unassigned'}'"
    n = attachment_count(task)
    if n > 0:
        msg += f"\n\nThis task has {n} attachment{'s' if n > 1 else ''} – please check the task dashboard for files."
    return msg


def _label(value) -> str:
    return re.sub(r"[^a-z0-9]", "", str(value or "").lower())


def is_all_ceos(emp: models.Employee) -> bool:
    return _label(emp.display_username or emp.name) in ("allceos", "allceo")


def _is_jp_ceo(emp: models.Employee) -> bool:
    if is_all_ceos(emp):
        return False
    dept = emp.department.name if emp.department else ""
    text = _label(f"{emp.display_username or ''} {emp.name or ''} {dept or ''}")
    if "ceo" not in text:
        return False
    return any(alias in text for aliases in AREA_ALIASES.values() for alias in aliases)


def jp_ceos(db) -> List[models.Employee]:
    rows = db.query(models.Employee).filter(models.Employee.is_active.isnot(False)).all()
    return [e for e in rows if _is_jp_ceo(e)]


def _person(emp: models.Employee, text: str) -> Dict:
    number = normalize_number(emp.mobile_number)
    return {"id": emp.id, "name": emp.name, "designation": emp.display_username,
            "whatsapp_number": number or None, "whatsapp_url": build_url(number, text) if number else None}


def decorate_task_view(db, task: models.Task, view: dict, text: Optional[str] = None, _ceo_cache: Optional[list] = None) -> None:
    """Adds whatsapp_message (the button's text) and whatsapp links to each assignee of an agent task view."""
    text = default_message(task) if text is None else text
    view["whatsapp_message"] = text
    emps = [e for e in (task.assigned_employee, task.secondary_assigned_employee, task.tertiary_assigned_employee) if e]
    for emp, entry in zip(emps, view["assignees"]):
        if is_all_ceos(emp):
            if _ceo_cache is None:
                _ceo_cache = jp_ceos(db)
            entry["whatsapp_number"] = None
            entry["whatsapp_url"] = None
            entry["whatsapp_group"] = "All CEOs: the button opens one chat per Janpad CEO below"
            entry["whatsapp_recipients"] = [p for p in (_person(c, text) for c in _ceo_cache) if p["whatsapp_url"]]
        else:
            entry.update({k: v for k, v in _person(emp, text).items() if k.startswith("whatsapp")})
