import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import AdminBar from "@/components/AdminBar";
import { TaskFields } from "@/components/TaskItem";
import { requireStaff } from "@/lib/server/auth";
import { getDb } from "@/lib/server/db";
import { leadPicklist, telHref, whatsappNumber } from "@/lib/server/leads";
import { formatIst, istDate, istHHMM, relative } from "@/lib/server/schedule";
import { assignableStaff, nameOf, people } from "@/lib/server/staff";
import { formatDue, getTask, isOverdue, TASK_KIND_LABEL } from "@/lib/server/tasks";
import styles from "../../admin.module.css";

const MESSAGES: Record<string, string> = {
  saved: "Task saved.",
  "task-done": "Task marked done.",
  "task-reopened": "Task reopened.",
};

export default async function TaskPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await connection();
  const staff = await requireStaff();
  const { id } = await params;
  const db = await getDb();
  const task = await getTask(db, id);
  if (!task) notFound();
  const team = await assignableStaff(db);
  if (task.assigned_to && !team.includes(task.assigned_to)) team.push(task.assigned_to);
  const ppl = await people(db);
  const leads = await leadPicklist(db);
  const q = await searchParams;
  const msg = typeof q.msg === "string" ? MESSAGES[q.msg] : undefined;
  const error = typeof q.error === "string" ? q.error.slice(0, 200) : undefined;
  const now = new Date();
  const overdue = isOverdue(task, now);
  const action = `/api/admin/tasks/${task.id}`;
  const own = `/admin/tasks/${task.id}`;
  const canDelete = staff.role === "admin" || staff.email === task.created_by;
  const wa = task.lead_phone ? whatsappNumber(task.lead_phone) : null;
  const person = (e: string | null) => (e ? nameOf(ppl.get(e), e) : "nobody");

  return (
    <>
      <AdminBar staff={staff} current="tasks" />
      <main id="main" className={`container ${styles.main}`}>
        <p className={styles.small}>
          <Link href="/admin/tasks">← All tasks</Link>
          {task.lead_id && (
            <>
              {" · "}
              <Link href={`/admin/leads/${task.lead_id}#tasks`}>
                {task.lead_name} ({task.lead_ref})
              </Link>
            </>
          )}
        </p>
        <div className={styles.spread}>
          <h1 className={styles.pageTitle}>{task.title}</h1>
          <span className={`${styles.badge} ${task.done_at ? "" : overdue ? styles.badge_failed : styles.badge_pending_review}`}>
            {task.done_at ? "Done" : overdue ? "Overdue" : "Open"}
          </span>
        </div>
        <p className={styles.lede}>
          {TASK_KIND_LABEL[task.kind] ?? "Task"} · {task.due_at ? `due ${formatDue(task, now)}` : "no due date"} · for {person(task.assigned_to)} ·
          added by {person(task.created_by)} {relative(task.created_at, now)}
        </p>
        {msg && <p className={styles.flash}>{msg}</p>}
        {error && <p className={styles.flashError}>{error}</p>}

        <div className={styles.layout2}>
          <section className={styles.card} aria-labelledby="edit-title">
            <h2 id="edit-title" className={styles.cardTitle}>
              Edit task
            </h2>
            <form action={action} method="post" className={styles.form}>
              <input type="hidden" name="action" value="edit" />
              <TaskFields
                prefix="task"
                defaults={{
                  title: task.title,
                  kind: task.kind,
                  dueDate: task.due_at ? istDate(task.due_at) : "",
                  dueTime: task.due_at && !task.due_all_day ? istHHMM(task.due_at) : "",
                  assignedTo: task.assigned_to ?? "",
                  leadRef: task.lead_ref ?? "",
                  details: task.details,
                }}
                team={team}
                ppl={ppl}
                leads={leads}
              />
              <p className={styles.small} style={{ margin: 0 }}>
                Clear the reference to unlink it from the request. Clear the date if there&apos;s no deadline.
              </p>
              <button type="submit" className={`btn btn-primary ${styles.btnSm}`}>
                Save changes
              </button>
            </form>
          </section>

          <aside className={`${styles.stack} ${styles.actions}`} aria-label="Manage">
            <section className={styles.card}>
              <h2 className={styles.cardTitle}>{task.done_at ? "Done" : "To do"}</h2>
              <p className={styles.muted} style={{ marginTop: 0 }}>
                {task.done_at
                  ? `Ticked off ${formatIst(task.done_at)} by ${person(task.done_by)}.`
                  : task.due_at
                    ? `${overdue ? "Was due" : "Due"} ${formatDue(task, now)}.`
                    : "No due date."}
              </p>
              <form action={action} method="post">
                <input type="hidden" name="action" value={task.done_at ? "reopen" : "done"} />
                <input type="hidden" name="back" value={own} />
                <button type="submit" className={`btn ${task.done_at ? styles.btnGhost : "btn-primary"} ${styles.btnSm}`}>
                  {task.done_at ? "Reopen task" : "Mark as done"}
                </button>
              </form>
            </section>

            {task.lead_id && (
              <section className={styles.card}>
                <h2 className={styles.cardTitle}>{task.lead_name}</h2>
                <p className={styles.small} style={{ marginTop: 0 }}>
                  {task.lead_ref}
                </p>
                <div className={styles.row}>
                  {task.lead_phone && (
                    <a href={telHref(task.lead_phone)} className={`btn btn-primary ${styles.btnSm}`}>
                      Call
                    </a>
                  )}
                  {wa && (
                    <a href={`https://wa.me/${wa}`} target="_blank" rel="noopener noreferrer" className={`btn ${styles.btnGhost} ${styles.btnSm}`}>
                      WhatsApp
                    </a>
                  )}
                  {task.lead_email && (
                    <a href={`mailto:${task.lead_email}`} className={`btn ${styles.btnGhost} ${styles.btnSm}`}>
                      Email
                    </a>
                  )}
                </div>
                <p style={{ marginTop: 12, marginBottom: 0 }}>
                  <Link href={`/admin/leads/${task.lead_id}`}>Open the request</Link>
                </p>
              </section>
            )}

            {canDelete && (
              <section className={styles.card}>
                <h2 className={styles.cardTitle}>Delete</h2>
                <form action={action} method="post" className={styles.form}>
                  <input type="hidden" name="action" value="delete" />
                  <label className={styles.checkLabel}>
                    <input type="checkbox" name="confirm" value="yes" required /> Delete this task for good
                    {task.lead_id ? " (the request's history keeps a note that it was deleted)" : ""}
                  </label>
                  <button type="submit" className={`btn ${styles.btnDanger} ${styles.btnSm}`}>
                    Delete task
                  </button>
                </form>
              </section>
            )}
          </aside>
        </div>
      </main>
    </>
  );
}
