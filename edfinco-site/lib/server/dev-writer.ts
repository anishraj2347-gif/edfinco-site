// LOCAL DEVELOPMENT ONLY: runs scripts/dev-worker.mjs (the stand-in for the Claude routine) from the
// Claude writer page, so test drafts can be written without opening a terminal. The command and its
// arguments are fixed; the only input is this server's own localhost address. Never runs in production.
import { execFile } from "node:child_process";
import path from "node:path";
import { config } from "./config";

/** Only a localhost origin (any port) may be handed to the worker. */
export const LOCAL_ORIGIN_RE = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/;

export function devWorkerCommand(origin: string): string {
  return `node scripts/dev-worker.mjs --url ${origin}`;
}

/** Runs the local test writer once (it handles every waiting job, then exits) and summarises the result. */
export function runDevWorker(origin: string): Promise<string> {
  if (config.isProd || !LOCAL_ORIGIN_RE.test(origin)) return Promise.resolve("The local test writer only runs on a development laptop.");
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [path.join(process.cwd(), "scripts", "dev-worker.mjs"), "--url", origin],
      { cwd: process.cwd(), timeout: 120_000, windowsHide: true, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        console.info(`[writer:dev] local test writer output:\n${String(stdout).trim()}${stderr ? `\n${String(stderr).trim()}` : ""}`);
        resolve(summarise(String(stdout), String(stderr), err));
      }
    );
  });
}

function summarise(stdout: string, stderr: string, err: Error | null): string {
  if (/No waiting jobs/.test(stdout)) return "There were no waiting jobs.";
  const lines = stdout.split(/\r?\n/).filter((l) => l.startsWith("job "));
  const submitted = lines.filter((l) => / submit -> 200\b/.test(l)).length;
  const stale = lines.filter((l) => /GET -> (401|410)\b/.test(l)).length;
  const problems = lines.length - submitted - stale;
  const parts = [
    submitted ? `wrote ${submitted} test draft${submitted === 1 ? "" : "s"} (now waiting for your approval in Blog)` : "",
    stale ? `skipped ${stale} old ticket${stale === 1 ? "" : "s"} that ${stale === 1 ? "was" : "were"} no longer needed` : "",
    problems ? `${problems} didn't go through (see the terminal running the site)` : "",
  ].filter(Boolean);
  if (parts.length) return `The local test writer ${parts.join(", ")}.`;
  if (err) return `The local test writer stopped with an error: ${(stderr || err.message).trim().split(/\r?\n/)[0].slice(0, 200)}`;
  return "The local test writer ran but reported nothing.";
}
