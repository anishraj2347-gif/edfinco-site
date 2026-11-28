// Database schema (Postgres). Idempotent: safe to run on every cold start. Wrapped in one
// transaction with an advisory lock so concurrent serverless instances can't race each other.
//
// Post lifecycle (posts.status):
//   writing         – a writer job is queued/running for this slot (no content yet)
//   pending_review  – a version is waiting for the admin (approval email sent)
//   revising        – the admin asked for changes; the writer is revising
//   approved        – live once publish_at <= now (the ONLY status the public site shows)
//   failed          – the writer could not finish; the admin can retry or reject
//   rejected        – the admin rejected it (never shown)
export const SCHEMA_SQL = `
BEGIN;
SELECT pg_advisory_xact_lock(727274001);

CREATE TABLE IF NOT EXISTS meta (
  key   text PRIMARY KEY,
  value text NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  id                 integer PRIMARY KEY CHECK (id = 1),
  automation_enabled boolean NOT NULL DEFAULT false,
  publish_time       text    NOT NULL DEFAULT '07:00',
  review_lead_hours  integer NOT NULL DEFAULT 12 CHECK (review_lead_hours BETWEEN 1 AND 24),
  last_tick_at       timestamptz,
  tick_lock_until    timestamptz,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  updated_by         text
);
INSERT INTO settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- The Claude writer connection set in /admin/writer: the owner's Claude Code routine (on their own
-- Claude plan), reached through its API trigger. The token is stored encrypted (AES-256-GCM, key
-- from SECRETS_KEY; older rows may use CRON_SECRET) and is never shown again; ROUTINE_FIRE_URL/TOKEN env vars win.
CREATE TABLE IF NOT EXISTS writer_connection (
  id               integer PRIMARY KEY CHECK (id = 1),
  fire_url         text NOT NULL,
  token_enc        text NOT NULL,
  token_hint       text NOT NULL,
  connected_by     text,
  connected_at     timestamptz NOT NULL DEFAULT now(),
  last_test_at     timestamptz,
  last_test_ok     boolean,
  last_test_detail text,
  last_test_session text
);

CREATE TABLE IF NOT EXISTS posts (
  id                     uuid PRIMARY KEY,
  slug                   text UNIQUE,
  status                 text NOT NULL,
  origin                 text NOT NULL DEFAULT 'automation',
  slot_at                timestamptz,
  publish_at             timestamptz,
  topic                  text,
  title                  text NOT NULL DEFAULT '',
  description            text NOT NULL DEFAULT '',
  tags                   jsonb NOT NULL DEFAULT '[]'::jsonb,
  image                  text,
  image_alt              text,
  body                   text NOT NULL DEFAULT '',
  sources                jsonb NOT NULL DEFAULT '[]'::jsonb,
  version                integer NOT NULL DEFAULT 0,
  checks                 jsonb,
  feedback               text,
  reminder_sent_at       timestamptz,
  published_notified_at  timestamptz,
  approved_at            timestamptz,
  approved_by            text,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS posts_one_per_slot ON posts (slot_at) WHERE slot_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS posts_status_publish ON posts (status, publish_at DESC);

CREATE TABLE IF NOT EXISTS post_versions (
  post_id     uuid    NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  version     integer NOT NULL,
  title       text    NOT NULL,
  description text    NOT NULL,
  tags        jsonb   NOT NULL,
  body        text    NOT NULL,
  sources     jsonb   NOT NULL,
  feedback    text,
  checks      jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, version)
);
-- The writer's short reply for each version ("what I changed"), shown in the review chat.
ALTER TABLE post_versions ADD COLUMN IF NOT EXISTS writer_note text;

-- Links in approval emails. Each token opens the review chat for ONE post (it always shows the
-- newest version); approving or asking for changes acts only on the version shown on the page,
-- and only while it is still awaiting review. Only hashes are stored.
CREATE TABLE IF NOT EXISTS review_tokens (
  token_hash text PRIMARY KEY,
  post_id    uuid    NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  version    integer NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS jobs (
  id            uuid PRIMARY KEY,
  post_id       uuid NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  kind          text NOT NULL,
  status        text NOT NULL,
  token_hash    text,
  token_expires timestamptz,
  attempts      integer NOT NULL DEFAULT 0,
  submissions   integer NOT NULL DEFAULT 0,
  fired_at      timestamptz,
  finished_at   timestamptz,
  session_url   text,
  last_error    text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS jobs_status ON jobs (status, created_at);

CREATE TABLE IF NOT EXISTS topics (
  id         serial PRIMARY KEY,
  title      text NOT NULL UNIQUE,
  status     text NOT NULL DEFAULT 'open',
  post_id    uuid,
  position   integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS admin_sessions (
  token_hash   text PRIMARY KEY,
  email        text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL DEFAULT now()
);

-- Old one-time email sign-in links (replaced by passwords).
DROP TABLE IF EXISTS login_tokens;

-- Dashboard passwords (scrypt hashes only). A main admin with no row signs in with ADMIN_PASSWORD.
CREATE TABLE IF NOT EXISTS staff_passwords (
  email      text PRIMARY KEY,
  hash       text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS rate_limits (
  key          text PRIMARY KEY,
  window_start timestamptz NOT NULL,
  count        integer NOT NULL
);

-- Dashboard users added in /admin/team. The main admin(s) come from MAIN_ADMIN_EMAILS and are not
-- stored here. Anyone added by a non-main admin stays 'pending' until a main admin approves; only
-- 'active' members can sign in.
CREATE TABLE IF NOT EXISTS staff (
  email        text PRIMARY KEY,
  role         text NOT NULL,
  status       text NOT NULL,
  name         text,
  note         text,
  requested_by text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by   text,
  decided_at   timestamptz
);
-- Contact details for everyone with dashboard access (main admins included): shown in Team &
-- access, on assigned requests and in reminder emails. Access itself lives in "staff" / env.
CREATE TABLE IF NOT EXISTS staff_profiles (
  email      text PRIMARY KEY,
  name       text NOT NULL,
  phone      text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text
);
-- Lead rotation: new consultation requests are assigned in turn to active members with
-- receives_leads on (the one assigned longest ago goes next).
ALTER TABLE staff ADD COLUMN IF NOT EXISTS receives_leads boolean NOT NULL DEFAULT true;
ALTER TABLE staff ADD COLUMN IF NOT EXISTS last_lead_at timestamptz;

-- Consultation requests from /consultation (the team works these in /admin/leads).
-- No IP address or device data is stored; consent text + time are kept as the consent record.
CREATE TABLE IF NOT EXISTS leads (
  id                 uuid PRIMARY KEY,
  ref                text NOT NULL UNIQUE,
  status             text NOT NULL DEFAULT 'new',
  assigned_to        text,
  student_name       text NOT NULL,
  email              text NOT NULL,
  phone              text NOT NULL,
  destination        text NOT NULL,
  study_level        text NOT NULL,
  intake             text NOT NULL,
  co_borrower        text NOT NULL DEFAULT '',
  message            text NOT NULL DEFAULT '',
  consent_text       text NOT NULL,
  consent_at         timestamptz NOT NULL,
  source             text NOT NULL DEFAULT 'consultation-form',
  notified_at        timestamptz,
  notify_attempts    integer NOT NULL DEFAULT 0,
  confirmation_sent_at timestamptz,
  first_contacted_at timestamptz,
  reminder_sent_at   timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
-- Two-step form: 'started' = step 1 sent (contact details + consent), 'partial' = left without
-- finishing step 2 for 30+ minutes, 'complete' = both steps (or the old one-step form).
ALTER TABLE leads ADD COLUMN IF NOT EXISTS stage text NOT NULL DEFAULT 'complete';
ALTER TABLE leads ADD COLUMN IF NOT EXISTS was_partial boolean NOT NULL DEFAULT false;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS completed_at timestamptz;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS resume_token_hash text;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS resume_expires timestamptz;
CREATE INDEX IF NOT EXISTS leads_status_created ON leads (status, created_at DESC);
CREATE INDEX IF NOT EXISTS leads_stage ON leads (stage, created_at);
CREATE INDEX IF NOT EXISTS leads_email ON leads (lower(email));

CREATE TABLE IF NOT EXISTS lead_notes (
  id      serial PRIMARY KEY,
  lead_id uuid NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  at      timestamptz NOT NULL DEFAULT now(),
  author  text NOT NULL,
  kind    text NOT NULL DEFAULT 'note',
  body    text NOT NULL
);
CREATE INDEX IF NOT EXISTS lead_notes_lead ON lead_notes (lead_id, at);

-- Follow-up tasks: the team's to-do list in /admin/tasks, optionally linked to a consultation
-- request (deleting the request deletes its tasks too, for data erasure). due_at is an instant
-- shown in India time; an all-day task is stored at 00:00 India time on its day.
CREATE TABLE IF NOT EXISTS tasks (
  id          uuid PRIMARY KEY,
  lead_id     uuid REFERENCES leads(id) ON DELETE CASCADE,
  title       text NOT NULL,
  details     text NOT NULL DEFAULT '',
  kind        text NOT NULL DEFAULT 'todo',
  due_at      timestamptz,
  due_all_day boolean NOT NULL DEFAULT true,
  assigned_to text,
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  done_at     timestamptz,
  done_by     text
);
CREATE INDEX IF NOT EXISTS tasks_open_due ON tasks (due_at) WHERE done_at IS NULL;
CREATE INDEX IF NOT EXISTS tasks_open_assignee ON tasks (assigned_to, due_at) WHERE done_at IS NULL;
CREATE INDEX IF NOT EXISTS tasks_lead ON tasks (lead_id, done_at);

-- The Google Sheet copy of consultation requests was removed: its delivery queue (copies of
-- requests waiting to be sent to the Sheet) is dropped so no stray copy of personal data remains.
DROP TABLE IF EXISTS sheet_outbox;

CREATE TABLE IF NOT EXISTS audit_log (
  id      serial PRIMARY KEY,
  at      timestamptz NOT NULL DEFAULT now(),
  actor   text NOT NULL,
  action  text NOT NULL,
  post_id uuid,
  details jsonb
);

-- Repair JSON written twice-encoded by the postgres.js driver before lib/server/db.ts sent JSON
-- strings as they are: the JSON string "[]" becomes the array []. None of these columns ever
-- holds a plain string, so only double-encoded values match. Also repairs restored old backups.
UPDATE posts SET tags = (tags #>> '{}')::jsonb
  WHERE jsonb_typeof(tags) = 'string' AND (tags #>> '{}') IS JSON;
UPDATE posts SET sources = (sources #>> '{}')::jsonb
  WHERE jsonb_typeof(sources) = 'string' AND (sources #>> '{}') IS JSON;
UPDATE posts SET checks = (checks #>> '{}')::jsonb
  WHERE jsonb_typeof(checks) = 'string' AND (checks #>> '{}') IS JSON;
UPDATE post_versions SET tags = (tags #>> '{}')::jsonb
  WHERE jsonb_typeof(tags) = 'string' AND (tags #>> '{}') IS JSON;
UPDATE post_versions SET sources = (sources #>> '{}')::jsonb
  WHERE jsonb_typeof(sources) = 'string' AND (sources #>> '{}') IS JSON;
UPDATE post_versions SET checks = (checks #>> '{}')::jsonb
  WHERE jsonb_typeof(checks) = 'string' AND (checks #>> '{}') IS JSON;
UPDATE audit_log SET details = (details #>> '{}')::jsonb
  WHERE jsonb_typeof(details) = 'string' AND (details #>> '{}') IS JSON;

COMMIT;
`;
