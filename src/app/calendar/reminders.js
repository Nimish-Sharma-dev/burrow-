// Reminders are checklist items with an @date (and optional time) in any note:
//   - [ ] Call the dentist @2026-12-05 09:30
// This watches them and calls onFire when one becomes due. Date-only reminders fire at 9:00.
import { store } from '../vault/store.js';

const KEY = 'burrow.reminders.notified';
const load = () => { try { return new Set(JSON.parse(localStorage.getItem(KEY) || '[]')); } catch { return new Set(); } };
const save = (set) => { try { localStorage.setItem(KEY, JSON.stringify([...set].slice(-600))); } catch {} };

export const dueTime = (t) => { const [y, m, d] = t.date.split('-').map(Number); const [hh, mm] = (t.time || '09:00').split(':').map(Number); return new Date(y, m - 1, d, hh, mm).getTime(); };
export const reminderKey = (path, t) => `${path}|${t.text}|${t.date}|${t.time}`;

export function allTasks() {
  const out = [];
  for (const n of store.notes.values()) for (const t of n.tasks || []) out.push({ ...t, path: n.path });
  return out;
}

export function startReminders({ onFire }) {
  const check = () => {
    if (!store.root || !store.notes.size) return;
    const now = Date.now(), seen = load(), fresh = []; let changed = false;
    for (const t of allTasks()) {
      if (t.done) continue;
      const at = dueTime(t);
      if (at > now) continue;
      const key = reminderKey(t.path, t);
      if (seen.has(key)) continue;
      seen.add(key); changed = true;
      if (now - at < 24 * 3600 * 1000) fresh.push({ ...t, key, at });   // older than a day: mark as seen without nagging
    }
    if (changed) save(seen);
    if (fresh.length) onFire(fresh.sort((a, b) => a.at - b.at));
  };
  const timer = setInterval(check, 30000);
  const off = store.on((k) => { if (k === 'reset') setTimeout(check, 1500); });
  setTimeout(check, 2500);
  return () => { clearInterval(timer); off(); };
}
