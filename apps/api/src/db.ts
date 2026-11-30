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
  avatar_url TEXT,
  skills_text TEXT,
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
  slots INTEGER NOT NULL DEFAULT 1,
  photos_json TEXT NOT NULL DEFAULT '[]',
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

-- 多人任务：每个参与者一行，share 在人数满时锁定（平均分配，余数给先接的人）
CREATE TABLE IF NOT EXISTS task_workers (
  task_id TEXT NOT NULL REFERENCES tasks(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  share TEXT,
  joined_at TEXT NOT NULL,
  submitted_at TEXT,
  accepted_at TEXT,
  PRIMARY KEY (task_id, user_id)
);
CREATE INDEX IF NOT EXISTS ix_task_workers_user ON task_workers(user_id);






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
  photos_json TEXT NOT NULL DEFAULT '[]',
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
  'ALTER TABLE users ADD COLUMN avatar_url TEXT',
  'ALTER TABLE users ADD COLUMN skills_text TEXT',
  'ALTER TABLE tasks ADD COLUMN cover_url TEXT',
  'ALTER TABLE tasks ADD COLUMN lng REAL',
  'ALTER TABLE tasks ADD COLUMN lat REAL',
  'ALTER TABLE tasks ADD COLUMN geo_source TEXT',
  'ALTER TABLE tasks ADD COLUMN slots INTEGER NOT NULL DEFAULT 1',
  'ALTER TABLE tasks ADD COLUMN photos_json TEXT NOT NULL DEFAULT \'[]\'',
  'ALTER TABLE activities ADD COLUMN photos_json TEXT NOT NULL DEFAULT \'[]\'',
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
