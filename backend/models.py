from sqlalchemy import Column, Integer, String, Text, Date, DateTime, ForeignKey, Boolean, Float, Enum, Index, UniqueConstraint
from sqlalchemy.orm import relationship
from sqlalchemy.sql import func
from database import Base
import enum


# ─── Enums ────────────────────────────────────────────────────────────────────

class TaskStatus(str, enum.Enum):
    pending = "Pending"
    in_progress = "In Progress"
    completed = "Completed"
    overdue = "Overdue"
    closed = "Closed"
    provisional_complete = "Provisional Complete"

class TaskPriority(str, enum.Enum):
    low = "Low"
    normal = "Normal"
    high = "High"
    critical = "Critical"

class ActionPointStatus(str, enum.Enum):
    open = "Open"
    in_progress = "In Progress"
    closed = "Closed"
    deferred = "Deferred"

class ReviewSessionStatus(str, enum.Enum):
    scheduled = "Scheduled"
    completed = "Completed"
    cancelled = "Cancelled"
    missed = "Missed"


# ─── User (recycled) ──────────────────────────────────────────────────────────

class User(Base):
    __tablename__ = "users"
    id = Column(Integer, primary_key=True, index=True)
    username = Column(String, unique=True, index=True)
    email = Column(String, nullable=True)
    hashed_password = Column(String)
    role = Column(String, default="viewer")  # admin | viewer
    module_access = Column(Text, nullable=True, default="[]")  # JSON array of module keys
    page_order = Column(Text, nullable=True)           # JSON array of page names: this user's own order of the tabs
    hint = Column(String, nullable=True)
    reset_token = Column(String, nullable=True)
    reset_token_expiry = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


# ─── Department ───────────────────────────────────────────────────────────────

class Department(Base):
    __tablename__ = "departments"
    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, unique=True, nullable=False)
    short_name = Column(String, nullable=True)         # e.g. "EDU", "HEALTH"
    description = Column(Text, nullable=True)
    category_name = Column(String, default="General")
    category_order = Column(Integer, default=0)
    display_order = Column(Integer, default=0)         # Order within category bucket
    priority_level = Column(String, default="Normal")  # Critical | High | Normal | Low
    head_name = Column(String, nullable=True)          # Department head / nodal officer
    head_designation = Column(String, nullable=True)
    color = Column(String, default="indigo")           # For UI theming: indigo/emerald/amber/rose/sky
    icon = Column(String, default="Building2")         # Lucide icon name
    is_active = Column(Boolean, default=True)
    sheet_columns = Column(Text, nullable=True)        # JSON: [{"n": "added column", "l": true if departments fill it}]
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    review_programs = relationship("ReviewProgram", back_populates="department", cascade="all, delete-orphan")
    tasks = relationship("Task", back_populates="department")
    agenda_points = relationship("AgendaPoint", back_populates="department", cascade="all, delete-orphan", order_by="AgendaPoint.order_index")
    meetings = relationship("DepartmentMeeting", back_populates="department", cascade="all, delete-orphan")
    employees = relationship("Employee", back_populates="department")
    data_grid = relationship("DeptDataGrid", back_populates="department", uselist=False, cascade="all, delete-orphan")
    document_attachments = relationship("DocumentAttachment", back_populates="department", cascade="all, delete-orphan")
    field_visit_drafts = relationship("FieldVisitDraft", back_populates="department", cascade="all, delete-orphan")
    sheet_links = relationship("SheetLink", cascade="all, delete-orphan")
    todo_items = relationship("TodoItem", back_populates="department")

# ─── Employee ─────────────────────────────────────────────────────────────────

class Employee(Base):
    __tablename__ = "employees"
    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, nullable=False, index=True)
    # Mobile can repeat across multiple designations held by same person.
    mobile_number = Column(String, nullable=False, index=True)
    display_username = Column(String, nullable=False, unique=True, index=True)
    is_active = Column(Boolean, default=True)
    department_id = Column(Integer, ForeignKey("departments.id"), nullable=True) # Optional link to department
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    department = relationship("Department", back_populates="employees")
    tasks = relationship("Task", back_populates="assigned_employee", foreign_keys="Task.assigned_employee_id")


# ─── Review Program ───────────────────────────────────────────────────────────

class ReviewProgram(Base):
    __tablename__ = "review_programs"
    id = Column(Integer, primary_key=True, index=True)
    department_id = Column(Integer, ForeignKey("departments.id"), nullable=False)
    name = Column(String, nullable=False)
    description = Column(Text, nullable=True)
    review_frequency_days = Column(Integer, default=15)   # Expected cadence in days
    target_value = Column(String, nullable=True)          # E.g. "100%", "50 Lakhs"
    achieved_value = Column(String, nullable=True)        # E.g. "45%", "20 Lakhs"
    is_active = Column(Boolean, default=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    department = relationship("Department", back_populates="review_programs")
    review_sessions = relationship("ReviewSession", back_populates="program", cascade="all, delete-orphan")
    checklist_templates = relationship("ChecklistTemplate", back_populates="program", cascade="all, delete-orphan")


# ─── Review Session ───────────────────────────────────────────────────────────

class ReviewSession(Base):
    __tablename__ = "review_sessions"
    id = Column(Integer, primary_key=True, index=True)
    program_id = Column(Integer, ForeignKey("review_programs.id"), nullable=False)
    scheduled_date = Column(Date, nullable=False, index=True)
    actual_date = Column(Date, nullable=True)
    status = Column(String, default=ReviewSessionStatus.scheduled)
    venue = Column(String, nullable=True)
    attendees = Column(Text, nullable=True)            # Comma-separated names
    notes = Column(Text, nullable=True)                # Meeting notes / minutes
    summary = Column(Text, nullable=True)              # Pre-meeting brief or post summary
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    program = relationship("ReviewProgram", back_populates="review_sessions")
    action_points = relationship("ActionPoint", back_populates="session", cascade="all, delete-orphan")
    checklist_responses = relationship("ChecklistResponse", back_populates="session", cascade="all, delete-orphan")


# ─── Action Point ─────────────────────────────────────────────────────────────

class ActionPoint(Base):
    __tablename__ = "action_points"
    id = Column(Integer, primary_key=True, index=True)
    session_id = Column(Integer, ForeignKey("review_sessions.id"), nullable=False)
    description = Column(Text, nullable=False)
    assigned_to = Column(String, nullable=True)        # Name of responsible officer
    due_date = Column(Date, nullable=True)
    status = Column(String, default=ActionPointStatus.open)
    priority = Column(String, default=TaskPriority.normal)
    linked_task_id = Column(Integer, ForeignKey("tasks.id", ondelete="SET NULL"), nullable=True)  # One-click → Task
    remarks = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    session = relationship("ReviewSession", back_populates="action_points")
    linked_task = relationship("Task", back_populates="action_points")


# ─── Checklist Template ───────────────────────────────────────────────────────

class ChecklistTemplate(Base):
    __tablename__ = "checklist_templates"
    id = Column(Integer, primary_key=True, index=True)
    program_id = Column(Integer, ForeignKey("review_programs.id"), nullable=False)
    title = Column(String, nullable=False)
    description = Column(Text, nullable=True)
    is_active = Column(Boolean, default=True)
    order_index = Column(Integer, default=0)
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    program = relationship("ReviewProgram", back_populates="checklist_templates")
    responses = relationship("ChecklistResponse", back_populates="template_item")


# ─── Checklist Response (per session) ────────────────────────────────────────

class ChecklistResponse(Base):
    __tablename__ = "checklist_responses"
    id = Column(Integer, primary_key=True, index=True)
    session_id = Column(Integer, ForeignKey("review_sessions.id"), nullable=False)
    template_id = Column(Integer, ForeignKey("checklist_templates.id"), nullable=False)
    is_checked = Column(Boolean, default=False)
    remarks = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    session = relationship("ReviewSession", back_populates="checklist_responses")
    template_item = relationship("ChecklistTemplate", back_populates="responses")


# ─── Task (enhanced from original) ───────────────────────────────────────────

class Task(Base):
    __tablename__ = "tasks"
    id = Column(Integer, primary_key=True, index=True)
    task_number = Column(String, unique=True, index=True)
    description = Column(Text, nullable=True)          # Task name / description
    assigned_agency = Column(String, nullable=True)
    allocated_date = Column(Date, nullable=True)       # Date task was assigned
    time_given = Column(String, nullable=True)         # e.g. "7 days", "30 days"
    deadline_date = Column(Date, nullable=True, index=True)
    completion_date = Column(String, nullable=True)    # Completion notes / date string
    status = Column(String, default=TaskStatus.pending, index=True)
    priority = Column(String, default=TaskPriority.normal)
    is_pinned = Column(Boolean, default=False)         # Pinned to today
    is_today = Column(Boolean, default=False)          # Flagged as today's task
    steno_comment = Column(Text, nullable=True)        # Steno / secretary comment
    steno_comment_updated_at = Column(DateTime(timezone=True), nullable=True)
    remarks = Column(Text, nullable=True)
    closure_reason = Column(Text, nullable=True)       # Reason when status = Closed
    # Where the task belongs on the map, only when placed by hand:
    # "Block/Panchayat", "Block", or "-" for the whole district
    place = Column(String, nullable=True)
    # Link to department
    department_id = Column(Integer, ForeignKey("departments.id"), nullable=True)
    # Source tracking
    source = Column(String, default="manual")          # manual | action_point | review
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    
    # Employee linking
    assigned_employee_id = Column(Integer, ForeignKey("employees.id"), nullable=True)
    # Extra assignees (max 3 in total: primary + secondary + tertiary)
    secondary_assigned_employee_id = Column(Integer, ForeignKey("employees.id"), nullable=True)
    tertiary_assigned_employee_id = Column(Integer, ForeignKey("employees.id"), nullable=True)

    department = relationship("Department", back_populates="tasks")
    action_points = relationship("ActionPoint", back_populates="linked_task")
    assigned_employee = relationship("Employee", back_populates="tasks", foreign_keys=[assigned_employee_id])
    secondary_assigned_employee = relationship("Employee", foreign_keys=[secondary_assigned_employee_id])
    tertiary_assigned_employee = relationship("Employee", foreign_keys=[tertiary_assigned_employee_id])
    attachments = relationship("TaskAttachment", back_populates="task", cascade="all, delete-orphan")


# ─── Task Attachment ──────────────────────────────────────────────────────────
# Files attached to a task – uploaded via portal or received via Telegram bot

class TaskAttachment(Base):
    __tablename__ = "task_attachments"
    id = Column(Integer, primary_key=True, index=True)
    task_id = Column(Integer, ForeignKey("tasks.id", ondelete="CASCADE"), nullable=False, index=True)
    original_filename = Column(String, nullable=False)
    stored_filename = Column(String, nullable=False)
    file_path = Column(Text, nullable=False)
    mime_type = Column(String, nullable=True)
    file_extension = Column(String, nullable=True)
    file_size = Column(Integer, nullable=False, default=0)
    source = Column(String, default="portal")        # portal | telegram
    telegram_file_id = Column(String, nullable=True)
    caption = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    # Columns written by earlier versions of the dashboard (kept so old rows stay readable)
    file_url = Column(Text, nullable=True)
    file_type = Column(String, nullable=True)
    uploaded_at = Column(DateTime(timezone=True), nullable=True)

    task = relationship("Task", back_populates="attachments")


# ─── Agent audit log ──────────────────────────────────────────────────────────
# One row per field changed through the agent API key, so any change can be undone.

class AgentAuditLog(Base):
    __tablename__ = "agent_audit_log"
    id = Column(Integer, primary_key=True, index=True)
    batch_id = Column(String, index=True)               # one id per request
    task_id = Column(Integer, index=True)
    task_number = Column(String, nullable=True)
    field = Column(String, nullable=False)
    old_value = Column(Text, nullable=True)             # JSON-encoded
    new_value = Column(Text, nullable=True)             # JSON-encoded
    changed_at = Column(DateTime(timezone=True), server_default=func.now())
    actor = Column(String, default="agent-key")
    note = Column(Text, nullable=True)
    endpoint = Column(String, nullable=True)
    undone_at = Column(DateTime(timezone=True), nullable=True)
    undo_of = Column(Integer, nullable=True)            # id of the entry this row reverses


# ─── OAuth 2.1 for the MCP connector ──────────────────────────────────────────
# Public clients (PKCE) register dynamically; codes and tokens are stored only as SHA-256 hashes.

class OAuthClient(Base):
    __tablename__ = "oauth_clients"
    client_id = Column(String, primary_key=True)
    client_name = Column(String, nullable=True)
    redirect_uris = Column(Text, nullable=False)          # JSON list
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class OAuthAuthCode(Base):
    __tablename__ = "oauth_auth_codes"
    code_hash = Column(String, primary_key=True)
    client_id = Column(String, index=True, nullable=False)
    username = Column(String, nullable=False)
    redirect_uri = Column(String, nullable=False)
    code_challenge = Column(String, nullable=False)
    scope = Column(String, nullable=False)
    resource = Column(String, nullable=True)
    family_id = Column(String, index=True, nullable=False)
    expires_at = Column(DateTime(timezone=True), nullable=False)
    used_at = Column(DateTime(timezone=True), nullable=True)


class OAuthAccessToken(Base):
    __tablename__ = "oauth_access_tokens"
    token_hash = Column(String, primary_key=True)
    family_id = Column(String, index=True, nullable=False)
    client_id = Column(String, nullable=False)
    username = Column(String, nullable=False)
    scope = Column(String, nullable=False)
    resource = Column(String, nullable=True)
    expires_at = Column(DateTime(timezone=True), nullable=False)
    revoked_at = Column(DateTime(timezone=True), nullable=True)


class OAuthRefreshToken(Base):
    __tablename__ = "oauth_refresh_tokens"
    token_hash = Column(String, primary_key=True)
    family_id = Column(String, index=True, nullable=False)
    client_id = Column(String, nullable=False)
    username = Column(String, nullable=False)
    scope = Column(String, nullable=False)
    resource = Column(String, nullable=True)
    expires_at = Column(DateTime(timezone=True), nullable=False)
    used_at = Column(DateTime(timezone=True), nullable=True)
    revoked_at = Column(DateTime(timezone=True), nullable=True)


# ─── Personal To-do Items ─────────────────────────────────────────────────────
# Lightweight reminder list; selected rows can be converted into formal tasks

class TodoItem(Base):
    __tablename__ = "todo_items"
    id = Column(Integer, primary_key=True, index=True)
    title = Column(String, nullable=False)
    details = Column(Text, nullable=True)
    due_date = Column(Date, nullable=True)
    reminder_at = Column(DateTime(timezone=True), nullable=True)
    status = Column(String, default="Open")            # Open | Done
    priority = Column(String, default="Normal")        # Critical | High | Normal | Low
    order_index = Column(Integer, default=0)
    source = Column(String, default="manual")          # manual | imported_notes | converted_to_task
    department_id = Column(Integer, ForeignKey("departments.id"), nullable=True)
    assigned_employee_id = Column(Integer, ForeignKey("employees.id"), nullable=True)
    linked_task_id = Column(Integer, ForeignKey("tasks.id", ondelete="SET NULL"), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    department = relationship("Department", back_populates="todo_items")
    assigned_employee = relationship("Employee")
    linked_task = relationship("Task")


# ─── Department Agenda Point ──────────────────────────────────────────────────
# Agenda points live at the Department level, independent of any meeting/session

class AgendaPoint(Base):
    __tablename__ = "agenda_points"
    id = Column(Integer, primary_key=True, index=True)
    department_id = Column(Integer, ForeignKey("departments.id"), nullable=False)
    title = Column(String, nullable=False)             # Short agenda title
    details = Column(Text, nullable=True)              # Optional notes/details
    status = Column(String, default="Open")            # Open | Done | Deferred
    order_index = Column(Integer, default=0)           # For manual ordering
    # The review sheet: what is measured, against what, and where it stands. All optional.
    section = Column(String, nullable=True)            # staff | works | money | schemes | services | projects | proposals
    part = Column(String, nullable=True)               # e.g. "Fisheries" inside Agri and Allied
    kind = Column(String, nullable=True)               # number | step
    unit = Column(String, nullable=True)               # e.g. "%", "Rs lakh"
    by_block = Column(Boolean, nullable=True)
    rule = Column(String, nullable=True)               # year | full | limit
    officers = Column(Text, nullable=True)             # posts, separated by commas
    origin = Column(String, nullable=True)             # yours | collector | suggested
    target = Column(Text, nullable=True)               # JSON: {"all": 100} or {"Dhamtari": 40, ...}
    target_note = Column(Text, nullable=True)          # the target in words
    achieved = Column(Text, nullable=True)             # JSON, like target
    step = Column(String, nullable=True)               # not_started | in_progress | done | stuck
    remark = Column(Text, nullable=True)
    reported_at = Column(DateTime(timezone=True), nullable=True)
    reported_by = Column(String, nullable=True)
    reported_via = Column(String, nullable=True)       # link | typed | the name of a file and its slide
    last_achieved = Column(Text, nullable=True)        # as it stood when the last review was finished
    last_step = Column(String, nullable=True)
    last_on = Column(Date, nullable=True)
    direction = Column(Text, nullable=True)            # the latest direction; it also lives as a task
    direction_to = Column(String, nullable=True)
    direction_due = Column(Date, nullable=True)
    direction_on = Column(Date, nullable=True)
    direction_task_id = Column(Integer, ForeignKey("tasks.id", ondelete="SET NULL"), nullable=True)
    extra = Column(Text, nullable=True)                # JSON: {"name of an added column": "text"}
    task_ids = Column(Text, nullable=True)             # JSON: ids of existing tasks followed under this point
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    department = relationship("Department", back_populates="agenda_points")
    updates = relationship("AgendaUpdate", cascade="all, delete-orphan")


# ─── Review sheet: history of every figure, and the links that departments fill ──

class AgendaUpdate(Base):
    __tablename__ = "agenda_updates"
    id = Column(Integer, primary_key=True, index=True)
    agenda_point_id = Column(Integer, ForeignKey("agenda_points.id"), nullable=False, index=True)
    target = Column(Text, nullable=True)
    achieved = Column(Text, nullable=True)
    step = Column(String, nullable=True)
    remark = Column(Text, nullable=True)
    extra = Column(Text, nullable=True)
    by = Column(String, nullable=True)
    via = Column(String, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class SheetLink(Base):
    __tablename__ = "sheet_links"
    id = Column(Integer, primary_key=True, index=True)
    department_id = Column(Integer, ForeignKey("departments.id"), nullable=False, index=True)
    label = Column(String, nullable=False)             # the post that fills it
    block = Column(String, nullable=True)              # only this block's column
    part = Column(String, nullable=True)               # only this part of the department
    points = Column(Text, nullable=True)               # JSON: only these agenda points; empty means all of them
    nonce = Column(String, nullable=False)             # with the server's secret this makes the address
    closes_at = Column(DateTime(timezone=True), nullable=False)
    is_open = Column(Boolean, default=True)
    created_by = Column(String, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    opened_at = Column(DateTime(timezone=True), nullable=True)
    saved_at = Column(DateTime(timezone=True), nullable=True)


# ─── Department Meeting ───────────────────────────────────────────────────────
# A meeting scheduled directly for a department (not via review program)

class DepartmentMeeting(Base):
    __tablename__ = "department_meetings"
    id = Column(Integer, primary_key=True, index=True)
    department_id = Column(Integer, ForeignKey("departments.id"), nullable=False)
    scheduled_date = Column(Date, nullable=False)
    scheduled_time = Column(String, nullable=True)      # e.g. "10:00"
    venue = Column(String, nullable=True)
    attendees = Column(Text, nullable=True)
    notes = Column(Text, nullable=True)
    # Snapshot of agenda points at time of meeting (JSON list of titles)
    agenda_snapshot = Column(Text, nullable=True)       # JSON: [{"title": "...", "details": "..."}]
    # Editable table for in-meeting action tracking
    action_table_columns = Column(Text, nullable=False, default='["Action Point","Owner","Timeline","Status","Remarks"]')
    action_table_rows = Column(Text, nullable=False, default='[]')
    status = Column(String, default="Scheduled")        # Scheduled | Done | Cancelled
    officer_phone = Column(String, nullable=True)       # WhatsApp number of concerned officer
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    department = relationship("Department", back_populates="meetings")
    document_attachments = relationship("DocumentAttachment", back_populates="meeting", cascade="all, delete-orphan")


# ─── Department Data Grid ─────────────────────────────────────────────────────
# A flexible spreadsheet-style data store per department

class DeptDataGrid(Base):
    __tablename__ = "dept_data_grids"
    id = Column(Integer, primary_key=True, index=True)
    department_id = Column(Integer, ForeignKey("departments.id"), nullable=False)
    # Store column headers as JSON array e.g. ["Program", "Target", "Achieved", "Remarks"]
    columns = Column(Text, nullable=False, default='["Item","Target","Achieved","Remarks"]')
    # Store rows as JSON array of arrays e.g. [["PDLD", "100%", "45%", "On track"], ...]
    rows = Column(Text, nullable=False, default='[]')
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    department = relationship("Department", back_populates="data_grid")


# ─── Document Attachments ──────────────────────────────────────────────────────
# Uploaded files at department-level or meeting-level with AI analysis fields

class DocumentAttachment(Base):
    __tablename__ = "document_attachments"
    id = Column(Integer, primary_key=True, index=True)
    department_id = Column(Integer, ForeignKey("departments.id"), nullable=False, index=True)
    meeting_id = Column(Integer, ForeignKey("department_meetings.id"), nullable=True, index=True)
    scope = Column(String, nullable=False, default="department", index=True)   # department | meeting
    original_filename = Column(String, nullable=False)
    stored_filename = Column(String, nullable=False)
    file_path = Column(Text, nullable=False)
    mime_type = Column(String, nullable=True)
    file_extension = Column(String, nullable=True)
    file_size = Column(Integer, nullable=False, default=0)
    extracted_text = Column(Text, nullable=True)
    extraction_truncated = Column(Boolean, default=False)
    analysis_mode = Column(String, nullable=True)                  # default | custom
    analysis_prompt = Column(Text, nullable=True)                  # Custom prompt
    analysis_output = Column(Text, nullable=True)
    analysis_status = Column(String, nullable=False, default="Not Analyzed")
    analysis_error = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    department = relationship("Department", back_populates="document_attachments")
    meeting = relationship("DepartmentMeeting", back_populates="document_attachments")


# ─── Field Visit Drafts ───────────────────────────────────────────────────────
# Draft pool of villages/themes that can later be scheduled in weekly planner

class FieldVisitDraft(Base):
    __tablename__ = "field_visit_drafts"
    id = Column(Integer, primary_key=True, index=True)
    title = Column(String, nullable=False)
    theme = Column(String, nullable=True, default="General")
    location = Column(String, nullable=True)           # Village / cluster / landmark
    village = Column(String, nullable=True)
    department_id = Column(Integer, ForeignKey("departments.id"), nullable=True, index=True)
    focus_points = Column(Text, nullable=True)         # What to inspect during visit
    preferred_day = Column(String, nullable=True)      # e.g. Monday, Wed AM
    map_link = Column(Text, nullable=True)             # Optional Google Maps link
    est_duration_minutes = Column(Integer, default=120)
    planned_date = Column(Date, nullable=True)
    planned_time = Column(String, nullable=True)       # e.g. "10:00"
    visit_places_note = Column(Text, nullable=True)    # Concise place list / itinerary
    people_going = Column(Text, nullable=True)         # Names of accompanying people
    status = Column(String, default="Draft")           # Draft | Planned | Done
    planner_event_id = Column(Integer, ForeignKey("planner_events.id"), nullable=True, index=True)
    order_index = Column(Integer, default=0)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    department = relationship("Department", back_populates="field_visit_drafts")


# ─── Field Visit Planning Notes ───────────────────────────────────────────────
# Singleton scratchpad used for worst GP / high-priority project planning input

class FieldVisitPlanningNote(Base):
    __tablename__ = "field_visit_planning_notes"
    id = Column(Integer, primary_key=True, index=True)
    note_text = Column(Text, nullable=True)
    home_base = Column(String, default="Collectorate, Dantewada")
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


# ─── Weekly Planner Event (recycled) ─────────────────────────────────────────

class PlannerEvent(Base):
    __tablename__ = "planner_events"
    id = Column(Integer, primary_key=True, index=True)
    title = Column(String, nullable=False)
    date = Column(Date, nullable=False)
    time_slot = Column(String, nullable=True)          # e.g. "09:00"
    duration_minutes = Column(Integer, default=60)
    event_type = Column(String, default="meeting")     # meeting | review | task | reminder
    status = Column(String, default="Draft")           # Draft | Confirmed | Cancelled
    color = Column(String, default="indigo")
    description = Column(Text, nullable=True)
    venue = Column(String, nullable=True)
    attendees = Column(Text, nullable=True)
    department_id = Column(Integer, ForeignKey("departments.id"), nullable=True, index=True)
    department_meeting_id = Column(Integer, ForeignKey("department_meetings.id"), nullable=True, index=True)
    source = Column(String, default="manual")          # manual | department_meeting | external_calendar | template
    external_uid = Column(String, nullable=True, index=True)
    external_calendar = Column(String, nullable=True)
    is_locked = Column(Boolean, default=False)         # True for synced external events
    # Link to review session if this is a scheduled review
    review_session_id = Column(Integer, ForeignKey("review_sessions.id"), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


# ─── Planner Settings ────────────────────────────────────────────────────────

class PlannerSettings(Base):
    __tablename__ = "planner_settings"
    id = Column(Integer, primary_key=True, index=True)
    slot_minutes = Column(Integer, default=30)
    slot_gap_minutes = Column(Integer, default=15)
    day_start = Column(String, default="10:00")
    day_end = Column(String, default="18:00")
    lunch_start = Column(String, default="13:30")
    lunch_end = Column(String, default="14:30")
    timezone = Column(String, default="Asia/Kolkata")
    apple_ics_url = Column(Text, nullable=True)
    outbound_ics_token = Column(String, nullable=True)
    recurring_blocks = Column(Text, default='[{"name":"Filework Time","days":[1,2,3,4,5],"start":"17:00","end":"18:00","color":"violet"}]')
    last_ics_sync_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


# ─── Gram Panchayat Visit Coverage ────────────────────────────────────────────
# Master list + dated field visit marks used by the Field Visits coverage map

class GramPanchayat(Base):
    __tablename__ = "gram_panchayats"
    __table_args__ = (
        UniqueConstraint("district", "block", "name", name="uq_gram_panchayats_district_block_name"),
    )

    id = Column(Integer, primary_key=True, index=True)
    district = Column(String, nullable=False, default="Dantewada", index=True)
    block = Column(String, nullable=False, index=True)
    name = Column(String, nullable=False, index=True)
    sample_villages = Column(Text, nullable=True)
    village_count = Column(Integer, default=0)
    latitude = Column(Float, nullable=True)
    longitude = Column(Float, nullable=True)
    map_x = Column(Float, nullable=True)
    map_y = Column(Float, nullable=True)
    is_active = Column(Boolean, default=True, index=True)
    created_at = Column(DateTime, server_default=func.now())
    updated_at = Column(DateTime, server_default=func.now(), onupdate=func.now())

    visit_records = relationship("FieldVisitGPVisit", back_populates="gram_panchayat", cascade="all, delete-orphan")


class FieldVisitGPVisit(Base):
    __tablename__ = "field_visit_gp_visits"

    id = Column(Integer, primary_key=True, index=True)
    gp_id = Column(Integer, ForeignKey("gram_panchayats.id"), nullable=False, index=True)
    visited_on = Column(Date, nullable=False, index=True)
    visit_type = Column(String, default="exact")       # exact | legacy
    notes = Column(Text, nullable=True)
    source = Column(String, default="manual")
    created_at = Column(DateTime, server_default=func.now())

    gram_panchayat = relationship("GramPanchayat", back_populates="visit_records")
