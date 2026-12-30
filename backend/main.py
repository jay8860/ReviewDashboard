import os
import warnings
import mimetypes

from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, RedirectResponse

from database import engine, Base, apply_non_destructive_migrations
import models
from seed_auth import seed_admin
from seed_departments import seed_departments_and_agenda
from seed_employees import seed_special_employees
from routers import auth, departments, reviews, tasks, planner, employees, field_visits, todos, analytics, backup, task_attachments, telegram, agent_api, oauth, mcp_server, workspace, sheets
from routers.guard import guard

# Startup environment validation
_DEFAULT_SECRET_KEY = "governance-dashboard-secret-key-change-in-production"
if os.getenv("SECRET_KEY", _DEFAULT_SECRET_KEY) == _DEFAULT_SECRET_KEY:
    warnings.warn(
        "SECRET_KEY is not set or is using the default value. "
        "Set the SECRET_KEY environment variable to a strong random secret before deploying to production.",
        RuntimeWarning,
        stacklevel=1,
    )

if not os.getenv("GEMINI_API_KEY"):
    warnings.warn(
        "GEMINI_API_KEY is not set. Document AI analysis features will not be available.",
        RuntimeWarning,
        stacklevel=1,
    )

# Create all tables
Base.metadata.create_all(bind=engine)
apply_non_destructive_migrations()

app = FastAPI(title="Governance Dashboard API", version="1.0.0", docs_url=None, redoc_url=None, openapi_url=None)

# CORS – restrict to trusted origins via ALLOWED_ORIGINS env var.
# In development, falls back to allow all origins when not set.
_raw_origins = os.getenv("ALLOWED_ORIGINS", "")
_allowed_origins: list[str] = [o.strip() for o in _raw_origins.split(",") if o.strip()] if _raw_origins else ["*"]

app.add_middleware(
    CORSMiddleware,
    allow_origins=_allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Seed admin user
from database import SessionLocal
db = SessionLocal()
try:
    seed_admin(db)
    seed_departments_and_agenda(db)
    seed_special_employees(db)
finally:
    db.close()

# Register routers
SIGNED_IN = [Depends(guard)]
app.include_router(auth.router, prefix="/api/auth", tags=["auth"])
app.include_router(departments.router, prefix="/api/departments", tags=["departments"], dependencies=SIGNED_IN)
app.include_router(reviews.router, prefix="/api/reviews", tags=["reviews"], dependencies=SIGNED_IN)
app.include_router(tasks.router, prefix="/api/tasks", tags=["tasks"], dependencies=SIGNED_IN)
app.include_router(planner.router, prefix="/api/planner", tags=["planner"], dependencies=SIGNED_IN)
app.include_router(employees.router, prefix="/api/employees", tags=["employees"], dependencies=SIGNED_IN)
app.include_router(field_visits.router, prefix="/api/field-visits", tags=["field-visits"], dependencies=SIGNED_IN)
app.include_router(todos.router, prefix="/api/todos", tags=["todos"], dependencies=SIGNED_IN)
app.include_router(analytics.router, prefix="/api/analytics", tags=["analytics"])
app.include_router(backup.router, prefix="/api/backup", tags=["backup"])
app.include_router(task_attachments.router, prefix="/api/tasks", tags=["task-attachments"], dependencies=SIGNED_IN)
app.include_router(telegram.router, prefix="/api/telegram", tags=["telegram"])
app.include_router(agent_api.router, prefix="/api/agent", tags=["agent"])
app.include_router(workspace.router, prefix="/api/workspace", tags=["workspace"])
app.include_router(sheets.router, prefix="/api/sheets", tags=["sheets"], dependencies=SIGNED_IN)
app.include_router(sheets.fill_router, prefix="/api/fill", tags=["fill"])  # no sign-in: the address itself is the key
app.include_router(oauth.router, tags=["oauth"])
app.include_router(mcp_server.router, tags=["mcp"])

from agent_auth import warn_if_misconfigured
warn_if_misconfigured()


@app.get("/healthz")
def healthz():
    return {"status": "ok"}


@app.head("/healthz")
def healthz_head():
    return Response(status_code=200)


@app.head("/")
def root_head():
    return Response(status_code=200)

# Serve React frontend
frontend_dist = os.path.join(os.path.dirname(__file__), "static")
if os.path.exists(frontend_dist):
    app.mount("/assets", StaticFiles(directory=os.path.join(frontend_dist, "assets")), name="assets")

    static_root = os.path.realpath(frontend_dist)

    def opening_page():
        # Always checked for a newer copy, so an update reaches every browser the next time it opens.
        return FileResponse(os.path.join(static_root, "index.html"), headers={"Cache-Control": "no-cache"})

    @app.get("/reset-password")
    def reset_password_page():
        return opening_page()

    # The new design: plain files in static/new, always checked for a newer copy.
    new_design = os.path.realpath(os.path.join(frontend_dist, "new"))

    @app.get("/new")
    def new_design_root():
        return RedirectResponse("/new/")

    # The page a department fills. It holds nothing by itself; the figures come from /api/fill with the key in the address.
    @app.get("/fill/{key}")
    def fill_page(key: str):
        return FileResponse(os.path.join(new_design, "fill.html"), headers={
            "Cache-Control": "no-cache", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow", "X-Frame-Options": "DENY",
        })

    @app.get("/new/{name:path}")
    def serve_new_design(request: Request, name: str = ""):
        path = os.path.realpath(os.path.join(new_design, name or "index.html"))
        if not path.startswith(new_design + os.sep) or not os.path.isfile(path):
            if "." in name:
                raise HTTPException(status_code=404, detail="Not found")
            path = os.path.join(new_design, "index.html")
        stamp = os.stat(path)
        headers = {"Cache-Control": "no-cache", "ETag": f'W/"{stamp.st_size:x}-{int(stamp.st_mtime):x}"'}
        if request.headers.get("if-none-match") == headers["ETag"]:
            return Response(status_code=304, headers=headers)
        if path.endswith(".woff2"):
            return FileResponse(path, media_type="font/woff2", headers={"Cache-Control": "public, max-age=2592000"})
        with open(path, "rb") as file:
            return workspace.packed(request, file.read(), mimetypes.guess_type(path)[0] or "application/octet-stream", headers)

    @app.get("/{full_path:path}")
    def serve_frontend(full_path: str):
        file_path = os.path.realpath(os.path.join(static_root, full_path))
        if file_path.startswith(static_root + os.sep) and os.path.isfile(file_path) and full_path != "index.html":
            return FileResponse(file_path)
        return opening_page()
