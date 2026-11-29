import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { config } from './config.ts'

mkdirSync(config.dataDir, { recursive: true })
// Test suites may use an isolated database, never the application's real data.
export const db = new DatabaseSync(process.env.NODE_ENV === 'test' && process.env.SJ_DB_PATH
  ? process.env.SJ_DB_PATH : new URL('../data/app.db', import.meta.url).pathname)

db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  xjdao_issuer TEXT,
  xjdao_sub TEXT,
  handle TEXT,
  nickname TEXT,
  bio TEXT,
  skills_json TEXT NOT NULL DEFAULT '[]',
  slots_json TEXT NOT NULL DEFAULT '[]',
  area TEXT,
  trust_score TEXT,
  trust_level TEXT,
  badge TEXT,
  is_admin INTEGER NOT NULL DEFAULT 0,
  payee_app_id TEXT,
  payee_credential TEXT,
  payee_wallet_id TEXT,
  payee_point_id TEXT,
  onboarded_at TEXT,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_users_sub ON users(xjdao_issuer, xjdao_sub);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS login_attempts (
  state TEXT PRIMARY KEY,
  verifier TEXT NOT NULL,
  redirect_to TEXT,
  expires_at TEXT NOT NULL,
  consumed_at TEXT
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  publisher_id TEXT NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  skills_json TEXT NOT NULL DEFAULT '[]',
  start_at TEXT,
  end_at TEXT,
  area TEXT,
  address TEXT,
  reward_grains TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'task',
  category TEXT,
  stock INTEGER,
  sold_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open',
  payment_id TEXT,
  reject_count INTEGER NOT NULL DEFAULT 0,
  accepted_by TEXT,
  accepted_at TEXT,
  submitted_at TEXT,
  witness_deadline TEXT,
  finished_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_tasks_status ON tasks(status, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_tasks_publisher ON tasks(publisher_id);
CREATE INDEX IF NOT EXISTS ix_tasks_worker ON tasks(accepted_by);

CREATE TABLE IF NOT EXISTS applications (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  applicant_id TEXT NOT NULL REFERENCES users(id),
  message TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_app_task_user ON applications(task_id, applicant_id);

CREATE TABLE IF NOT EXISTS submissions (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  note TEXT NOT NULL,
  photos_json TEXT NOT NULL DEFAULT '[]',
  photo_hash TEXT,
  seq INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_submissions_task ON submissions(task_id, seq);

CREATE TABLE IF NOT EXISTS escrows (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id),
  payer_id TEXT NOT NULL,
  amount TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'held',
  created_at TEXT NOT NULL,
  closed_at TEXT
);

CREATE TABLE IF NOT EXISTS rights (
  id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'other',
  price_grains TEXT NOT NULL,
  valid_until TEXT,
  usage_note TEXT,
  location TEXT,
  status TEXT NOT NULL DEFAULT 'available',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS redemptions (
  id TEXT PRIMARY KEY,
  right_id TEXT NOT NULL REFERENCES rights(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  pay_grains TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'paid',
  code TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  redeemed_at TEXT,
  redeemed_by TEXT,
  reject_reason TEXT
);
CREATE INDEX IF NOT EXISTS ix_redemptions_user ON redemptions(user_id);
CREATE INDEX IF NOT EXISTS ix_redemptions_status ON redemptions(status, expires_at);

CREATE TABLE IF NOT EXISTS rice_entries (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL,
  available_delta TEXT NOT NULL DEFAULT '0',
  frozen_delta TEXT NOT NULL DEFAULT '0',
  ref_type TEXT,
  ref_id TEXT,
  idem_key TEXT NOT NULL UNIQUE,
  memo TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_rice_user ON rice_entries(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS payment_attempts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  amount TEXT NOT NULL,
  external_order_id TEXT NOT NULL UNIQUE,
  rice_payment_id TEXT UNIQUE,
  rice_transaction_id TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending',
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  credited_at TEXT
);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  goods_id TEXT NOT NULL REFERENCES tasks(id),
  seller_id TEXT NOT NULL REFERENCES users(id),
  buyer_id TEXT NOT NULL REFERENCES users(id),
  amount TEXT NOT NULL,
  payment_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  paid_at TEXT
);
CREATE INDEX IF NOT EXISTS ix_orders_buyer ON orders(buyer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_orders_seller ON orders(seller_id, created_at DESC);

CREATE TABLE IF NOT EXISTS oauth_tokens (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  access_token TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT '',
  expires_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS posts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  ref_type TEXT NOT NULL,
  ref_id TEXT NOT NULL,
  uri TEXT,
  cid TEXT,
  post_url TEXT,
  idem_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  payee_user_id TEXT,
  amount TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  external_order_id TEXT NOT NULL UNIQUE,
  rice_payment_id TEXT UNIQUE,
  rice_transaction_id TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending',
  result_id TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  paid_at TEXT
);
CREATE INDEX IF NOT EXISTS ix_payments_user ON payments(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS mock_payments (
  id TEXT PRIMARY KEY,
  external_order_id TEXT NOT NULL UNIQUE,
  amount TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  transaction_id TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS seed_grants (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  amount TEXT NOT NULL,
  operator_id TEXT NOT NULL,
  idem_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS disputes (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id),
  opener_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  ruling TEXT,
  ruled_by TEXT,
  ruled_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  ref_type TEXT,
  ref_id TEXT,
  read_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_notif_user ON notifications(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS records (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  note TEXT NOT NULL,
  photos_json TEXT NOT NULL DEFAULT '[]',
  place TEXT,
  tags_json TEXT NOT NULL DEFAULT '[]',
  hash TEXT NOT NULL,
  ref_type TEXT,
  ref_id TEXT,
  title TEXT,
  amount TEXT,
  counterparty_id TEXT,
  role TEXT,
  source TEXT NOT NULL DEFAULT 'user',
  updated_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_records_user ON records(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_records_time ON records(created_at DESC);

CREATE TABLE IF NOT EXISTS activities (
  id TEXT PRIMARY KEY,
  organizer_id TEXT NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  start_at TEXT NOT NULL,
  end_at TEXT,
  location TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS activity_registrations (
  id TEXT PRIMARY KEY,
  activity_id TEXT NOT NULL REFERENCES activities(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  confirmed_at TEXT,
  record_id TEXT UNIQUE REFERENCES records(id),
  UNIQUE(activity_id, user_id)
);
CREATE INDEX IF NOT EXISTS ix_activity_registrations_activity ON activity_registrations(activity_id);

CREATE TABLE IF NOT EXISTS record_witness (
  id TEXT PRIMARY KEY,
  record_id TEXT NOT NULL REFERENCES records(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_witness ON record_witness(record_id, user_id);

CREATE TABLE IF NOT EXISTS uploads (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  url TEXT NOT NULL UNIQUE,
  sha256 TEXT NOT NULL,
  size INTEGER NOT NULL,
  mime TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS task_events (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  actor_id TEXT,
  kind TEXT NOT NULL,
  payload_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_task_events ON task_events(task_id, created_at);

CREATE TABLE IF NOT EXISTS share_events (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  ref_type TEXT,
  ref_id TEXT,
  action TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`)

// 轻量迁移：老库补列（SQLite 不支持 ADD COLUMN IF NOT EXISTS）
for (const ddl of [
  'ALTER TABLE tasks ADD COLUMN cover_url TEXT',
  'ALTER TABLE tasks ADD COLUMN lng REAL',
  'ALTER TABLE tasks ADD COLUMN lat REAL',
  'ALTER TABLE tasks ADD COLUMN geo_source TEXT',
  'ALTER TABLE activities ADD COLUMN end_at TEXT',
  'ALTER TABLE activities ADD COLUMN lng REAL',
  'ALTER TABLE activities ADD COLUMN lat REAL',
  'ALTER TABLE activities ADD COLUMN geo_source TEXT',
]) {
  try { db.exec(ddl) } catch { /* 已存在 */ }
}

export const nowIso = () => new Date().toISOString()
export const iso = (ms: number) => new Date(ms).toISOString()
export const uid = (p = '') => {
  const s = crypto.randomUUID().replace(/-/g, '').slice(0, 20)
  return p ? `${p}_${s}` : s
}

export function tx<T>(fn: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try { const r = fn(); db.exec('COMMIT'); return r }
  catch (e) { try { db.exec('ROLLBACK') } catch {} ; throw e }
}

const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'
export function redeemCode() {
  const pick = (n: number) =>
    Array.from({ length: n }, () => CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)]).join('')
  return `SJ-${pick(4)}-${pick(2)}`
}
