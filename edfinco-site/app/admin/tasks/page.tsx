import Link from "next/link";
import { after, connection } from "next/server";
import AdminBar from "@/components/AdminBar";
import TaskItem, { TaskDoneFlash, TaskFields } from "@/components/TaskItem";
import { requireStaff } from "@/lib/server/auth";
import { UUID_RE } from "@/lib/server/crypto";
import { getDb } from "@/lib/server/db";
import { leadPicklist } from "@/lib/server/leads";
import { istDate } from "@/lib/server/schedule";
import { assignableStaff, people } from "@/lib/server/staff";
import { BUCKET_LABEL, bucketOf, listTasks, taskCounts, type DueBucket } from "@/lib/server/tasks";
import { maybeTick } from "@/lib/server/tick";
import styles from "../admin.module.css";

const MESSAGES: Record<string, string> = {
  "task-added": "Task added.",
  "task-reopened": "Task reopened.",
  "task-deleted": "Task deleted.",
};

const WHO = [
  { key: "me", label: "My tasks" },
  { key: "all", label: "Everyone" },
  { key: "unassigned", label: "Unassigned" },
] as const;
type Who = (typeof WHO)[number]["key"];

const BUCKETS: DueBucket[] = ["overdue", "today", "tomorrow", "later", "none"];

export default async function TasksPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await connection();
  const staff = await requireStaff();
  const q = await searchParams;
  const str = (k: string) => (typeof q[k] === "string" ? (q[k] as string) : "");
  const who: Who = WHO.find((w) => w.key === str("who"))?.key ?? "me";
  const done = str("view") === "done";

  const db = await getDb();
  const now = new Date();
  const tasks = await listTasks(db, { who, me: staff.email, done });
  const counts = await taskCounts(db, staff.email, now);
  const team = await assignableStaff(db);
  const ppl = await people(db);
  const leads = await leadPicklist(db);
  after(() => maybeTick("tasks visit"));

  const here = `/admin/tasks?${new URLSearchParams({ who, ...(done ? { view: "done" } : {}) })}`;
  const tabCount: Record<Who, number> = { me: counts.mine, all: counts.all, unassigned: counts.unassigned };
  const groups = BUCKETS.map((key) => ({ key, items: tasks.filter((t) => bucketOf(t, now) === key) })).filter((g) => g.items.length);
  const msg = MESSAGES[str("msg")];
  const doneId = str("msg") === "task-done" && UUID_RE.test(str("task")) ? str("task") : "";
  const error = str("error").slice(0, 200);

  return (
    <>
      <AdminBar staff={staff} current="tasks" />
      <main id="main" className={`container ${styles.main}`}>
        <h1 className={styles.pageTitle}>Tasks</h1>
        <p className={styles.lede}>
          Follow-ups and to-dos for the team.{" "}
          {counts.overdue || counts.today ? (
            <>
              You have{" "}
              {counts.overdue > 0 && <strong className={styles.overdueText}>{counts.overdue} overdue</strong>}
              {counts.overdue > 0 && counts.today > 0 && " and "}
              {counts.today > 0 && <strong>{counts.today} due today</strong>}.
            </>
          ) : (
            "Nothing of yours is due today."
          )}{" "}
          Everyone gets a morning email with their overdue and due-today tasks.
        </p>
        {doneId && <TaskDoneFlash taskId={doneId} back={here} />}
        {msg && <p className={styles.flash}>{msg}</p>}
        {error && <p className={styles.flashError}>{error}</p>}

        <nav aria-label="Whose tasks" className={styles.tabs}>
          {WHO.map((w) => (
            <Link
              key={w.key}
              href={`/admin/tasks?${new URLSearchParams({ who: w.key, ...(done ? { view: "done" } : {}) })}`}
              className={styles.tab}
              aria-current={who === w.key ? "page" : undefined}
            >
              {w.label} <span className={styles.tabCount}>{tabCount[w.key]}</span>
            </Link>
          ))}
          <Link href={`/admin/tasks?${new URLSearchParams({ who, ...(done ? {} : { view: "done" }) })}`} className={styles.tabAside}>
            {done ? "← Back to open tasks" : "Show done tasks"}
          </Link>
        </nav>

        <div className={styles.layout2}>
          <div className={styles.stack}>
            {done ? (
              <section className={styles.card} aria-labelledby="done-title">
                <h2 id="done-title" className={styles.groupTitle}>
                  Done recently <span className={styles.tabCount}>{tasks.length}</span>
                </h2>
                {tasks.length ? (
                  <ul className={styles.taskList}>
                    {tasks.map((t) => (
                      <TaskItem key={t.id} task={t} now={now} ppl={ppl} back={here} showAssignee={who !== "me"} />
                    ))}
                  </ul>
                ) : (
                  <p className={styles.muted}>Nothing ticked off yet.</p>
                )}
              </section>
            ) : groups.length === 0 ? (
              <section className={styles.card}>
                <p className={styles.muted} style={{ margin: 0 }}>
                  {who === "me"
                    ? "You're all caught up. Tasks you add for yourself, or that someone gives you, show up here."
                    : who === "unassigned"
                      ? "Every open task has someone on it."
                      : "No open tasks. Add one here, or from the Follow-ups card on a consultation request."}
                </p>
              </section>
            ) : (
              groups.map((g) => (
                <section key={g.key} className={`${styles.card} ${g.key === "overdue" ? styles.groupOverdue : ""}`} aria-labelledby={`group-${g.key}`}>
                  <h2 id={`group-${g.key}`} className={styles.groupTitle}>
                    {BUCKET_LABEL[g.key]} <span className={styles.tabCount}>{g.items.length}</span>
                  </h2>
                  <ul className={styles.taskList}>
                    {g.items.map((t) => (
                      <TaskItem key={t.id} task={t} now={now} ppl={ppl} back={here} showAssignee={who !== "me"} />
                    ))}
                  </ul>
                </section>
              ))
            )}
          </div>

          <aside className={styles.stack} aria-label="Add a task">
            <section className={styles.card} aria-labelledby="add-title">
              <h2 id="add-title" className={styles.cardTitle}>
                Add a task
              </h2>
              <form action="/api/admin/tasks" method="post" className={styles.form}>
                <input type="hidden" name="back" value={here} />
                <TaskFields
                  prefix="new"
                  defaults={{
                    title: "",
                    kind: "todo",
                    dueDate: istDate(now),
                    dueTime: "",
                    assignedTo: who === "unassigned" ? "" : staff.email,
                    leadRef: "",
                    details: "",
                  }}
                  team={team}
                  ppl={ppl}
                  leads={leads}
                />
                <button type="submit" className={`btn btn-primary ${styles.btnSm}`}>
                  Add task
                </button>
              </form>
            </section>
          </aside>
        </div>
      </main>
    </>
  );
}
