# Blog automation — how it works and how to switch it on

Every blog post is written by Claude, **approved by an admin**, and only then published.
Writing and rewriting run on the owner's **Claude Pro plan** (a Claude Code *routine*), so there
is **no AI bill**: no Anthropic API key is used anywhere.

```
 hourly check (GitHub Actions)        approval email           Approve ─────► goes live at the set time
          │                                 ▲                     │
          ▼                                 │                     │ Request changes
  website: "posting time − email lead"  website emails the        ▼
  reached? ── yes ──► fires the Claude ──► draft (after its    Claude routine revises ──► new email (v2, v3…)
                       Pro routine         compliance checks)
```

- **Admin dashboard:** `/admin` (sign in with a one-time email link). Pause/resume the automation,
  set the **posting time** and **how many hours before it the approval email goes out** (1–24 h,
  default 12), see the post in progress, all posts, the topic backlog and recent activity.
- **Approval email:** full draft + compliance notes, the writer's note, and one link: **Open the
  draft and chat with the writer** (plus an *Approve* shortcut). The link opens a secure **review
  chat**: the draft on one side, a chat with Claude on the other. Type any change in your own
  words, Claude sends back a new version with a short reply saying what it changed, and the page
  updates by itself (each reply takes a few minutes). Approve on the same page when it's right.
  The same link keeps working for every new version of that post for 7 days; Approve always acts
  on the version on screen, so you never approve something you haven't seen.
- **Nothing unapproved is ever published.** If a draft isn't approved by its posting time it moves
  to the next day (you get an email), and no extra drafts are written while it waits. A reminder
  goes out about 2 hours before the posting time.
- **Times are India time (IST).**

## What it costs

| Piece | Service | Cost |
|---|---|---|
| Writing + rewriting | Claude Code routine on your **Claude Pro** plan | Included in Pro (runs count toward Pro usage limits) |
| Database | Neon Postgres, free plan (1 GB, 100 compute-hours/month) | Free |
| Email | Resend, free plan (3,000 emails/month) | Free |
| Hourly check + keep-awake | Google Apps Script in the EdFinco Google account (`automation/uptime-apps-script.gs`) | Free |
| Hosting | Render web service, free plan | Free |

> **Hosting note:** the site runs on **Render's free plan** with a **free Neon database**; no card is
> needed anywhere. Render puts a free site to sleep after 15 minutes without visitors, so the uptime
> script visits it every 5 minutes (one always-on free site fits Render's 750 free hours a month, as
> long as it's the only free service in that Render account). Neon's free database sleeps when idle
> and wakes in about a second; the site keeps blog pages in memory so visitors don't wake it, which
> keeps it well inside the free compute allowance. The code is standard Next.js and runs on any Node host.

## One-time setup (about 30 minutes)

You need: the private GitHub repo, a hosting account, and access to edfinco.com's DNS (for email).

### 1. Deploy the website
1. **Database:** neon.com → sign up (free, no card) → new project `edfinco`, region **AWS Asia
   Pacific (Singapore)**. Copy the **pooled** connection string (*Connect* → *Connection pooling* on).
2. **Website:** Render → *New* → *Web Service* → the GitHub repo, region **Singapore**, instance type
   **Free**, **root directory `edfinco-site`**, build `npm ci && npm run build`, start `npm start`,
   health check path `/api/health`. Environment: `DATABASE_URL` = the Neon string, `NODE_VERSION` =
   `24`, `CRON_SECRET` = a generated secret (command in step 3), plus the variables in step 3.
3. First visit: the database tables are created automatically and the three launch posts plus the
   topic backlog are imported.

### 2. Email (Resend)
1. Sign up at resend.com → *Domains* → add `edfinco.com` → add the DNS records it shows → wait for
   *Verified*.
2. *API Keys* → create a key.
3. Until the domain is verified you can test with `EMAIL_FROM=EdFinco <onboarding@resend.dev>`,
   which only delivers to the email you signed up to Resend with.

### 3. Environment variables (Render → web service → Environment)
Use `.env.example` as the checklist:

| Variable | Value |
|---|---|
| `APP_URL` | `https://www.edfinco.com`, once the domain points at the site (until then Render's own address is used) |
| `MAIN_ADMIN_EMAILS` | your email: the main admin (full access, the only one who can approve new people) |
| `ADMIN_PASSWORD` | the main admin's first password (10+ characters); change it in My details after signing in |
| `RESEND_API_KEY` | from step 2 |
| `EMAIL_FROM` | `EdFinco <notifications@edfinco.com>` |
| `CRON_SECRET` | `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`; the same value goes into the uptime script (step 5) |
| `SECRETS_KEY` | a second value from the same command, used to encrypt the Claude writer token saved in the dashboard (required to save it there in production; never reuse `CRON_SECRET`; changing it means reconnecting the writer) |
| `ROUTINE_FIRE_URL`, `ROUTINE_FIRE_TOKEN` | optional: only if you'd rather set the writer here than in the dashboard (step 4); these win over the dashboard |

Redeploy after changing variables.

### 4. The Claude writer (your Pro plan)
**Easiest:** sign in to `/admin` as the main admin and open **Claude writer** (`/admin/writer`). It
walks through the steps below, shows the routine prompt with your site's address already filled in
(with a Copy button), and has a form for the API trigger URL and token plus a **Send a test run**
button. No redeploy is needed. You sign in to Claude on claude.ai itself: Anthropic doesn't allow
other websites to offer a Claude sign-in, which is why the routine is connected with its trigger.

1. **Cloud environment** — claude.ai/code → *Environments* → **New environment** named
   `edfinco-writer`. *Network access*: **Custom**, *Allowed domains*: `www.edfinco.com` (one per
   line; add `edfinco.com` too if the site is served there). Leave "Also include default list"
   unticked. (The *Default* environment can't be edited, which is why a new one is needed.)
2. **Routine** — claude.ai/code/routines → **New** → name it `EdFinco blog writer`:
   - *Prompt*: paste the box from `automation/routine-prompt.md`.
   - *Environment*: `edfinco-writer`. *Repository*: none needed.
   - *Trigger*: **Add API trigger**. Copy the **URL** and the **token** (the token is shown only
     once) into the dashboard's *Claude writer* page and press **Connect**, then **Send a test run**.
     (Or put them in `ROUTINE_FIRE_URL` / `ROUTINE_FIRE_TOKEN` and redeploy.) No schedule is needed:
     the website decides when to run it.

### 5. The hourly check and keep-awake (Google Apps Script)
Signed in as the EdFinco Google account, follow the setup at the top of
`automation/uptime-apps-script.gs`: a new script at script.google.com, three Script Properties
(`SITE_URL`, `CRON_SECRET` = the same value as in step 3, optional `ALERT_EMAILS`), then run
`setup` once. It visits the site every 5 minutes (so Render never puts it to sleep), runs the
hourly check, and emails you if the site stops answering. (The site also runs the check when
someone visits the blog or the dashboard, as a backup.)

Alternative for the hourly check only (it can't keep the site awake reliably): GitHub repo →
*Settings* → *Secrets and variables* → *Actions*: variable `SITE_URL`, secret `CRON_SECRET`, then
*Actions* → **Blog scheduler** → *Run workflow*.

### 6. Switch it on
1. Go to `https://www.edfinco.com/admin` → enter the main admin email → click the link in the email.
2. *System check* should show four ✓.
3. Set the posting time and the email lead time → **Save schedule** → **Turn automation on**.
4. Optional: **Write the next draft now** to see the first approval email straight away.

## Day to day
- **Approve:** click *Approve* in the email (or open the post in the dashboard).
- **Ask for changes:** open the email's link and type what to change in the chat; the new version
  appears on the same page (and by email) within a few minutes. Repeat as often as you like. From
  the dashboard, open the post and press **Open the chat** for the same page.
- **Pause / change the time / change the email lead time:** dashboard → *Automation* / *Schedule*.
  Changing the posting time also moves posts already scheduled.
- **Take a post down:** dashboard → the post → *Take it off the website*.
- **Topics:** the writer works through the backlog in order; add or skip topics in the dashboard.
  When it runs low, the writer suggests new ones.

## Consultation requests (`/admin/leads`)
Every request from the consultation form is **stored**, **assigned to one team member in turn**
(only team members with *Gets new requests* switched on), and **only that person is emailed
straight away**: name, phone, plan and message, with *Call now*, *WhatsApp*, *Email* and *Open in
dashboard* buttons; replying to that email writes to the student. If nobody has *Gets new requests*
on, the request goes to the admins unassigned, so nothing is lost. The student gets one
confirmation email with their reference number (e.g. `EDF-7K3Q9M`).
- **Reassign:** on the request page, choose someone in *Assigned to* → *Assign and email them*.
  The new person gets an "Assigned to you" email.
- **Work a request:** open it → *Call* / *WhatsApp* / *Email* → **Mark as Contacted** (it's
  assigned to you). Then move it to *In progress*, *Converted*, *Not interested* or *Spam*, and add
  notes so everyone sees the history.
- **Nothing slips through:** a request still *New* after 2 hours triggers one reminder email to the
  assigned person **and the main admin**, with the assignee's name and phone (9 am to 9 pm India
  time). A failed alert is retried automatically.
- **Filters:** To do, each status, All; search by name, email, phone or reference; *Only mine*.
- **Export CSV** for Excel / Google Sheets (every export is logged).
- **Delete** (admins only) for data-erasure requests.
- Protection: same-origin form only, a hidden bot trap, limits per IP and per email address, and no
  IP address or tracking data is stored.

### Two-step form and partial leads
The form has two steps. **Step 1** asks for name, email, phone and the consent tick, and says:
*"We'll use these details to contact you about your enquiry, even if you don't finish the next
step."* **Step 2** asks for the study plans. If a student completes step 1 but not step 2 within
30 minutes, the request becomes an **Incomplete** lead: the team is emailed, it appears under the
*Incomplete* tab, and it's copied to the Sheet's **Partial** tab. If they finish later, it moves to
*Submitted* (the Partial row is marked "Completed later"). Details typed before the student agrees
to be contacted are never saved: that keeps the partial leads consented under India's data
protection law (DPDP Act). Ask your lawyer before changing that.

### Google Sheet (free)
Every request is copied to a Google Sheet you own, with two tabs: **Submitted** (finished the form)
and **Partial** (left after step 1). Status and assignment changes update the row; deleting a
request removes its rows.
1. Create a Google Sheet (any name, e.g. "EdFinco consultation requests").
2. *Extensions* → *Apps Script*. Delete the sample code and paste all of
   `automation/google-sheet-apps-script.gs`.
3. Make a long random secret (`node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`)
   and paste it into the `SECRET` line. Save.
4. *Deploy* → *New deployment* → type **Web app** → *Execute as*: **Me** → *Who has access*:
   **Anyone** → *Deploy*. Approve the permissions (Google may warn the app isn't verified because
   it's your own script: *Advanced* → *Go to …*). The script only asks for access to this one
   spreadsheet. Copy the **Web app URL**.
5. In your host's environment variables set `SHEETS_WEBHOOK_URL` (the URL) and
   `SHEETS_WEBHOOK_SECRET` (the same secret), then redeploy.
6. Dashboard → *Consultation requests* → **Copy all to Google Sheet** (copies anything from before).

Only people you share the Sheet with can see it. "Anyone" in step 4 only means the website can
reach the script; every change is refused without the secret. If you change the script later, use
*Deploy* → *Manage deployments* → edit → *New version* so the URL stays the same.

## Team & access (`/admin/team`)
- **Main admin** = `MAIN_ADMIN_EMAILS`. Always has access; the only account that can approve,
  reject, remove people or change their role. It can't be removed from the dashboard (no lock-out).
- **Add someone** with their **name, email and phone number** as *Team* (consultation requests
  only) or *Admin* (everything, incl. the blog and adding people). If an admin adds them, they're **pending**: the main admin gets an email and
  they can't sign in until it's approved. People the main admin adds are active
  straight away. The admin who adds someone sets their first password and tells them; they can
  change it in My details. A main admin can reset anyone's password (Edit name / phone / password).
- **Remove** ends their access and signs them out everywhere at once.
- **Gets new requests:** on by default for *Team*, off for *Admin*. Switch someone off while they're
  away; requests rotate between everyone who's on.
- **My details:** everyone keeps their own name and phone up to date (click your email in the top
  bar). The main admin can also edit anyone's details on the Team page.
- Who gets which emails: each new consultation request goes to the one person it's assigned to
  (or the admins if nobody is in the rotation); blog approval emails go to admins.

## Troubleshooting
- **No approval email:** dashboard → *System check*. "Scheduler last ran" should be under an hour
  ago; if not, check the GitHub Actions run. Then open the post → *Writer* for the last error.
- **"Writer problem" email:** open the post → *Retry the writer*, or reject it to get a different
  post. The *Writer* panel links to the Claude session so you can see what happened.
- **Routine API changes:** the routine API trigger is a beta feature. If Anthropic changes it, the
  writer can instead run in GitHub Actions on the same Pro plan (`claude setup-token` →
  `CLAUDE_CODE_OAUTH_TOKEN`); the website side doesn't change.

## Local development
`npm run dev` works with no accounts: an embedded database lives in `.data/pglite`, emails are
saved to `.data/outbox/`, and writer jobs are written to `.data/dev-fires/`. Run
`node scripts/dev-worker.mjs` to play the routine's part with a clearly-labelled test draft.
`.env.local` sets the local admin email and `ADMIN_PASSWORD`; sign in with those.

## Security notes (nomad findings stay designed out)
- No secrets reach the browser; every key lives in server environment variables.
- Sign-in links, review links and writer tokens are 256-bit random, single-purpose, short-lived,
  and stored only as hashes. Nothing changes state on a plain link visit (mail scanners pre-fetch).
- All admin and review forms are same-origin only; sessions use HttpOnly, Secure, SameSite cookies.
- Rate limits on sign-in and review pages; every action is recorded in the activity log.
- Posts are rendered from a safe Markdown subset (no raw HTML) and validated before anyone sees them.
