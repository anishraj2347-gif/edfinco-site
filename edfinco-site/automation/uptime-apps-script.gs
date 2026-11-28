/**
 * EdFinco website: keep-awake, hourly scheduler and "site is down" email.
 *
 * The website runs on Render's free plan, which puts a site to sleep after 15 minutes without
 * visitors (the next visitor then waits about a minute). This script runs free in the EdFinco
 * Google account. It visits the site every 5 minutes so it never sleeps, runs the website's
 * scheduler every hour (blog drafts, reminders, consultation-request alerts), and emails you when
 * the site stops answering and again when it is back.
 *
 * Setup, once, signed in as the EdFinco Google account (hello@edfinco.com):
 *  1. script.google.com → New project → name it "EdFinco uptime" → replace the sample code with
 *     this whole file → Save.
 *  2. Project Settings (gear icon) → Script Properties → add:
 *       SITE_URL      https://www.edfinco.com
 *                     (until the domain points at the new site: its https://….onrender.com address)
 *       CRON_SECRET   the same value as CRON_SECRET in Render (web service → Environment)
 *       ALERT_EMAILS  optional: who gets the "site is down" email, comma-separated
 *                     (default: this Google account)
 *  3. Editor → pick "setup" in the function list → Run → allow the permissions Google asks for.
 *     It visits the site once and creates two timers: keepAwake every 5 minutes, tick every hour.
 *     Check: Triggers (left menu) lists both; Executions shows every run.
 * To stop everything, run "removeTimers".
 *
 * The visit goes to /api/health, which never touches the database, so the free database can
 * still sleep between real visitors. This script stores no personal data.
 */

const KEEP_AWAKE_MINUTES = 5;
// Two misses in a row (about 10 minutes) before anyone is emailed, so one slow answer is ignored.
const FAILS_BEFORE_ALERT = 2;

function setup() {
  siteUrl_(); // stops here with a clear message if SITE_URL is wrong
  removeTimers();
  ScriptApp.newTrigger("keepAwake").timeBased().everyMinutes(KEEP_AWAKE_MINUTES).create();
  ScriptApp.newTrigger("tick").timeBased().everyHours(1).create();
  keepAwake();
  console.log("Timers created: keepAwake every " + KEEP_AWAKE_MINUTES + " minutes, tick every hour.");
}

function removeTimers() {
  for (const t of ScriptApp.getProjectTriggers()) {
    const fn = t.getHandlerFunction();
    if (fn === "keepAwake" || fn === "tick") ScriptApp.deleteTrigger(t);
  }
}

/** Visits the site so Render never puts it to sleep, and emails if it stops answering. */
function keepAwake() {
  const props = PropertiesService.getScriptProperties();
  const site = siteUrl_();
  let ok = false;
  let detail = "";
  try {
    const res = UrlFetchApp.fetch(site + "/api/health", { muteHttpExceptions: true, followRedirects: true });
    ok = res.getResponseCode() === 200 && res.getContentText().trim() === "ok";
    detail = "HTTP " + res.getResponseCode();
  } catch (err) {
    detail = String(err && err.message ? err.message : err);
  }

  const fails = ok ? 0 : Number(props.getProperty("FAILS") || "0") + 1;
  props.setProperty("FAILS", String(fails));
  const alerted = props.getProperty("ALERTED") === "yes";

  if (!ok) console.warn("Site check failed (" + fails + " in a row): " + detail);
  if (!ok && fails >= FAILS_BEFORE_ALERT && !alerted) {
    notify_(
      "EdFinco website is not answering",
      "The EdFinco website (" + site + ") has not answered for about " + fails * KEEP_AWAKE_MINUTES +
        " minutes.\nLast check: " + istNow_() + " (" + detail + ").\n\n" +
        "What to check:\n" +
        "- dashboard.render.com: the edfinco-site service, its Events and Logs.\n" +
        "- If Render says the free hours for this month are used up, the site stays down until the 1st.\n\n" +
        "You will get another email when it answers again."
    );
    props.setProperty("ALERTED", "yes");
  } else if (ok && alerted) {
    notify_("EdFinco website is back", "The EdFinco website (" + site + ") is answering again (" + istNow_() + ").");
    props.deleteProperty("ALERTED");
  }
}

/** Runs the website's hourly scheduler (/api/automation/tick, authorised by CRON_SECRET). */
function tick() {
  const secret = (PropertiesService.getScriptProperties().getProperty("CRON_SECRET") || "").trim();
  if (!secret) {
    console.warn("CRON_SECRET is not set in Script Properties, so the scheduler was skipped.");
    return;
  }
  // No redirects: the secret must only ever go to the exact SITE_URL.
  const res = UrlFetchApp.fetch(siteUrl_() + "/api/automation/tick", {
    method: "post",
    headers: { Authorization: "Bearer " + secret },
    muteHttpExceptions: true,
    followRedirects: false,
  });
  const code = res.getResponseCode();
  if (code === 200) console.log("Scheduler ran: " + res.getContentText().slice(0, 500));
  else if (code === 401) console.error("The website refused CRON_SECRET: it must equal CRON_SECRET in Render.");
  else console.error("Scheduler call failed: HTTP " + code + ". SITE_URL must be the exact site address.");
}

function siteUrl_() {
  const raw = (PropertiesService.getScriptProperties().getProperty("SITE_URL") || "https://www.edfinco.com").trim();
  const url = raw.replace(/\/+$/, "");
  if (!/^https:\/\/[a-z0-9.-]+$/i.test(url)) {
    throw new Error("SITE_URL must look like https://www.edfinco.com (https, no path). It is: " + raw);
  }
  return url;
}

function notify_(subject, body) {
  const to =
    (PropertiesService.getScriptProperties().getProperty("ALERT_EMAILS") || "").trim() ||
    Session.getEffectiveUser().getEmail();
  MailApp.sendEmail({ to: to, subject: subject, body: body + "\n\nSent by the EdFinco uptime script (script.google.com)." });
}

function istNow_() {
  return Utilities.formatDate(new Date(), "Asia/Kolkata", "d MMM yyyy, h:mm a") + " IST";
}
