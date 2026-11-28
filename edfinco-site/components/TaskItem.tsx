// Task pieces shared by /admin/tasks, a task's own page and a request's Follow-ups card (server
// components: every action is a plain same-origin form POST, so nothing needs client JavaScript).
import Link from "next/link";
import { IconCheck, IconClock } from "@/components/Icons";
import { telHref, whatsappNumber } from "@/lib/server/leads";
import { relative } from "@/lib/server/schedule";
import { nameOf, type Person } from "@/lib/server/staff";
import { bucketOf, formatDue, TASK_KIND_LABEL, TASK_KINDS, TASK_LIMITS, type TaskWithLead } from "@/lib/server/tasks";
import styles from "@/app/admin/admin.module.css";

/** The quick action a task's type suggests, for a task linked to a request. */
function QuickAction({ t }: { t: TaskWithLead }) {
  if (t.done_at || !t.lead_id) return null;
  if (t.kind === "call" && t.lead_phone) {
    return (
      <a href={telHref(t.lead_phone)} className={styles.taskAction}>
        Call {t.lead_phone}
      </a>
    );
  }
  const wa = t.kind === "whatsapp" && t.lead_phone ? whatsappNumber(t.lead_phone) : null;
  if (wa) {
    return (
      <a href={`https://wa.me/${wa}`} target="_blank" rel="noopener noreferrer" className={styles.taskAction}>
        WhatsApp
      </a>
    );
  }
  if (t.kind === "email" && t.lead_email) {
    return (
      <a href={`mailto:${t.lead_email}`} className={styles.taskAction}>
        Email {t.lead_email}
      </a>
    );
  }
  return null;
}

export default function TaskItem({
  task: t,
  now,
  ppl,
  back,
  showLead = true,
  showAssignee = true,
}: {
  task: TaskWithLead;
  now: Date;
  ppl: Map<string, Person>;
  /** The page to come back to after ticking it off. */
  back: string;
  showLead?: boolean;
  showAssignee?: boolean;
}) {
  const bucket = t.done_at ? null : bucketOf(t, now);
  const dueClass = bucket === "overdue" ? styles.dueOverdue : bucket === "today" ? styles.dueToday : styles.due;
  const rowClass = [styles.taskRow, bucket === "overdue" ? styles.taskRowOverdue : "", t.done_at ? styles.taskRowDone : ""].join(" ");
  return (
    <li className={rowClass}>
      <form action={`/api/admin/tasks/${t.id}`} method="post">
        <input type="hidden" name="action" value={t.done_at ? "reopen" : "done"} />
        <input type="hidden" name="back" value={back} />
        <button
          type="submit"
          className={styles.taskCheck}
          title={t.done_at ? "Done: click to reopen" : "Mark as done"}
          aria-label={t.done_at ? `Reopen task: ${t.title}` : `Mark as done: ${t.title}`}
        >
          <IconCheck width={14} height={14} strokeWidth={3} />
        </button>
      </form>
      <div className={styles.taskBody}>
        <div className={styles.taskTop}>
          <span className={`${styles.kind} ${styles[`kind_${t.kind}`] ?? ""}`}>{TASK_KIND_LABEL[t.kind] ?? "Task"}</span>
          <Link href={`/admin/tasks/${t.id}`} className={styles.taskTitle}>
            {t.title}
          </Link>
        </div>
        {t.details && <p className={styles.taskDetails}>{t.details.length > 160 ? `${t.details.slice(0, 160)}…` : t.details}</p>}
        <div className={styles.taskMeta}>
          {t.done_at ? (
            <span>
              Done {relative(t.done_at, now)}
              {t.done_by ? ` by ${nameOf(ppl.get(t.done_by), t.done_by)}` : ""}
            </span>
          ) : (
            t.due_at && (
              <span className={dueClass}>
                <IconClock width={13} height={13} />
                {bucket === "overdue" ? "Overdue · " : ""}
                {formatDue(t, now)}
              </span>
            )
          )}
          {showLead && t.lead_id && (
            <Link href={`/admin/leads/${t.lead_id}`}>
              {t.lead_name} · {t.lead_ref}
            </Link>
          )}
          {showAssignee && <span>{t.assigned_to ? nameOf(ppl.get(t.assigned_to), t.assigned_to) : "Unassigned"}</span>}
          <QuickAction t={t} />
        </div>
      </div>
    </li>
  );
}

/** "Task marked done." with an Undo button (reopens it). */
export function TaskDoneFlash({ taskId, back }: { taskId: string; back: string }) {
  return (
    <div className={`${styles.flash} ${styles.flashRow}`} role="status">
      <span>Task marked done.</span>
      <form action={`/api/admin/tasks/${taskId}`} method="post">
        <input type="hidden" name="action" value="reopen" />
        <input type="hidden" name="back" value={back} />
        <button type="submit" className={styles.undoBtn}>
          Undo
        </button>
      </form>
    </div>
  );
}

export interface TaskDefaults {
  title: string;
  kind: string;
  dueDate: string;
  dueTime: string;
  assignedTo: string;
  leadRef: string;
  details: string;
}

/** The add / edit task inputs (the surrounding form supplies the action and hidden fields). */
export function TaskFields({
  prefix,
  defaults: d,
  team,
  ppl,
  leads,
  showLead = true,
  showDetails = true,
}: {
  /** Keeps element ids unique when a page has more than one task form. */
  prefix: string;
  defaults: TaskDefaults;
  team: string[];
  ppl: Map<string, Person>;
  /** Requests to suggest in the reference box. */
  leads?: { id: string; ref: string; student_name: string }[];
  showLead?: boolean;
  showDetails?: boolean;
}) {
  const id = (k: string) => `${prefix}-${k}`;
  return (
    <>
      <div className={styles.field}>
        <label htmlFor={id("title")} className={styles.label}>
          What needs doing
        </label>
        <input
          id={id("title")}
          name="title"
          type="text"
          required
          maxLength={TASK_LIMITS.title}
          defaultValue={d.title}
          placeholder="e.g. Call back about the document checklist"
          className={styles.input}
          autoComplete="off"
        />
      </div>
      <div className={styles.inline}>
        <div className={styles.field}>
          <label htmlFor={id("kind")} className={styles.label}>
            Type
          </label>
          <select id={id("kind")} name="kind" defaultValue={d.kind} className={styles.input}>
            {TASK_KINDS.map((k) => (
              <option key={k} value={k}>
                {TASK_KIND_LABEL[k]}
              </option>
            ))}
          </select>
        </div>
        <div className={styles.field}>
          <label htmlFor={id("dueDate")} className={styles.label}>
            Due
          </label>
          <input id={id("dueDate")} name="dueDate" type="date" defaultValue={d.dueDate} className={styles.input} />
        </div>
        <div className={styles.field}>
          <label htmlFor={id("dueTime")} className={styles.label}>
            Time <span className={styles.small}>(optional)</span>
          </label>
          <input id={id("dueTime")} name="dueTime" type="time" defaultValue={d.dueTime} className={styles.input} />
        </div>
      </div>
      <div className={styles.inline}>
        <div className={styles.field}>
          <label htmlFor={id("assignedTo")} className={styles.label}>
            For
          </label>
          <select id={id("assignedTo")} name="assignedTo" defaultValue={d.assignedTo} className={styles.input}>
            <option value="">Nobody yet (unassigned)</option>
            {team.map((e) => (
              <option key={e} value={e}>
                {nameOf(ppl.get(e), e)}
              </option>
            ))}
          </select>
        </div>
        {showLead && (
          <div className={styles.field}>
            <label htmlFor={id("leadRef")} className={styles.label}>
              Consultation request <span className={styles.small}>(optional)</span>
            </label>
            <input
              id={id("leadRef")}
              name="leadRef"
              type="text"
              list={leads?.length ? id("leads") : undefined}
              maxLength={20}
              defaultValue={d.leadRef}
              placeholder="Reference, e.g. EDF-7K3M9Q"
              className={styles.input}
              autoComplete="off"
            />
            {leads && leads.length > 0 && (
              <datalist id={id("leads")}>
                {leads.map((l) => (
                  <option key={l.id} value={l.ref}>
                    {l.student_name}
                  </option>
                ))}
              </datalist>
            )}
          </div>
        )}
      </div>
      {showDetails && (
        <div className={styles.field}>
          <label htmlFor={id("details")} className={styles.label}>
            Notes <span className={styles.small}>(optional)</span>
          </label>
          <textarea
            id={id("details")}
            name="details"
            maxLength={TASK_LIMITS.details}
            defaultValue={d.details}
            className={`${styles.textarea} ${styles.textareaSm}`}
          />
        </div>
      )}
    </>
  );
}
