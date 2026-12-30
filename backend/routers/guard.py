"""Every internal address asks who is calling.

Attached to the routers in main.py, so a new endpoint is protected from the start: an address that is not
listed in RULES is open to admins only. Three kinds of caller are known:

  a signed-in user   Authorization: Bearer <token from /api/auth/login>, limited to the modules they may use
  the Telegram bot   Authorization: Bearer <BOT_API_KEY>, limited to BOT_MODULES
  a picture on a page  cannot send that header, so a signed-in browser also holds the same token in a cookie
                     that scripts cannot read. It is accepted for downloading a task's file and nothing else.
"""
import hmac
import os
import re
from typing import FrozenSet, List, Optional, Tuple

from fastapi import Depends, Header, HTTPException, Request, Response
from sqlalchemy.orm import Session

import models
from agent_auth import agent_key_matches
from database import get_db
from routers.auth import get_current_user, parse_module_access

COOKIE = "rd_files"
COOKIE_PATH = "/api/tasks"
BOT_MODULES = {"tasks", "employees", "planner", "field_visits"}
FILE = re.compile(r"/api/tasks/\d+/attachments/\d+/download")

ANYONE: FrozenSet[str] = frozenset()  # every signed-in user


def m(*names: str) -> FrozenSet[str]:
    return frozenset(names)


READS_TASKS = m("tasks", "overview", "analytics", "employees", "departments", "planner", "todos", "field_visits")
READS_DEPARTMENTS = m("departments", "overview", "planner")
NOTES = m("field_visits", "tasks", "todos")

# (methods, address, modules that may use it). The first line that fits decides. The same rules as /api/workspace.
RULES: List[Tuple[str, "re.Pattern[str]", FrozenSet[str]]] = [(methods, re.compile("/api/" + path), needed) for methods, path, needed in [
    ("GET", r"departments/(\d+)?", ANYONE),
    ("GET", r"departments/\d+/(agenda|meetings)", READS_DEPARTMENTS),
    ("POST PUT DELETE", r"departments/\d+/meetings(/\d+)?", m("departments", "planner")),
    ("GET POST PUT DELETE", r"departments/.*", m("departments")),
    ("GET POST PUT DELETE", r"sheets/.*", m("departments")),
    ("GET", r"reviews/.*", READS_DEPARTMENTS),
    ("POST PUT DELETE", r"reviews/.*", m("departments")),
    ("GET", r"tasks/.*", READS_TASKS),
    ("POST", r"tasks/", m("tasks", "todos", "departments")),
    ("POST PUT DELETE", r"tasks/.*", m("tasks")),
    ("GET", r"planner/", m("planner", "overview", "departments", "field_visits")),
    ("POST", r"planner/", m("planner", "departments", "field_visits", "tasks")),
    ("PUT DELETE", r"planner/\d+", m("planner", "departments", "field_visits")),
    ("GET POST PUT DELETE", r"planner/.*", m("planner")),
    ("GET", r"employees/", ANYONE),
    ("POST PUT DELETE", r"employees/.*", m("employees")),
    ("GET PUT", r"field-visits/planning-notes", NOTES),
    ("GET", r"field-visits/drafts(/\d+)?", m("field_visits", "overview", "planner")),
    ("PUT", r"field-visits/drafts/\d+", m("field_visits", "planner")),
    ("GET POST PUT DELETE", r"field-visits/.*", m("field_visits")),
    ("PUT", r"todos/\d+", m("todos", "tasks")),
    ("GET POST PUT DELETE", r"todos/.*", m("todos")),
]]


def bot_key_matches(token: Optional[str]) -> bool:
    key = os.getenv("BOT_API_KEY", "").strip()
    return len(key) >= 24 and bool(token) and hmac.compare_digest(token.encode("utf-8"), key.encode("utf-8"))


def remember_browser(request: Request, response: Response, token: str) -> None:
    """Let the pictures on the page load for as long as this sign-in lasts."""
    if request.cookies.get(COOKIE) == token:
        return
    https = request.headers.get("x-forwarded-proto", request.url.scheme).split(",")[0].strip() == "https"
    response.set_cookie(COOKIE, token, max_age=60 * 60 * 24, path=COOKIE_PATH, httponly=True, secure=https, samesite="strict")


def forget_browser(response: Response) -> None:
    response.delete_cookie(COOKIE, path=COOKIE_PATH)


def guard(
    request: Request,
    response: Response,
    authorization: Optional[str] = Header(None),
    db: Session = Depends(get_db),
) -> None:
    path, method = request.url.path, request.method
    if path == "/api/planner/export.ics":
        return  # calendar apps cannot sign in: the address carries its own secret, checked there
    token = authorization.split(" ", 1)[1].strip() if (authorization or "").lower().startswith("bearer ") else ""
    if path == "/api/tasks/stats" and agent_key_matches(token):
        return
    needed = next((n for methods, rule, n in RULES if method in methods.split() and rule.fullmatch(path)), None)
    if bot_key_matches(token):
        if needed is None or (needed and not needed & BOT_MODULES):
            raise HTTPException(status_code=403, detail="The bot may not do this")
        return
    if not token and method == "GET" and FILE.fullmatch(path):
        authorization = f"Bearer {request.cookies.get(COOKIE, '')}"
    user = get_current_user(authorization=authorization, db=db)
    if user.role != "admin" and (needed is None or (needed and not needed & set(parse_module_access(user.module_access, user.role)))):
        raise HTTPException(status_code=403, detail="Your sign-in does not include this")
    if token:
        remember_browser(request, response, token)
