// Small helpers for changing notes from code (calendar, chat), as normal collaborative edits.
import { store, noteName } from './vault/store.js';
import { sync } from './sync/index.js';

export const pad = (n) => String(n).padStart(2, '0');
export const dateKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const parseKey = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
export const longDate = (d) => d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });

/** Rewrite a note's text and keep disk, index, open editors and the shared document in step. */
export async function editNoteText(path, fn) {
  const cur = store.notes.get(path)?.text ?? '';
  const next = fn(cur);
  if (next === cur) return false;
  await store.save(path, next);
  store.setText(path, next);
  if (sync.enabled) await sync.setNoteText(path, next);
  store.emit('remote-text', path);
  return true;
}

/** The day a note belongs to on the calendar: a pinned `date:` property, otherwise the day it was created. */
export function noteDay(path) {
  const n = store.notes.get(path);
  const pinned = n?.fm?.date && /^\d{4}-\d{2}-\d{2}/.test(n.fm.date) ? n.fm.date.slice(0, 10) : '';
  if (pinned) return { key: pinned, pinned: true };
  const c = store.createdOf(path);
  return { key: c ? dateKey(new Date(c)) : '', pinned: false };
}

export const dailyPath = (d = new Date()) => `Daily/${dateKey(d)}.md`;

export async function ensureDaily(d = new Date()) {
  const path = dailyPath(d);
  if (!store.notes.has(path)) await store.createNote(path, `# ${longDate(d)}\n\n`);
  return path;
}

/** Set or replace a property in the note's leading --- block. */
export function withProperty(text, key, value) {
  const m = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/.exec(text);
  const line = `${key}: ${value}`;
  if (!m) return `---\n${line}\n---\n${text}`;
  const lines = m[1].split(/\r?\n/);
  const i = lines.findIndex((l) => new RegExp(`^${key}\\s*:`, 'i').test(l));
  if (i >= 0) lines[i] = line; else lines.push(line);
  return `---\n${lines.join('\n')}\n---${m[2]}` + text.slice(m[0].length);
}
export function withoutProperty(text, key) {
  const m = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/.exec(text);
  if (!m) return text;
  const lines = m[1].split(/\r?\n/).filter((l) => !new RegExp(`^${key}\\s*:`, 'i').test(l));
  return (lines.length ? `---\n${lines.join('\n')}\n---${m[2]}` : '') + text.slice(m[0].length);
}
export const pinNoteToDate = (path, key) => editNoteText(path, (t) => (key ? withProperty(t, 'date', key) : withoutProperty(t, 'date')));

/** Flip a checklist item. `index` is the character offset of the line start (from the note index). */
export async function toggleTaskAt(path, index) {
  let becameDone = false;
  const changed = await editNoteText(path, (t) => {
    const end = t.indexOf('\n', index); const line = t.slice(index, end < 0 ? t.length : end);
    becameDone = !/\[[xX]\]/.test(line);
    const next = /\[[xX]\]/.test(line) ? line.replace(/\[[xX]\]/, '[ ]') : line.replace('[ ]', '[x]');
    return t.slice(0, index) + next + (end < 0 ? '' : t.slice(end));
  });
  if (changed && becameDone && sync.enabled) sync.sendPetCmd({ kind: 'event', event: 'task-done' });   // your partner's pet cheers
  return changed;
}

export const REMINDERS_NOTE = 'Reminders.md';
export async function addReminder(text, date, time) {
  const line = `- [ ] ${text.trim()} @${date}${time ? ' ' + time : ''}`;
  if (!store.notes.has(REMINDERS_NOTE)) { await store.createNote(REMINDERS_NOTE, `# Reminders\n\n${line}\n`); return; }
  await editNoteText(REMINDERS_NOTE, (t) => t.replace(/\s*$/, '') + `\n${line}\n`);
}

export { noteName };
