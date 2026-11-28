import Link from "next/link";
import { headers } from "next/headers";
import { connection } from "next/server";
import AdminBar from "@/components/AdminBar";
import CopyButton from "@/components/CopyButton";
import { requireAdmin } from "@/lib/server/auth";
import { config } from "@/lib/server/config";
import { getDb } from "@/lib/server/db";
import { devWorkerCommand, LOCAL_ORIGIN_RE } from "@/lib/server/dev-writer";
import { devQueueSize, jobStats, MAX_ATTEMPTS, recentJobs, STUCK_AFTER_MIN, type JobActivity } from "@/lib/server/jobs";
import { routinePrompt } from "@/lib/server/routine-prompt";
import { formatIst, relative } from "@/lib/server/schedule";
import { writerStatus } from "@/lib/server/writer-connection";
import styles from "../admin.module.css";

const MESSAGES: Record<string, string> = {
  saved: "Connected. Press \"Send a test run\" to check it end to end.",
  disconnected: "Disconnected. No new drafts will be written until a writer is connected again.",
  tested: "Claude accepted the test run. You'll see a short run in your Claude routines list that replies \"Connection test received.\"",
};

/** How a job reads in the Recent runs table. */
function jobState(j: JobActivity, now: Date, localWriter: boolean): { label: string; badge: string; note?: string } {
  switch (j.status) {
    case "done":
      return { label: "Delivered", badge: "" };
    case "failed":
      return { label: "Failed", badge: styles.badge_failed };
    case "cancelled":
      return { label: "Replaced", badge: styles.badge_rejected, note: "A newer request for this post took over." };
    case "queued":
      return { label: j.attempts ? "Waiting to retry" : "Waiting to start", badge: styles.badge_pending_review };
    case "fired": {
      const stuck = j.fired_at ? now.getTime() - j.fired_at.getTime() > STUCK_AFTER_MIN * 60_000 : false;
      return {
        label: localWriter ? "Waiting for the local test writer" : "Writing",
        badge: styles.badge_writing,
        note: stuck ? "No result yet, so the scheduler will start it again." : undefined,
      };
    }
  }
}

// The AI writer is a Claude Code routine in the owner's own Claude account, on their Claude Pro
// plan. Anthropic doesn't allow other websites to offer a claude.ai sign-in, so the owner signs in
// on claude.ai, creates the routine there, and connects it here with its API trigger.
export default async function WriterPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await connection();
  const admin = await requireAdmin();
  const q = await searchParams;
  const db = await getDb();
  const status = await writerStatus(db);
  const jobs = await recentJobs(db, 15);
  const stats = await jobStats(db);
  const now = new Date();
  const host = new URL(config.appUrl).host;
  const prompt = routinePrompt(config.appUrl);
  const msg = typeof q.msg === "string" ? MESSAGES[q.msg] : undefined;
  const devRun = typeof q.devrun === "string" ? q.devrun.slice(0, 300) : "";
  const error = typeof q.error === "string" ? q.error.slice(0, 300) : "";
  const canEdit = admin.isMain;
  // This copy of the site lives on a laptop: a cloud routine can't reach it, and the stand-in writer runs instead.
  const localSite = LOCAL_ORIGIN_RE.test(new URL(config.appUrl).origin) || !config.isProd;
  const localWriter = !config.isProd && !status.connected;
  const queued = localWriter ? devQueueSize() : 0;
  const requestHost = (await headers()).get("host") ?? "";
  const here = LOCAL_ORIGIN_RE.test(`http://${requestHost}`) ? `http://${requestHost}` : new URL(config.appUrl).origin;

  return (
    <>
      <AdminBar staff={admin} current="writer" />
      <main id="main" className={`container ${styles.main}`}>
        <h1 className={styles.pageTitle}>Claude writer</h1>
        <p className={styles.lede}>
          The blog writer is Claude, running as a <strong>routine in your own Claude account on your Pro plan</strong>: no API key and no
          charge per article. You set the routine up once on claude.ai (Anthropic doesn&apos;t let other websites offer a Claude sign-in) and
          connect it here.
        </p>
        {msg && <p className={styles.flash}>{msg}</p>}
        {devRun && <p className={styles.flash}>{devRun}</p>}
        {error && <p className={styles.flashError}>{error}</p>}
        {!canEdit && <p className={styles.flashWarn}>Only a main admin can connect or change the writer. You can see its status here.</p>}

        <div className={styles.grid}>
          <section className={styles.card} aria-labelledby="status-title">
            <h2 id="status-title" className={styles.cardTitle}>
              Status
            </h2>
            <p>
              <span className={status.connected ? styles.dotOn : styles.dotOff} aria-hidden="true" />{" "}
              <strong>{status.connected ? "Connected" : status.needsReconnect ? "Needs reconnecting" : "Not connected"}</strong>
            </p>
            <p className={styles.muted}>
              {status.connected
                ? "New drafts and the changes you ask for are sent to your routine."
                : localWriter
                  ? "On this laptop, drafts go to the local test writer until a routine is connected."
                  : "No drafts can be written until a routine is connected."}
            </p>
            {status.connected && (
              <dl className={styles.kv}>
                <dt>Routine</dt>
                <dd>{status.routineId}</dd>
                <dt>Token</dt>
                <dd>ending {status.tokenHint}</dd>
                {status.source === "env" && (
                  <>
                    <dt>Set in</dt>
                    <dd>server settings (ROUTINE_FIRE_URL / ROUTINE_FIRE_TOKEN), which take priority over this page</dd>
                  </>
                )}
                {status.connectedBy && (
                  <>
                    <dt>Connected by</dt>
                    <dd>
                      {status.connectedBy}
                      {status.connectedAt ? `, ${formatIst(status.connectedAt)}` : ""}
                    </dd>
                  </>
                )}
                {status.lastTestAt && (
                  <>
                    <dt>Last test</dt>
                    <dd>
                      {status.lastTestOk ? "worked" : "failed"}, {formatIst(status.lastTestAt)}
                      {status.lastTestSession && (
                        <>
                          {" "}
                          (
                          <a href={status.lastTestSession} target="_blank" rel="noopener noreferrer">
                            see the run on claude.ai
                          </a>
                          )
                        </>
                      )}
                    </dd>
                  </>
                )}
              </dl>
            )}
            {status.needsReconnect && (
              <p className={styles.small}>A connection was saved, but the server&apos;s encryption key has changed since. Paste the URL and token again.</p>
            )}
            {canEdit && status.connected && (
              <div className={styles.row} style={{ marginTop: 12 }}>
                <form action="/api/admin/writer" method="post">
                  <input type="hidden" name="action" value="test" />
                  <button type="submit" className="btn btn-primary">
                    Send a test run
                  </button>
                </form>
                {status.source === "dashboard" && (
                  <form action="/api/admin/writer" method="post">
                    <input type="hidden" name="action" value="disconnect" />
                    <button type="submit" className={`btn ${styles.btnDanger} ${styles.btnSm}`}>
                      Disconnect
                    </button>
                  </form>
                )}
              </div>
            )}
          </section>

          {localWriter && (
            <section className={styles.card} aria-labelledby="local-title">
              <h2 id="local-title" className={styles.cardTitle}>
                Local test writer
              </h2>
              <p className={styles.muted} style={{ marginTop: 0 }}>
                A stand-in for Claude that submits clearly marked <strong>[Test]</strong> drafts and revisions, so you can try the approval
                flow on this laptop.
              </p>
              <p style={{ margin: "8px 0 12px" }}>
                <span className={styles.big}>{queued}</span> {queued === 1 ? "job is" : "jobs are"} waiting for it.
              </p>
              {canEdit && (
                <form action="/api/admin/writer" method="post">
                  <input type="hidden" name="action" value="dev-run" />
                  <button type="submit" className={`btn btn-primary ${styles.btnSm}`} disabled={queued === 0}>
                    Run it now
                  </button>
                </form>
              )}
              {queued === 0 && <p className={styles.small}>Nothing to do right now. A job appears here when a draft or a change is requested.</p>}
              {here !== new URL(config.appUrl).origin && (
                <p className={styles.small}>
                  This site is running at {here}, but APP_URL in .env.local says {new URL(config.appUrl).origin}, so links in emails point there.
                </p>
              )}
              <div className={styles.field} style={{ marginTop: 12 }}>
                <label htmlFor="dev-command" className={styles.label}>
                  Or run it in a terminal, in the project folder
                </label>
                <textarea id="dev-command" readOnly rows={2} value={devWorkerCommand(here)} className={`${styles.textarea} ${styles.mono} ${styles.commandBox}`} />
                <div className={styles.row}>
                  <CopyButton targetId="dev-command" label="Copy the command" className={`btn ${styles.btnGhost} ${styles.btnSm}`} />
                </div>
                <p className={styles.small} style={{ margin: 0 }}>
                  It handles every waiting job, then stops. Add <code style={{ whiteSpace: "nowrap" }}>--bad</code> to see what happens when a draft
                  breaks the rules.
                </p>
              </div>
            </section>
          )}

          {canEdit && status.source !== "env" && (
            <section className={styles.card} aria-labelledby="connect-title">
              <h2 id="connect-title" className={styles.cardTitle}>
                {status.connected ? "Replace the connection" : "Connect your routine"}
              </h2>
              {status.canSave ? (
                <form action="/api/admin/writer" method="post" className={styles.form}>
                  <input type="hidden" name="action" value="save" />
                  <div className={styles.field}>
                    <label htmlFor="url" className={styles.label}>
                      API trigger URL
                    </label>
                    <input
                      id="url"
                      name="url"
                      type="url"
                      required
                      className={styles.input}
                      placeholder="https://api.anthropic.com/v1/claude_code/routines/.../fire"
                      pattern="https://api\.anthropic\.com/v1/claude_code/routines/[A-Za-z0-9_\-]+/fire"
                      autoComplete="off"
                    />
                  </div>
                  <div className={styles.field}>
                    <label htmlFor="token" className={styles.label}>
                      API trigger token
                    </label>
                    <input id="token" name="token" type="password" required minLength={20} maxLength={512} className={styles.input} autoComplete="off" />
                  </div>
                  <button type="submit" className="btn btn-primary">
                    Connect
                  </button>
                  <p className={styles.small}>
                    The token is stored encrypted and is never shown again. It is only ever sent to Anthropic&apos;s routine address.
                  </p>
                </form>
              ) : (
                <p className={styles.flashWarn}>Set SECRETS_KEY on the host first, so the token can be stored encrypted.</p>
              )}
            </section>
          )}
        </div>

        <section className={`${styles.card} ${styles.cardWide}`} aria-labelledby="runs-title">
          <div className={styles.spread}>
            <h2 id="runs-title" className={styles.cardTitle}>
              Recent runs
            </h2>
            <span className={styles.small}>
              Last 30 days: {stats.delivered} delivered · {stats.failed} failed
              {stats.lastDelivered && <> · last delivered {relative(stats.lastDelivered, now)}</>}
            </span>
          </div>
          {jobs.length === 0 ? (
            <p className={styles.muted}>
              No drafts have been asked for yet. Start one from <Link href="/admin">Blog</Link> → &ldquo;Write the next draft now&rdquo;.
            </p>
          ) : (
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th scope="col">Started</th>
                    <th scope="col">Job</th>
                    <th scope="col">Status</th>
                    <th scope="col">Details</th>
                  </tr>
                </thead>
                <tbody>
                  {jobs.map((j) => {
                    const at = j.fired_at ?? j.created_at;
                    const state = jobState(j, now, localWriter);
                    const took =
                      j.status === "done" && j.fired_at && j.finished_at
                        ? Math.max(1, Math.round((j.finished_at.getTime() - j.fired_at.getTime()) / 60_000))
                        : null;
                    const showError = j.last_error && (j.status === "failed" || j.status === "queued");
                    return (
                      <tr key={j.id}>
                        <td>
                          <span title={formatIst(at)}>{relative(at, now)}</span>
                        </td>
                        <td>
                          {j.kind === "revise" ? "Changes to" : "Draft of"}{" "}
                          <Link href={`/admin/posts/${j.post_id}`}>{j.post_title || j.post_topic || "an untitled post"}</Link>
                        </td>
                        <td>
                          <span className={`${styles.badge} ${state.badge}`}>{state.label}</span>
                        </td>
                        <td className={styles.small}>
                          <div className={styles.stack} style={{ gap: 2 }}>
                            {j.attempts > 1 && (
                              <span>
                                attempt {j.attempts} of {MAX_ATTEMPTS}
                              </span>
                            )}
                            {took !== null && <span>took {took} min</span>}
                            {state.note && <span>{state.note}</span>}
                            {showError && <span className={styles.errorText}>{j.last_error}</span>}
                            {j.session_url && (
                              <a href={j.session_url} target="_blank" rel="noopener noreferrer">
                                See the run on claude.ai
                              </a>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className={`${styles.card} ${styles.cardWide}`} aria-labelledby="steps-title">
          <h2 id="steps-title" className={styles.cardTitle}>
            How to set it up (once)
          </h2>
          {localSite && (
            <p className={styles.flashWarn}>
              This copy of the site runs on a laptop ({host}). A routine runs in Anthropic&apos;s cloud and can&apos;t reach it, so set the writer
              up on the live site&apos;s Claude writer page, where these steps and the prompt show the live address. You can still connect a
              routine here and send a test run (it doesn&apos;t contact the website), but real drafts would fail and use your Claude plan.
            </p>
          )}
          <ol className={styles.list}>
            <li>
              Open{" "}
              <a href="https://claude.ai/code/routines" target="_blank" rel="noopener noreferrer">
                claude.ai/code/routines
              </a>{" "}
              and sign in with the Claude account that has the Pro plan.
            </li>
            <li>
              Create a cloud environment for the routine. Set its network access to <strong>Custom</strong> and allow only{" "}
              <strong>{host}</strong>, so the writer can reach this website and nothing else.
            </li>
            <li>Create a new routine in that environment, with no connectors, and paste the prompt below as its instructions.</li>
            <li>Add an <strong>API trigger</strong> to the routine and copy its URL and token.</li>
            <li>Paste them into &quot;Connect your routine&quot; on this page, press Connect, then press &quot;Send a test run&quot;.</li>
          </ol>
          <div className={styles.field} style={{ marginTop: 12 }}>
            <div className={styles.spread}>
              <label htmlFor="routine-prompt" className={styles.label}>
                Routine prompt (this website&apos;s address is already filled in)
              </label>
              <CopyButton targetId="routine-prompt" label="Copy the prompt" className={`btn ${styles.btnGhost} ${styles.btnSm}`} />
            </div>
            <textarea id="routine-prompt" readOnly rows={14} className={styles.textarea} value={prompt} />
          </div>
          <p className={styles.small}>
            Each draft and each change you ask for in the review chat starts one short run on the Pro plan, which counts toward its usage
            limits. The writing rules themselves live on this website, so the prompt never needs editing when the rules change.
          </p>
        </section>
      </main>
    </>
  );
}
