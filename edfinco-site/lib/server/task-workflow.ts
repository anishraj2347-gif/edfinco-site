// Task actions that touch more than the tasks table: the linked request's history, the email to
// the person a task is given to, and the morning reminder of what's overdue / due today.
import type { Db } from "./db";
import { audit } from "./audit";
import { sendEmail } from "./email";
import { addNote } from "./leads";
import { istDate } from "./schedule";
import { nameOf, personFor, people, staffFor } from "./staff";
import {
  createTask,
  deleteTask,
  formatDue,
  getTask,
  isOverdue,
  setTaskDone,
  TASK_KIND_LABEL,
  tasksDueByTonight,
  updateTask,
  type TaskInput,
  type TaskRow,
  type TaskWithLead,
} from "./tasks";
import { taskAssignedEmail, taskDigestEmail } from "./team-emails";

async function who(db: Db, email: string | null): Promise<string> {
  if (!email) return "nobody";
  return nameOf((await people(db)).get(email), email);
}

/** One line for the request's history, e.g. "Call back about documents (Call, due Tomorrow, for Priya)". */
async function describe(db: Db, t: TaskRow, now: Date): Promise<string> {
  const bits = [TASK_KIND_LABEL[t.kind] ?? "Task", t.due_at ? `due ${formatDue(t, now)}` : "", t.assigned_to ? `for ${await who(db, t.assigned_to)}` : ""];
  return `${t.title} (${bits.filter(Boolean).join(", ")})`;
}

export async function addTask(db: Db, input: TaskInput, by: string): Promise<TaskRow> {
  const task = await createTask(db, input, by);
  if (task.lead_id) await addNote(db, task.lead_id, by, "task", `Task added: ${await describe(db, task, new Date())}`);
  return task;
}

export async function editTask(db: Db, before: TaskRow, input: TaskInput, by: string): Promise<TaskRow | null> {
  const task = await updateTask(db, before.id, input);
  if (!task) return null;
  const now = new Date();
  const changed = [
    before.title !== task.title && "title",
    before.kind !== task.kind && "type",
    (before.due_at?.getTime() ?? null) !== (task.due_at?.getTime() ?? null) || before.due_all_day !== task.due_all_day
      ? `due date (now ${task.due_at ? formatDue(task, now) : "none"})`
      : "",
    before.assigned_to !== task.assigned_to && `assignee (now ${await who(db, task.assigned_to)})`,
    before.details !== task.details && "notes",
  ].filter(Boolean);
  if (changed.length && task.lead_id) {
    await addNote(db, task.lead_id, by, "task", `Task changed: ${task.title} (${changed.join(", ")})`);
  }
  // Moved to another request (or unlinked): say so on the one it left.
  if (before.lead_id && before.lead_id !== task.lead_id) {
    await addNote(db, before.lead_id, by, "task", `Task moved off this request: ${before.title}`);
  }
  if (task.lead_id && before.lead_id !== task.lead_id) {
    await addNote(db, task.lead_id, by, "task", `Task linked to this request: ${await describe(db, task, now)}`);
  }
  return task;
}

export async function finishTask(db: Db, id: string, done: boolean, by: string): Promise<TaskRow | null> {
  const task = await setTaskDone(db, id, done, by);
  if (task?.lead_id) await addNote(db, task.lead_id, by, "task", `${done ? "Task done" : "Task reopened"}: ${task.title}`);
  return task;
}

export async function removeTask(db: Db, id: string, by: string): Promise<TaskRow | null> {
  const task = await deleteTask(db, id);
  if (!task) return null;
  if (task.lead_id) await addNote(db, task.lead_id, by, "task", `Task deleted: ${task.title}`);
  await audit(db, by, "task_deleted", null, { task: task.id, title: task.title.slice(0, 100) });
  return task;
}

/** Email the person a task was given to, unless they gave it to themselves (or have no access). */
export async function notifyTaskAssignee(db: Db, taskId: string, by: string): Promise<void> {
  const task = await getTask(db, taskId);
  if (!task?.assigned_to || task.assigned_to === by || task.done_at) return;
  if (!(await staffFor(db, task.assigned_to))) return;
  const assignee = await personFor(db, task.assigned_to);
  const byName = nameOf(await personFor(db, by), by);
  await sendEmail({ to: [task.assigned_to], ...taskAssignedEmail(task, assignee, byName, new Date()) });
}

/**
 * Once per India-time day (the first scheduler run from 9 am): email each person their overdue
 * tasks and the ones due today. The day is claimed in the database first, so it never sends twice.
 * Returns how many people were emailed.
 */
export async function sendTaskDigests(db: Db, now: Date): Promise<number> {
  const claimed = await db.query(
    `INSERT INTO meta (key, value) VALUES ('task_digest_date', $1)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value WHERE meta.value <> EXCLUDED.value
     RETURNING key`,
    [istDate(now)]
  );
  if (!claimed.length) return 0;

  const byPerson = new Map<string, TaskWithLead[]>();
  for (const t of await tasksDueByTonight(db, now)) {
    const list = byPerson.get(t.assigned_to as string) ?? [];
    list.push(t);
    byPerson.set(t.assigned_to as string, list);
  }
  let sent = 0;
  for (const [email, list] of byPerson) {
    if (!(await staffFor(db, email))) continue;
    const overdue = list.filter((t) => isOverdue(t, now));
    const today = list.filter((t) => !isOverdue(t, now));
    const res = await sendEmail({ to: [email], ...taskDigestEmail(await personFor(db, email), overdue, today, now) });
    if (res.ok) sent++;
  }
  if (sent) await audit(db, "system", "task_reminders_sent", null, { people: sent });
  return sent;
}
