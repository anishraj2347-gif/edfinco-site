import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import AdminBar from "@/components/AdminBar";
import TaskItem, { TaskDoneFlash, TaskFields } from "@/components/TaskItem";
import { CONSULTATION_DESTINATIONS, CONSULTATION_STUDY_LEVELS } from "@/lib/content";
import { requireStaff } from "@/lib/server/auth";
import { UUID_RE } from "@/lib/server/crypto";
import { getDb } from "@/lib/server/db";
import { LIMITS, PHONE_PATTERN } from "@/lib/server/lead-validation";
import { getLead, LEAD_STATUS_LABEL, LEAD_STATUSES, notesOf, OPEN_STATUSES, telHref, whatsappNumber } from "@/lib/server/leads";
import { addDays, formatIst, istDate, relative } from "@/lib/server/schedule";
import { assignableStaff, nameOf, people } from "@/lib/server/staff";
import { tasksForLead } from "@/lib/server/tasks";
import styles from "../../admin.module.css";

const MESSAGES: Record<string, string> = {
  edited: "Details saved. The change is in the history below.",
  "edited-complete": "Details saved. Their study plans are filled in, so the request is now complete.",
  unchanged: "Nothing was changed.",
  "task-added": "Follow-up added.",
  "task-reopened": "Follow-up reopened.",
  "task-deleted": "Follow-up deleted.",
  status: "Status updated.",
  assigned: "Assigned to you.",
  "assigned-to": "Assigned. They've been emailed the details.",
  unassigned: "Unassigned.",
  note: "Note added.",
};

export default async function LeadPage({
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
  const lead = await getLead(db, id);
  if (!lead) notFound();
  const notes = await notesOf(db, lead.id);
  const tasks = await tasksForLead(db, lead.id);
  const team = await assignableStaff(db);
  const ppl = await people(db);
  const assignee = lead.assigned_to ? ppl.get(lead.assigned_to) : undefined;
  const q = await searchParams;
  const msg = typeof q.msg === "string" ? MESSAGES[q.msg] : undefined;
  const error = typeof q.error === "string" ? q.error.slice(0, 200) : undefined;
  const now = new Date();
  const wa = whatsappNumber(lead.phone);
  const action = `/api/admin/leads/${lead.id}`;
  const editing = q.edit === "1";
  // Saving the details jumps to #details, so its messages are shown in that card, not at the top.
  const detailsMsg = q.msg === "edited" || q.msg === "edited-complete" || q.msg === "unchanged";
  const detailsError = editing && error;
  // The same for the Follow-ups card (#tasks).
  const tasksMsg = typeof q.msg === "string" && q.msg.startsWith("task-");
  const doneTaskId = q.msg === "task-done" && typeof q.task === "string" && UUID_RE.test(q.task) ? q.task : "";
  const taskError = typeof q.terror === "string" ? q.terror.slice(0, 200) : undefined;
  const openTasks = tasks.filter((t) => !t.done_at);
  const doneTasks = tasks.filter((t) => t.done_at);
  const tasksBack = `/admin/leads/${lead.id}#tasks`;
  const stillOpen = OPEN_STATUSES.includes(lead.status);
  const editHref = `/admin/leads/${lead.id}?edit=1#details`;
  // Keep a saved value that isn't in today's option lists selectable, so saving doesn't lose it.
  const studyLevels = [...CONSULTATION_STUDY_LEVELS, ...(lead.study_level && !CONSULTATION_STUDY_LEVELS.includes(lead.study_level) ? [lead.study_level] : [])];
  const missing = <span className={styles.missing}>Not given yet</span>;

  return (
    <>
      <AdminBar staff={staff} current="leads" />
      <main id="main" className={`container ${styles.main}`}>
        <p className={styles.small}>
          <Link href="/admin/leads">← All consultation requests</Link>
        </p>
        <div className={styles.spread}>
          <h1 className={styles.pageTitle}>{lead.student_name}</h1>
          <span className={`${styles.badge} ${styles[`lead_${lead.status}`] ?? ""}`}>{LEAD_STATUS_LABEL[lead.status]}</span>
        </div>
        <p className={styles.lede}>
          {lead.ref} · received {formatIst(lead.created_at)} ({relative(lead.created_at, now)})
          {lead.first_contacted_at && ` · first contacted ${formatIst(lead.first_contacted_at)}`}
        </p>
        {msg && !detailsMsg && !tasksMsg && <p className={styles.flash}>{msg}</p>}
        {error && !detailsError && <p className={styles.flashError}>{error}</p>}
        {lead.stage === "partial" && (
          <p className={styles.flashWarn}>
            Incomplete request: they gave their contact details and agreed to be contacted, but left before telling us their study
            plans. A friendly call can help them finish, and once you know their plans you can{" "}
            <Link href={editHref}>fill them in yourself</Link>.
          </p>
        )}
        {lead.stage === "started" && (
          <p className={styles.flashWarn}>They&apos;re still filling in the form (started {relative(lead.created_at, now)}).</p>
        )}
        {lead.was_partial && lead.stage === "complete" && (
          <p className={styles.flash}>They left after step 1 at first, then finished the form {lead.completed_at ? formatIst(lead.completed_at) : "later"}.</p>
        )}

        <div className={styles.layout2}>
          <div className={styles.stack}>
            <section className={styles.card} aria-labelledby="contact-title">
              <h2 id="contact-title" className={styles.cardTitle}>
                Get in touch
              </h2>
              <div className={styles.row}>
                <a href={telHref(lead.phone)} className={`btn btn-primary ${styles.btnSm}`}>
                  Call {lead.phone}
                </a>
                {wa && (
                  <a href={`https://wa.me/${wa}`} target="_blank" rel="noopener noreferrer" className={`btn ${styles.btnGhost} ${styles.btnSm}`}>
                    WhatsApp
                  </a>
                )}
                <a
                  href={`mailto:${lead.email}?subject=${encodeURIComponent(`Your EdFinco consultation (${lead.ref})`)}`}
                  className={`btn ${styles.btnGhost} ${styles.btnSm}`}
                >
                  Email
                </a>
              </div>
              {lead.status === "new" && (
                <form action={action} method="post" style={{ marginTop: 14 }}>
                  <input type="hidden" name="action" value="contacted" />
                  <button type="submit" className={`btn btn-primary ${styles.btnSm}`}>
                    I&apos;ve contacted them: mark as Contacted
                  </button>
                </form>
              )}
            </section>

            <section id="tasks" className={styles.card} aria-labelledby="tasks-title">
              <div className={styles.spread} style={{ marginBottom: 12 }}>
                <h2 id="tasks-title" className={styles.cardTitle} style={{ margin: 0 }}>
                  Follow-ups
                </h2>
                <span className={styles.small}>
                  {openTasks.length ? `${openTasks.length} open` : stillOpen ? "No next step planned" : "None open"}
                </span>
              </div>
              {doneTaskId && <TaskDoneFlash taskId={doneTaskId} back={tasksBack} />}
              {tasksMsg && msg && <p className={styles.flash}>{msg}</p>}
              {taskError && (
                <p className={styles.flashError} role="alert">
                  {taskError}
                </p>
              )}
              {openTasks.length > 0 && (
                <ul className={styles.taskList}>
                  {openTasks.map((t) => (
                    <TaskItem key={t.id} task={t} now={now} ppl={ppl} back={tasksBack} showLead={false} />
                  ))}
                </ul>
              )}
              <details className={styles.disclosure} open={openTasks.length === 0 || Boolean(taskError)}>
                <summary>Add a follow-up</summary>
                <form action="/api/admin/tasks" method="post" className={styles.form} style={{ marginTop: 12 }}>
                  <input type="hidden" name="leadId" value={lead.id} />
                  <input type="hidden" name="back" value={tasksBack} />
                  <TaskFields
                    prefix="followup"
                    defaults={{
                      title: "",
                      kind: "call",
                      dueDate: istDate(addDays(now, 1)),
                      dueTime: "",
                      assignedTo: lead.assigned_to ?? staff.email,
                      leadRef: "",
                      details: "",
                    }}
                    team={team}
                    ppl={ppl}
                    showLead={false}
                  />
                  <button type="submit" className={`btn btn-primary ${styles.btnSm}`}>
                    Add follow-up
                  </button>
                </form>
              </details>
              {doneTasks.length > 0 && (
                <details className={styles.disclosure}>
                  <summary>
                    {doneTasks.length} done
                  </summary>
                  <ul className={styles.taskList} style={{ marginTop: 8 }}>
                    {doneTasks.map((t) => (
                      <TaskItem key={t.id} task={t} now={now} ppl={ppl} back={tasksBack} showLead={false} />
                    ))}
                  </ul>
                </details>
              )}
            </section>

            <section id="details" className={styles.card} aria-labelledby="details-title">
              <div className={styles.spread} style={{ marginBottom: 12 }}>
                <h2 id="details-title" className={styles.cardTitle} style={{ margin: 0 }}>
                  {editing ? "Edit details" : "Student details"}
                </h2>
                {!editing && (
                  <Link href={editHref} className={`btn ${styles.btnGhost} ${styles.btnSm}`}>
                    Edit details
                  </Link>
                )}
              </div>
              {msg && detailsMsg && (
                <p className={styles.flash} role="status">
                  {msg}
                </p>
              )}
              {detailsError && (
                <p className={styles.flashError} role="alert">
                  {error}
                </p>
              )}
              {editing ? (
                <form action={action} method="post" className={styles.form}>
                  <input type="hidden" name="action" value="edit" />
                  <p className={styles.small} style={{ margin: 0 }}>
                    Fix anything they typed wrong or fill in what they left out. The old values are kept in the history below.
                    {lead.stage === "started" && " They're still filling in the form, so what they send next may replace your changes."}
                  </p>
                  <div className={styles.inline}>
                    <div className={styles.field}>
                      <label htmlFor="studentName" className={styles.label}>
                        Name
                      </label>
                      <input id="studentName" name="studentName" type="text" required maxLength={LIMITS.name} defaultValue={lead.student_name} className={styles.input} autoComplete="off" />
                    </div>
                    <div className={styles.field}>
                      <label htmlFor="email" className={styles.label}>
                        Email
                      </label>
                      <input id="email" name="email" type="email" required maxLength={LIMITS.email} defaultValue={lead.email} className={styles.input} autoComplete="off" />
                    </div>
                    <div className={styles.field}>
                      <label htmlFor="phone" className={styles.label}>
                        Phone
                      </label>
                      <input
                        id="phone"
                        name="phone"
                        type="tel"
                        required
                        maxLength={LIMITS.phone}
                        pattern={PHONE_PATTERN}
                        title="6 to 20 digits; spaces, +, - and brackets are fine"
                        defaultValue={lead.phone}
                        className={styles.input}
                        autoComplete="off"
                      />
                    </div>
                  </div>
                  <div className={styles.inline}>
                    <div className={styles.field}>
                      <label htmlFor="destination" className={styles.label}>
                        Destination
                      </label>
                      <input
                        id="destination"
                        name="destination"
                        type="text"
                        list="destination-options"
                        maxLength={LIMITS.destination}
                        defaultValue={lead.destination}
                        placeholder="Pick or type a country"
                        className={styles.input}
                        autoComplete="off"
                      />
                      <datalist id="destination-options">
                        {CONSULTATION_DESTINATIONS.map((d) => (
                          <option key={d} value={d} />
                        ))}
                      </datalist>
                    </div>
                    <div className={styles.field}>
                      <label htmlFor="studyLevel" className={styles.label}>
                        Study level
                      </label>
                      <select id="studyLevel" name="studyLevel" defaultValue={lead.study_level} className={styles.input}>
                        <option value="">Not given yet</option>
                        {studyLevels.map((s) => (
                          <option key={s} value={s}>
                            {s}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className={styles.field}>
                      <label htmlFor="intake" className={styles.label}>
                        Intake
                      </label>
                      <input id="intake" name="intake" type="text" maxLength={LIMITS.intake} defaultValue={lead.intake} placeholder="e.g. Fall 2026" className={styles.input} autoComplete="off" />
                    </div>
                  </div>
                  <div className={styles.field}>
                    <label htmlFor="coBorrower" className={styles.label}>
                      Co-borrower
                    </label>
                    <input
                      id="coBorrower"
                      name="coBorrower"
                      type="text"
                      maxLength={LIMITS.coBorrower}
                      defaultValue={lead.co_borrower}
                      placeholder="e.g. Parent, sibling, relative"
                      className={styles.input}
                      autoComplete="off"
                    />
                  </div>
                  <div className={styles.field}>
                    <label htmlFor="message" className={styles.label}>
                      Message
                    </label>
                    <textarea id="message" name="message" maxLength={LIMITS.message} defaultValue={lead.message} className={styles.textarea} />
                  </div>
                  <div className={styles.row}>
                    <button type="submit" className={`btn btn-primary ${styles.btnSm}`}>
                      Save changes
                    </button>
                    <Link href={`/admin/leads/${lead.id}#details`} className={`btn ${styles.btnGhost} ${styles.btnSm}`}>
                      Cancel
                    </Link>
                  </div>
                </form>
              ) : (
                <>
                  <dl className={styles.kv}>
                    <dt>Name</dt>
                    <dd>{lead.student_name}</dd>
                    <dt>Email</dt>
                    <dd>{lead.email}</dd>
                    <dt>Phone</dt>
                    <dd>{lead.phone}</dd>
                    <dt>Destination</dt>
                    <dd>{lead.destination || missing}</dd>
                    <dt>Study level</dt>
                    <dd>{lead.study_level || missing}</dd>
                    <dt>Intake</dt>
                    <dd>{lead.intake || missing}</dd>
                    <dt>Co-borrower</dt>
                    <dd>{lead.co_borrower || "-"}</dd>
                  </dl>
                  {lead.message && (
                    <>
                      <p className={styles.label} style={{ marginTop: 14 }}>
                        Message
                      </p>
                      <p className={styles.feedbackQuote}>{lead.message}</p>
                    </>
                  )}
                </>
              )}
              <p className={styles.small} style={{ marginTop: 14 }}>
                Consent: &ldquo;{lead.consent_text}&rdquo; ({formatIst(lead.consent_at)}).{" "}
                {lead.confirmation_sent_at ? "Confirmation email sent." : "No confirmation email was sent."}
              </p>
            </section>

            <section id="notes" className={styles.card} aria-labelledby="notes-title">
              <h2 id="notes-title" className={styles.cardTitle}>
                Notes &amp; history
              </h2>
              <form action={action} method="post" className={styles.form}>
                <input type="hidden" name="action" value="note" />
                <label htmlFor="body" className="sr-only">
                  Add a note
                </label>
                <textarea
                  id="body"
                  name="body"
                  required
                  maxLength={4000}
                  className={styles.textarea}
                  placeholder="e.g. Spoke to the student and their father. Sending the document checklist; call back Friday."
                />
                <button type="submit" className={`btn ${styles.btnGhost} ${styles.btnSm}`}>
                  Add note
                </button>
              </form>
              <ol className={styles.timeline}>
                {notes.map((n) => (
                  <li key={n.id} className={styles[`tl_${n.kind}`] ?? ""}>
                    <div className={styles.small}>
                      <strong>{n.author}</strong> · {formatIst(n.at)}
                    </div>
                    <p className={styles.tlBody}>{n.body}</p>
                  </li>
                ))}
                <li className={styles.tl_system}>
                  <div className={styles.small}>
                    <strong>website</strong> · {formatIst(lead.created_at)}
                  </div>
                  <p className={styles.tlBody}>Request received from the consultation form.</p>
                </li>
              </ol>
            </section>
          </div>

          <aside className={`${styles.stack} ${styles.actions}`} aria-label="Manage">
            <section className={styles.card}>
              <h2 className={styles.cardTitle}>Status</h2>
              <form action={action} method="post" className={styles.form}>
                <input type="hidden" name="action" value="status" />
                <label htmlFor="status" className="sr-only">
                  Status
                </label>
                <select id="status" name="status" defaultValue={lead.status} className={styles.input}>
                  {LEAD_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {LEAD_STATUS_LABEL[s]}
                    </option>
                  ))}
                </select>
                <button type="submit" className={`btn btn-primary ${styles.btnSm}`}>
                  Save status
                </button>
              </form>
            </section>

            <section className={styles.card}>
              <h2 className={styles.cardTitle}>Assigned to</h2>
              {lead.assigned_to ? (
                <div className={styles.stack} style={{ gap: 2, marginBottom: 12 }}>
                  <strong>{nameOf(assignee, lead.assigned_to)}</strong>
                  {assignee?.phone && (
                    <a href={telHref(assignee.phone)} className={styles.small}>
                      {assignee.phone}
                    </a>
                  )}
                  <span className={styles.small}>{lead.assigned_to}</span>
                </div>
              ) : (
                <p className={styles.muted}>Nobody yet</p>
              )}
              <form action={action} method="post" className={styles.form} style={{ marginBottom: 10 }}>
                <input type="hidden" name="action" value="assign" />
                <label htmlFor="to" className="sr-only">
                  Assign to
                </label>
                <select id="to" name="to" defaultValue={lead.assigned_to ?? ""} className={styles.input} required>
                  <option value="" disabled>
                    Choose someone
                  </option>
                  {team.map((e) => (
                    <option key={e} value={e}>
                      {nameOf(ppl.get(e), e)}
                      {ppl.get(e)?.name ? ` (${e})` : ""}
                    </option>
                  ))}
                </select>
                <button type="submit" className={`btn btn-primary ${styles.btnSm}`}>
                  Assign and email them
                </button>
              </form>
              <form action={action} method="post" className={styles.row}>
                {lead.assigned_to !== staff.email && (
                  <button type="submit" name="action" value="assign-me" className={`btn ${styles.btnGhost} ${styles.btnSm}`}>
                    Assign to me
                  </button>
                )}
                {lead.assigned_to && (
                  <button type="submit" name="action" value="unassign" className={`btn ${styles.btnGhost} ${styles.btnSm}`}>
                    Unassign
                  </button>
                )}
              </form>
            </section>

            {staff.role === "admin" && (
              <section className={styles.card}>
                <h2 className={styles.cardTitle}>Delete</h2>
                <form action={action} method="post" className={styles.form}>
                  <input type="hidden" name="action" value="delete" />
                  <label className={styles.checkLabel}>
                    <input type="checkbox" name="confirm" value="yes" required /> Permanently delete this request, its notes and its follow-ups (for
                    example, when the student asks for their data to be erased)
                  </label>
                  <button type="submit" className={`btn ${styles.btnDanger} ${styles.btnSm}`}>
                    Delete request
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
