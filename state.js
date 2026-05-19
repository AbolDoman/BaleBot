// نگه‌داری وضعیت مکالمه هر کاربر در حافظه
const sessions = new Map();

export function getSession(userId) {
  return sessions.get(String(userId)) ?? { step: 'idle' };
}

export function setSession(userId, data) {
  sessions.set(String(userId), data);
}

export function clearSession(userId) {
  sessions.set(String(userId), { step: 'idle' });
}
