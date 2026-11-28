// Writer jobs. The AI writing runs in a Claude Code ROUTINE on the owner's Claude Pro plan (no
// API key, no per-token bill). The website "fires" the routine through its API trigger with a
// payload of {jobId, token}; the routine then fetches the job from /api/automation/jobs/<id> and
// submits the article back. The token is random per firing, stored only as a hash, expires after
// 3 hours, and only authorises that ONE job — so the routine never holds a long-lived secret.
import fs from "node:fs";
import path from "node:path";
import type { Db } from "./db";
import { config } from "./config";
import { fireRoutine, getWriter } from "./writer-connection";
import { hashToken, newToken, safeEqual, TOKEN_RE, uuid, UUID_RE } from "./crypto";

export type JobKind = "write" | "revise";
export type JobStatus = "queued" | "fired" | "done" | "failed" | "cancelled";

export interface JobRow {
  id: string;
  post_id: string;
  kind: JobKind;
  status: JobStatus;
  token_hash: string | null;
  token_expires: Date | null;
  attempts: number;
  submissions: number;
  fired_at: Date | null;
  finished_at: Date | null;
  session_url: string | null;
  last_error: string | null;
  created_at: Date;
}

export const MAX_ATTEMPTS = 3;
export const MAX_SUBMISSIONS = 4;
/** A fired job with no result after this long is fired again (new token). */
export const STUCK_AFTER_MIN = 30;

const COLS = `id, post_id, kind, status, token_hash, token_expires, attempts, submissions, fired_at, finished_at,
  session_url, last_error, created_at`;

const one = <T>(rows: T[]): T | null => rows[0] ?? null;

export async function createJob(db: Db, postId: string, kind: JobKind): Promise<JobRow> {
  // Only one open job per post: a newer request supersedes anything still pending.
  await db.query(`UPDATE jobs SET status = 'cancelled' WHERE post_id = $1 AND status IN ('queued', 'fired')`, [postId]);
  const rows = await db.query<JobRow>(
    `INSERT INTO jobs (id, post_id, kind, status) VALUES ($1, $2, $3, 'queued') RETURNING ${COLS}`,
    [uuid(), postId, kind]
  );
  return rows[0];
}

export async function getJob(db: Db, id: string): Promise<JobRow | null> {
  if (!UUID_RE.test(id)) return null;
  return one(await db.query<JobRow>(`SELECT ${COLS} FROM jobs WHERE id = $1`, [id]));
}

export function openJobs(db: Db): Promise<JobRow[]> {
  return db.query<JobRow>(`SELECT ${COLS} FROM jobs WHERE status IN ('queued', 'fired') ORDER BY created_at ASC`);
}

export async function latestJobForPost(db: Db, postId: string): Promise<JobRow | null> {
  return one(
    await db.query<JobRow>(`SELECT ${COLS} FROM jobs WHERE post_id = $1 ORDER BY created_at DESC LIMIT 1`, [postId])
  );
}

/**
 * Hands the job to the writer. Returns ok=false (job stays queued for the next scheduler tick)
 * if the writer isn't connected yet or the trigger call fails.
 */
export async function fireJob(db: Db, job: JobRow): Promise<{ ok: boolean; error?: string }> {
  if (job.attempts >= MAX_ATTEMPTS) return { ok: false, error: "Too many attempts." };
  const writer = await getWriter(db);
  const devMode = !writer && !config.isProd;
  if (!writer && !devMode) {
    await db.query(`UPDATE jobs SET last_error = $2 WHERE id = $1`, [job.id, "Writer not connected yet."]);
    return { ok: false, error: "Writer not connected yet." };
  }

  const token = newToken();
  const claimed = await db.query(
    `UPDATE jobs SET status = 'fired', token_hash = $2, token_expires = now() + interval '3 hours',
       attempts = attempts + 1, fired_at = now(), last_error = NULL
     WHERE id = $1 AND status IN ('queued', 'fired') RETURNING id`,
    [job.id, hashToken(token)]
  );
  if (!claimed.length) return { ok: false, error: "Job is no longer open." };

  const payload = JSON.stringify({ jobId: job.id, token, kind: job.kind });

  if (devMode) {
    // Local development: no routine — write the payload where scripts/dev-worker.mjs picks it up.
    const dir = path.join(process.cwd(), ".data", "dev-fires");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${Date.now()}-${job.id}.json`), payload, { mode: 0o600 });
    console.info(`[writer:dev] job ${job.kind} ${job.id} queued for scripts/dev-worker.mjs`);
    return { ok: true };
  }

  if (!writer) return { ok: false, error: "Writer not connected yet." }; // unreachable: devMode returned above
  const fired = await fireRoutine(writer, payload);
  if (fired.ok) {
    await db.query(`UPDATE jobs SET session_url = $2 WHERE id = $1`, [job.id, fired.sessionUrl]);
    return { ok: true };
  }
  // Back to queued so the next tick retries (attempts already counted).
  await db.query(`UPDATE jobs SET status = 'queued', token_hash = NULL, last_error = $2 WHERE id = $1`, [
    job.id,
    fired.error.slice(0, 500),
  ]);
  return { ok: false, error: fired.error };
}

/** Authenticates a writer request: job must be fired, unexpired, and the token must match. */
export async function authJob(db: Db, id: string, token: string | null): Promise<JobRow | null> {
  if (!token || !TOKEN_RE.test(token) || !UUID_RE.test(id)) return null;
  const job = await getJob(db, id);
  if (!job || job.status !== "fired" || !job.token_hash || !job.token_expires) return null;
  if (job.token_expires.getTime() <= Date.now()) return null;
  return safeEqual(hashToken(token), job.token_hash) ? job : null;
}

export async function countSubmission(db: Db, id: string): Promise<number> {
  const rows = await db.query<{ submissions: number }>(
    `UPDATE jobs SET submissions = submissions + 1 WHERE id = $1 RETURNING submissions`,
    [id]
  );
  return rows[0]?.submissions ?? MAX_SUBMISSIONS + 1;
}

export async function finishJob(db: Db, id: string): Promise<void> {
  await db.query(`UPDATE jobs SET status = 'done', finished_at = now(), token_hash = NULL WHERE id = $1`, [id]);
}

// ---------- Activity (shown on /admin/writer) ----------

/** A writer job with the post it was for (no token data). */
export interface JobActivity {
  id: string;
  post_id: string;
  kind: JobKind;
  status: JobStatus;
  attempts: number;
  fired_at: Date | null;
  finished_at: Date | null;
  session_url: string | null;
  last_error: string | null;
  created_at: Date;
  post_title: string;
  post_topic: string | null;
}

/** The most recent writer jobs, newest first. */
export function recentJobs(db: Db, limit = 15): Promise<JobActivity[]> {
  return db.query<JobActivity>(
    `SELECT j.id, j.post_id, j.kind, j.status, j.attempts, j.fired_at, j.finished_at, j.session_url, j.last_error,
            j.created_at, p.title AS post_title, p.topic AS post_topic
     FROM jobs j JOIN posts p ON p.id = j.post_id
     ORDER BY COALESCE(j.fired_at, j.created_at) DESC LIMIT $1`,
    [limit]
  );
}

/** Drafts delivered / failed in the last 30 days, and when the writer last delivered one. */
export async function jobStats(db: Db): Promise<{ delivered: number; failed: number; lastDelivered: Date | null }> {
  const rows = await db.query<{ delivered: number; failed: number; last_delivered: Date | null }>(
    `SELECT count(*) FILTER (WHERE status = 'done' AND created_at > now() - interval '30 days')::int AS delivered,
            count(*) FILTER (WHERE status = 'failed' AND created_at > now() - interval '30 days')::int AS failed,
            max(finished_at) FILTER (WHERE status = 'done') AS last_delivered
     FROM jobs`
  );
  const r = rows[0];
  return { delivered: r?.delivered ?? 0, failed: r?.failed ?? 0, lastDelivered: r?.last_delivered ?? null };
}

/** Local development only: job tickets waiting in .data/dev-fires/ for scripts/dev-worker.mjs. */
export function devQueueSize(): number {
  if (config.isProd) return 0;
  const dir = path.join(process.cwd(), ".data", "dev-fires");
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith(".json")).length;
  } catch {
    return 0;
  }
}

export async function failJob(db: Db, id: string, reason: string): Promise<void> {
  await db.query(
    `UPDATE jobs SET status = 'failed', finished_at = now(), token_hash = NULL, last_error = $2 WHERE id = $1`,
    [id, reason.slice(0, 1000)]
  );
}
