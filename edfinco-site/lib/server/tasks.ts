// Follow-up tasks: the team's to-do list (/admin/tasks). A task can be linked to a consultation
// request, where it shows in the Follow-ups card and in the request's history. All dates and
// times are India time (see schedule.ts). Every query is parameterised.
import type { Db } from "./db";
import { uuid, UUID_RE } from "./crypto";
import { clean } from "./lead-validation";
import { addDays, formatIstTime, istDate, istInstant, slotOnIstDay } from "./schedule";

export type TaskKind = "call" | "whatsapp" | "email" | "meeting" | "documents" | "todo";

export const TASK_KINDS: TaskKind[] = ["call", "whatsapp", "email", "meeting", "documents", "todo"];

export const TASK_KIND_LABEL: Record<TaskKind, string> = {
  call: "Call",
  whatsapp: "WhatsApp",
  email: "Email",
  meeting: "Meeting",
  documents: "Documents",
  todo: "To-do",
};

export const TASK_LIMITS = { title: 200, details: 2000 } as const;

export interface TaskRow {
  id: string;
  lead_id: string | null;
  title: string;
  details: string;
  kind: TaskKind;
  due_at: Date | null;
  due_all_day: boolean;
  assigned_to: string | null;
  created_by: string;
  created_at: Date;
  updated_at: Date;
  done_at: Date | null;
  done_by: string | null;
}

/** A task plus the request it belongs to (if any), for lists and emails. */
export interface TaskWithLead extends TaskRow {
  lead_ref: string | null;
  lead_name: string | null;
  lead_phone: string | null;
  lead_email: string | null;
}

const COLS = `t.id, t.lead_id, t.title, t.details, t.kind, t.due_at, t.due_all_day, t.assigned_to, t.created_by,
  t.created_at, t.updated_at, t.done_at, t.done_by,
  l.ref AS lead_ref, l.student_name AS lead_name, l.phone AS lead_phone, l.email AS lead_email`;
const FROM = `FROM tasks t LEFT JOIN leads l ON l.id = t.lead_id`;
const OPEN_ORDER = `ORDER BY t.due_at ASC NULLS LAST, t.created_at ASC`;

const one = <T>(rows: T[]): T | null => rows[0] ?? null;

// ---------- Due dates ----------

export type DueBucket = "overdue" | "today" | "tomorrow" | "later" | "none";

export const BUCKET_LABEL: Record<DueBucket, string> = {
  overdue: "Overdue",
  today: "Today",
  tomorrow: "Tomorrow",
  later: "Upcoming",
  none: "No due date",
};

/** Midnight (India time) today, tomorrow and the day after. */
export function dayBounds(now: Date): { today: Date; tomorrow: Date; dayAfter: Date } {
  const today = slotOnIstDay(now, "00:00");
  return { today, tomorrow: addDays(today, 1), dayAfter: addDays(today, 2) };
}

type DueFields = Pick<TaskRow, "due_at" | "due_all_day" | "done_at">;

/** Timed tasks are overdue once their time passes; all-day ones once their day is over. */
export function isOverdue(t: DueFields, now: Date): boolean {
  if (!t.due_at || t.done_at) return false;
  const limit = t.due_all_day ? dayBounds(now).today : now;
  return t.due_at.getTime() < limit.getTime();
}

export function bucketOf(t: DueFields, now: Date): DueBucket {
  if (!t.due_at) return "none";
  if (isOverdue(t, now)) return "overdue";
  const b = dayBounds(now);
  if (t.due_at.getTime() < b.tomorrow.getTime()) return "today";
  if (t.due_at.getTime() < b.dayAfter.getTime()) return "tomorrow";
  return "later";
}

const dayFmt = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short" });
const dayYearFmt = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
});

/** "Today", "Tomorrow, 4:00 pm", "Yesterday", "Fri 29 Nov", "Mon 5 Jan 2027, 11:00 am". */
export function formatDue(t: Pick<TaskRow, "due_at" | "due_all_day">, now: Date): string {
  if (!t.due_at) return "No due date";
  const day = istDate(t.due_at);
  const names: Record<string, string> = {
    [istDate(now)]: "Today",
    [istDate(addDays(now, 1))]: "Tomorrow",
    [istDate(addDays(now, -1))]: "Yesterday",
  };
  const date = names[day] ?? (day.slice(0, 4) === istDate(now).slice(0, 4) ? dayFmt : dayYearFmt).format(t.due_at);
  return t.due_all_day ? date : `${date}, ${formatIstTime(t.due_at)}`;
}

// ---------- Form input ----------

export interface TaskInput {
  title: string;
  details: string;
  kind: TaskKind;
  dueAt: Date | null;
  dueAllDay: boolean;
  assignedTo: string | null;
  leadId: string | null;
}

/**
 * Reads the add / edit task form. `team` is everyone a task can be assigned to. The request is
 * given either as `leadId` (the Follow-ups card on a request) or as its reference (`leadRef`).
 */
export async function parseTaskForm(db: Db, form: URLSearchParams, team: string[]): Promise<{ value: TaskInput } | { error: string }> {
  const get = (k: string, keepNewlines = false) => clean(form.get(k) ?? "", keepNewlines);
  const title = get("title");
  if (!title || title.length > TASK_LIMITS.title) return { error: `Write what needs doing (up to ${TASK_LIMITS.title} characters).` };
  const details = get("details", true);
  if (details.length > TASK_LIMITS.details) return { error: `Keep the notes under ${TASK_LIMITS.details} characters.` };
  const kind = (TASK_KINDS as string[]).includes(get("kind")) ? (get("kind") as TaskKind) : "todo";

  const dueDate = get("dueDate");
  const dueTime = get("dueTime");
  let dueAt: Date | null = null;
  if (dueDate) {
    dueAt = istInstant(dueDate, dueTime || "00:00");
    if (!dueAt || dueDate < "2000-01-01" || dueDate > "2100-12-31") return { error: "Pick a valid due date." };
  } else if (dueTime) {
    return { error: "Pick a date for that time too." };
  }

  const who = get("assignedTo").toLowerCase();
  if (who && !team.includes(who)) return { error: "Choose someone from the team (or nobody)." };

  let leadId: string | null = null;
  const idIn = get("leadId");
  const refIn = get("leadRef").toUpperCase();
  if (idIn) {
    if (!UUID_RE.test(idIn)) return { error: "That consultation request no longer exists." };
    const found = await db.query<{ id: string }>(`SELECT id FROM leads WHERE id = $1`, [idIn]);
    if (!found[0]) return { error: "That consultation request no longer exists." };
    leadId = found[0].id;
  } else if (refIn) {
    const ref = refIn.startsWith("EDF-") ? refIn : `EDF-${refIn}`;
    const found = await db.query<{ id: string }>(`SELECT id FROM leads WHERE ref = $1`, [ref.slice(0, 20)]);
    if (!found[0]) return { error: `No consultation request has the reference ${ref.slice(0, 20)}.` };
    leadId = found[0].id;
  }

  return { value: { title, details, kind, dueAt, dueAllDay: !dueTime, assignedTo: who || null, leadId } };
}

// ---------- Reads ----------

export async function getTask(db: Db, id: string): Promise<TaskWithLead | null> {
  if (!UUID_RE.test(id)) return null;
  return one(await db.query<TaskWithLead>(`SELECT ${COLS} ${FROM} WHERE t.id = $1`, [id]));
}

export interface TaskFilter {
  who: "me" | "all" | "unassigned";
  me: string;
  done: boolean;
}

/** Open tasks soonest first, or (done) the most recently finished. */
export function listTasks(db: Db, f: TaskFilter): Promise<TaskWithLead[]> {
  const where = [f.done ? `t.done_at IS NOT NULL` : `t.done_at IS NULL`];
  const params: unknown[] = [];
  if (f.who === "me") {
    params.push(f.me);
    where.push(`t.assigned_to = $1`);
  } else if (f.who === "unassigned") {
    where.push(`t.assigned_to IS NULL`);
  }
  const order = f.done ? `ORDER BY t.done_at DESC LIMIT 100` : `${OPEN_ORDER} LIMIT 500`;
  return db.query<TaskWithLead>(`SELECT ${COLS} ${FROM} WHERE ${where.join(" AND ")} ${order}`, params);
}

/** A request's tasks: open ones soonest first, then the done ones (newest first). */
export function tasksForLead(db: Db, leadId: string): Promise<TaskWithLead[]> {
  return db.query<TaskWithLead>(
    `SELECT ${COLS} ${FROM} WHERE t.lead_id = $1
     ORDER BY (t.done_at IS NOT NULL), t.done_at DESC, t.due_at ASC NULLS LAST, t.created_at ASC LIMIT 200`,
    [leadId]
  );
}

/** The next open task of each request in the list (for the "Next follow-up" column). */
export async function nextTaskByLead(db: Db, leadIds: string[]): Promise<Map<string, TaskRow>> {
  const ids = leadIds.filter((id) => UUID_RE.test(id)).slice(0, 200);
  if (!ids.length) return new Map();
  const rows = await db.query<TaskRow>(
    `SELECT DISTINCT ON (lead_id) id, lead_id, title, details, kind, due_at, due_all_day, assigned_to, created_by,
       created_at, updated_at, done_at, done_by
     FROM tasks WHERE done_at IS NULL AND lead_id IN (${ids.map((_, i) => `$${i + 1}`).join(", ")})
     ORDER BY lead_id, due_at ASC NULLS LAST, created_at ASC`,
    ids
  );
  return new Map(rows.map((r) => [r.lead_id as string, r]));
}

export interface TaskCounts {
  mine: number;
  all: number;
  unassigned: number;
  /** Of the given person's open tasks: overdue, and due later today. */
  overdue: number;
  today: number;
}

export async function taskCounts(db: Db, email: string, now: Date): Promise<TaskCounts> {
  const { today, tomorrow } = dayBounds(now);
  const rows = await db.query<{ mine: number; total: number; unassigned: number; overdue: number; due_by_tonight: number }>(
    `SELECT count(*) FILTER (WHERE assigned_to = $1)::int AS mine,
            count(*)::int AS total,
            count(*) FILTER (WHERE assigned_to IS NULL)::int AS unassigned,
            count(*) FILTER (WHERE assigned_to = $1
              AND due_at < CASE WHEN due_all_day THEN $3::timestamptz ELSE $2::timestamptz END)::int AS overdue,
            count(*) FILTER (WHERE assigned_to = $1 AND due_at < $4::timestamptz)::int AS due_by_tonight
     FROM tasks WHERE done_at IS NULL`,
    [email, now.toISOString(), today.toISOString(), tomorrow.toISOString()]
  );
  const r = rows[0];
  if (!r) return { mine: 0, all: 0, unassigned: 0, overdue: 0, today: 0 };
  return { mine: r.mine, all: r.total, unassigned: r.unassigned, overdue: r.overdue, today: r.due_by_tonight - r.overdue };
}

/** Open tasks due by the end of today India time that are assigned to someone (morning reminders). */
export function tasksDueByTonight(db: Db, now: Date): Promise<TaskWithLead[]> {
  return db.query<TaskWithLead>(
    `SELECT ${COLS} ${FROM} WHERE t.done_at IS NULL AND t.assigned_to IS NOT NULL AND t.due_at < $1::timestamptz
     ${OPEN_ORDER} LIMIT 2000`,
    [dayBounds(now).tomorrow.toISOString()]
  );
}

// ---------- Writes ----------

const RETURNING = `RETURNING id, lead_id, title, details, kind, due_at, due_all_day, assigned_to, created_by, created_at,
  updated_at, done_at, done_by`;

export async function createTask(db: Db, input: TaskInput, by: string): Promise<TaskRow> {
  const rows = await db.query<TaskRow>(
    `INSERT INTO tasks (id, lead_id, title, details, kind, due_at, due_all_day, assigned_to, created_by)
     VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7, $8, $9) ${RETURNING}`,
    [uuid(), input.leadId, input.title, input.details, input.kind, input.dueAt?.toISOString() ?? null, input.dueAllDay, input.assignedTo, by]
  );
  return rows[0];
}

export async function updateTask(db: Db, id: string, input: TaskInput): Promise<TaskRow | null> {
  return one(
    await db.query<TaskRow>(
      `UPDATE tasks SET lead_id = $2, title = $3, details = $4, kind = $5, due_at = $6::timestamptz, due_all_day = $7,
         assigned_to = $8, updated_at = now()
       WHERE id = $1 ${RETURNING}`,
      [id, input.leadId, input.title, input.details, input.kind, input.dueAt?.toISOString() ?? null, input.dueAllDay, input.assignedTo]
    )
  );
}

/** Marks a task done (or open again). Null if it doesn't exist or was already in that state. */
export async function setTaskDone(db: Db, id: string, done: boolean, by: string): Promise<TaskRow | null> {
  const rows = done
    ? await db.query<TaskRow>(
        `UPDATE tasks SET done_at = now(), done_by = $2, updated_at = now() WHERE id = $1 AND done_at IS NULL ${RETURNING}`,
        [id, by]
      )
    : await db.query<TaskRow>(
        `UPDATE tasks SET done_at = NULL, done_by = NULL, updated_at = now() WHERE id = $1 AND done_at IS NOT NULL ${RETURNING}`,
        [id]
      );
  return one(rows);
}

export async function deleteTask(db: Db, id: string): Promise<TaskRow | null> {
  return one(await db.query<TaskRow>(`DELETE FROM tasks WHERE id = $1 ${RETURNING}`, [id]));
}

/** Someone lost dashboard access: their open tasks go back to "Unassigned" so nothing is dropped. */
export async function unassignOpenTasks(db: Db, email: string): Promise<void> {
  await db.query(`UPDATE tasks SET assigned_to = NULL, updated_at = now() WHERE assigned_to = $1 AND done_at IS NULL`, [email]);
}
