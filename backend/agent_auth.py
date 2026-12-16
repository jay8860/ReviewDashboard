"""Authentication for the agent (API-key) interface.

The key is read from the AGENT_API_KEY environment variable and sent as
`Authorization: Bearer <key>`. It is never stored in code or the database.
"""
import logging
import os
import secrets
from typing import Optional

from fastapi import Depends, Header, HTTPException
from sqlalchemy.orm import Session

from database import get_db

logger = logging.getLogger(__name__)

MIN_KEY_LENGTH = 24
_UNAUTHORIZED = {"WWW-Authenticate": "Bearer"}


def _bearer_token(authorization: Optional[str]) -> Optional[str]:
    if not authorization or not authorization.lower().startswith("bearer "):
        return None
    return authorization.split(" ", 1)[1].strip() or None


def agent_key_matches(token: Optional[str]) -> bool:
    key = (os.getenv("AGENT_API_KEY") or "").strip()
    if not token or len(key) < MIN_KEY_LENGTH:
        # Unset or too-short key means no valid key exists, so nothing matches.
        return False
    return secrets.compare_digest(token.encode("utf-8"), key.encode("utf-8"))


def require_agent_key(authorization: Optional[str] = Header(None)) -> str:
    if not agent_key_matches(_bearer_token(authorization)):
        raise HTTPException(status_code=401, detail="Unauthorized", headers=_UNAUTHORIZED)
    return "agent-key"


def require_user_or_agent(authorization: Optional[str] = Header(None), db: Session = Depends(get_db)):
    """Accepts either a valid user login token or the agent key."""
    if agent_key_matches(_bearer_token(authorization)):
        return "agent-key"
    from routers.auth import get_current_user  # local import avoids a circular import at load time
    return get_current_user(authorization=authorization, db=db)


def warn_if_misconfigured() -> None:
    key = (os.getenv("AGENT_API_KEY") or "").strip()
    if not key:
        logger.info("AGENT_API_KEY is not set: the /api/agent endpoints reject every request.")
    elif len(key) < MIN_KEY_LENGTH:
        logger.warning("AGENT_API_KEY is shorter than %d characters and is ignored.", MIN_KEY_LENGTH)
