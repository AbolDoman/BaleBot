import Database from 'better-sqlite3';

const db = new Database('./bot.db');
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    bale_id   TEXT PRIMARY KEY,
    name      TEXT    DEFAULT '',
    tokens    INTEGER DEFAULT 3,
    warnings  INTEGER DEFAULT 0,
    banned    INTEGER DEFAULT 0,
    ref_code  TEXT    UNIQUE,
    referred_by TEXT,
    created_at TEXT   DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS images (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    TEXT NOT NULL,
    prompt     TEXT,
    format     TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS violations (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    TEXT NOT NULL,
    reason     TEXT,
    detail     TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  );
`);

function genRefCode() {
  return Math.random().toString(36).slice(2, 8).toUpperCase();
}

export function getUser(baleId) {
  return db.prepare('SELECT * FROM users WHERE bale_id = ?').get(String(baleId));
}

export function getOrCreateUser(baleId, name) {
  const id = String(baleId);
  let user = db.prepare('SELECT * FROM users WHERE bale_id = ?').get(id);
  if (!user) {
    let code = genRefCode();
    while (db.prepare('SELECT 1 FROM users WHERE ref_code = ?').get(code)) code = genRefCode();
    db.prepare('INSERT INTO users (bale_id, name, ref_code) VALUES (?, ?, ?)').run(id, name || '', code);
    user = db.prepare('SELECT * FROM users WHERE bale_id = ?').get(id);
  }
  return user;
}

export function deductToken(baleId) {
  db.prepare('UPDATE users SET tokens = tokens - 1 WHERE bale_id = ? AND tokens > 0').run(String(baleId));
}

export function addTokens(baleId, amount) {
  db.prepare('UPDATE users SET tokens = tokens + ? WHERE bale_id = ?').run(amount, String(baleId));
}

export function addWarning(baleId) {
  db.prepare('UPDATE users SET warnings = warnings + 1 WHERE bale_id = ?').run(String(baleId));
  return db.prepare('SELECT warnings FROM users WHERE bale_id = ?').get(String(baleId)).warnings;
}

export function banUser(baleId) {
  db.prepare('UPDATE users SET banned = 1 WHERE bale_id = ?').run(String(baleId));
}

export function logViolation(baleId, reason, detail) {
  db.prepare('INSERT INTO violations (user_id, reason, detail) VALUES (?, ?, ?)').run(String(baleId), reason, detail);
}

export function logImage(baleId, prompt, format) {
  db.prepare('INSERT INTO images (user_id, prompt, format) VALUES (?, ?, ?)').run(String(baleId), prompt, format);
}

export function applyReferral(newBaleId, refCode) {
  const TOKENS_PER_REFERRAL = Number(process.env.TOKENS_PER_REFERRAL) || 2;
  const referrer = db.prepare('SELECT * FROM users WHERE ref_code = ?').get(refCode);
  if (!referrer || referrer.bale_id === String(newBaleId)) return null;
  const alreadyUsed = db.prepare('SELECT referred_by FROM users WHERE bale_id = ?').get(String(newBaleId));
  if (alreadyUsed?.referred_by) return null;
  db.prepare('UPDATE users SET tokens = tokens + ? WHERE bale_id = ?').run(TOKENS_PER_REFERRAL, referrer.bale_id);
  db.prepare('UPDATE users SET tokens = tokens + ?, referred_by = ? WHERE bale_id = ?').run(TOKENS_PER_REFERRAL, refCode, String(newBaleId));
  return referrer;
}

export function getUserByRefCode(refCode) {
  return db.prepare('SELECT * FROM users WHERE ref_code = ?').get(refCode);
}
