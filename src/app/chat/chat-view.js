import { invoke } from '@tauri-apps/api/core';
import { sync } from '../sync/index.js';
import { store as vstore, noteName, dirOf, baseName } from '../vault/store.js';
import { api } from '../vault/api.js';
import { urlsIn } from './store.js';
import { startRecording, canRecord } from './recorder.js';
import { pickList, contextMenu, toast, confirmBox, esc, fuzzy } from '../vault/dialogs.js';

const QUICK = ['\u{1F44D}', '\u2764\uFE0F', '\u{1F602}', '\u{1F62E}', '\u{1F622}', '\u{1F64F}'];
const ICON = {
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
  pin: '<path d="M9 4h6l-1 6 3 3H7l3-3z"/><path d="M12 13v7"/>',
  media: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><circle cx="9" cy="10" r="1.7"/><path d="M4 17l5-4.5 4 3.5 3-2.5 4 3.5"/>',
  clip: '<path d="M16.5 9.5l-6.8 6.8a2.4 2.4 0 0 1-3.4-3.4l7.2-7.2a4 4 0 0 1 5.7 5.7l-7.4 7.4"/>',
  note: '<path d="M6 3.5h8l4 4v13H6z"/><path d="M14 3.5v4h4M9 12h6M9 16h4"/>',
  mic: '<rect x="9" y="3.5" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3"/>',
  send: '<path d="M4 12l16-8-6 16-3-7z"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  reply: '<path d="M10 7L4.5 12 10 17"/><path d="M5 12h9a5 5 0 0 1 5 5v1"/>',
  smile: '<circle cx="12" cy="12" r="8.5"/><path d="M8.5 14a4 4 0 0 0 7 0M9 9.5h.01M15 9.5h.01"/>',
  more: '<path d="M6 12h.01M12 12h.01M18 12h.01"/>',
  trash: '<path d="M5 7h14M10 7V4.5h4V7M7 7l1 13h8l1-13"/>',
};
const svg = (n, cls = '') => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICON[n]}</svg>`;
const fmtTime = (ts) => new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const dayKey = (ts) => new Date(ts).toDateString();
const fmtDay = (ts) => {
  const d = new Date(ts), t = new Date(), y = new Date(Date.now() - 86400000);
  if (d.toDateString() === t.toDateString()) return 'Today';
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', ...(d.getFullYear() !== t.getFullYear() ? { year: 'numeric' } : {}) });
};
const fmtDur = (s) => { s = Math.max(0, Math.round(s || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const fmtSize = (n) => (n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
const SPEEDS = [1, 1.5, 2];

function linkify(text) {
  let h = esc(text);
  h = h.replace(/https?:\/\/[^\s<>"')\]]+[^\s<>"')\].,;:!?]/g, (u) => `<a href="#" data-url="${u}">${u}</a>`);
  h = h.replace(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g, (m, t, a) => `<a href="#" class="notelink" data-note="${t.trim()}">${a || t}</a>`);
  return h.replace(/\n/g, '<br>');
}

export function createChat({ onOpenNote, onOpenConnect }) {
  const chat = sync.chat;
  const el = document.createElement('div');
  el.className = 'chat';
  el.innerHTML = `
    <header class="c-head">
      <i class="pcol" id="c-dot"></i>
      <div class="c-who"><b id="c-name">Chat</b><small id="c-status"></small></div>
      <span class="grow"></span>
      <button class="ib" data-side="search" title="Search this chat" aria-label="Search this chat">${svg('search')}</button>
      <button class="ib" data-side="pins" title="Pinned messages" aria-label="Pinned messages">${svg('pin')}</button>
      <button class="ib" data-side="media" title="Photos, voice and files" aria-label="Photos, voice and files">${svg('media')}</button>
    </header>
    <div class="c-banner" id="c-banner" hidden></div>
    <div class="c-body">
      <section class="c-main" id="c-main">
        <div class="c-msgs" id="c-msgs" role="log" aria-live="polite" aria-label="Messages" tabindex="0"></div>
        <button class="c-jump" id="c-jump" hidden>New messages \u2193</button>
        <div class="c-typing" id="c-typing" aria-live="polite"></div>
        <div class="c-bar" id="c-reply" hidden></div>
        <div class="c-pend" id="c-pend" hidden></div>
        <div class="c-bar" id="c-prev" hidden></div>
        <form class="c-composer" id="c-comp">
          <button type="button" class="ib" id="b-attach" title="Attach photos or files" aria-label="Attach photos or files">${svg('clip')}</button>
          <button type="button" class="ib" id="b-note" title="Share a note" aria-label="Share a note">${svg('note')}</button>
          <textarea id="c-ta" rows="1" placeholder="Message" aria-label="Message" spellcheck="true"></textarea>
          <button type="button" class="ib" id="b-mic" title="Record a voice message" aria-label="Record a voice message">${svg('mic')}</button>
          <button class="ib send" id="b-send" title="Send" aria-label="Send" type="submit">${svg('send')}</button>
          <input type="file" id="c-file" multiple hidden>
        </form>
        <div class="c-rec" id="c-rec" hidden></div>
        <div class="c-dropmsg" id="c-drop" hidden>Drop to attach</div>
      </section>
      <aside class="c-side" id="c-side" hidden aria-label="Chat details"></aside>
    </div>
    <div class="c-empty" id="c-empty" hidden></div>`;
  const $ = (s) => el.querySelector(s);
  const msgsEl = $('#c-msgs'), ta = $('#c-ta');
  let limit = 120, stick = true, side = '', sideTab = { search: 'search' }, mediaTab = 'photos';
  let replyTo = null, editing = null, pending = [], cardPending = null, pv = null, dismissedUrl = '', recorder = null;
  const rendered = new Map();   // id -> { el, sig }
  const visible = () => el.isConnected && el.offsetParent !== null;

  // ================================================================ header + empty state
  function renderHeader() {
    const on = sync.enabled;
    $('#c-empty').hidden = on; $('.c-body').hidden = !on; $('.c-head').hidden = !on;
    if (!on) {
      $('#c-empty').innerHTML = `<div class="v-empty"><h2>Chat needs a connection</h2><p>Connect this vault to your partner first. Then you can message each other here, send photos and voice notes, and search everything you have said.</p><div class="btns"><button class="btn primary" id="go-connect">Connect</button></div></div>`;
      $('#go-connect').onclick = () => onOpenConnect?.();
      return;
    }
    const p = sync.partner;
    $('#c-name').textContent = p?.name || 'Your partner';
    $('#c-dot').style.background = p?.color || '#bbb';
    $('#c-status').textContent = chat.partnerTyping ? 'typing\u2026' : !p ? 'Waiting for them to join' : p.online ? 'Online' : 'Offline';
    const b = $('#c-banner');
    const off = sync.status !== 'online';
    b.hidden = !off;
    b.textContent = sync.status === 'error' ? (sync.statusMsg || 'Sync problem') : sync.status === 'connecting' ? 'Connecting\u2026' : 'You are offline. Messages are saved and will send when you reconnect.';
  }

  // ================================================================ message rendering
  function snippetOf(m) {
    if (!m) return 'Original message not available';
    if (m.deleted) return 'Deleted message';
    if (m.text) return m.text.length > 90 ? m.text.slice(0, 90) + '\u2026' : m.text;
    const a = m.att[0];
    if (a) return a.kind === 'image' ? '\u{1F4F7} Photo' : a.kind === 'voice' ? '\u{1F3A4} Voice message' : '\u{1F4CE} ' + a.name;
    return m.card ? '\u{1F4C4} ' + m.card.title : '';
  }

  function voiceHtml(m, a, i) {
    const bars = (a.wave || Array(48).fill(30)).map((v) => `<i style="height:${Math.max(8, v)}%"></i>`).join('');
    return `<div class="vp" data-vp="${m.id}:${i}" data-hash="${a.hash}" data-mime="${esc(a.mime)}" data-dur="${a.dur || 0}">
      <button type="button" class="vp-btn" data-a="play" aria-label="Play voice message">${'\u25B6'}</button>
      <div class="vp-wave" data-a="seek" role="slider" aria-label="Seek" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" tabindex="0">${bars}</div>
      <span class="vp-t">${fmtDur(a.dur)}</span>
      <button type="button" class="vp-sp" data-a="speed" aria-label="Playback speed">${speed}x</button></div>`;
  }

  function msgHtml(m, prev, lastMine) {
    const mine = m.from === chat.me;
    const day = !prev || dayKey(prev.ts) !== dayKey(m.ts);
    const grouped = prev && !day && prev.from === m.from && m.ts - prev.ts < 5 * 60000;
    let body = '';
    if (m.deleted) body = '<div class="gone">This message was deleted</div>';
    else {
      if (m.reply) { const r = chat.get(m.reply); body += `<button type="button" class="q" data-jump="${esc(m.reply)}"><b>${esc(r ? chat.nameOf(r.from) : '')}</b><span>${esc(snippetOf(r))}</span></button>`; }
      if (m.story) body += `<div class="sref">${m.story.hash ? `<img data-hash="${m.story.hash}" data-mime="${esc(m.story.mime || 'image/jpeg')}" alt="">` : `<span class="st-t" style="background:${esc(m.story.bg || '#e7a548')}">${esc((m.story.text || '').slice(0, 30))}</span>`}<b>Replied to ${m.story.owner === chat.me ? 'your' : esc(chat.nameOf(m.story.owner)) + "'s"} story</b></div>`;
      const imgs = m.att.map((a, i) => ({ a, i })).filter((x) => x.a.kind === 'image');
      if (imgs.length) body += `<div class="ims n${Math.min(imgs.length, 4)}">${imgs.map(({ a, i }) => `<button type="button" class="im" data-img="${m.id}:${i}" aria-label="Open photo ${esc(a.name)}" style="aspect-ratio:${a.w && a.h ? Math.min(2, Math.max(0.5, a.w / a.h)) : 1.3}"><img data-hash="${a.thumb || a.hash}" data-mime="${a.thumb ? 'image/jpeg' : esc(a.mime)}" alt="${esc(a.name)}"></button>`).join('')}</div>`;
      m.att.forEach((a, i) => {
        if (a.kind === 'voice') body += voiceHtml(m, a, i);
        else if (a.kind === 'file') body += `<button type="button" class="file" data-file="${m.id}:${i}" title="Save to vault"><span>\u{1F4CE}</span><span class="fn">${esc(a.name)}</span><small>${fmtSize(a.size)} \u00B7 Save to vault</small></button>`;
      });
      if (m.card) body += `<button type="button" class="ncard" data-card="${esc(m.card.path)}"><small>Note</small><b>${esc(m.card.title)}</b><span>${esc(m.card.snippet || '')}</span></button>`;
      if (m.preview) body += `<button type="button" class="pvc" data-url="${esc(m.preview.url)}">${m.preview.image ? `<img data-hash="${m.preview.image.hash}" data-mime="${esc(m.preview.image.mime)}" alt="">` : ''}<span class="pvt"><small>${esc(m.preview.site || '')}</small><b>${esc(m.preview.title || m.preview.url)}</b><span>${esc(m.preview.description || '')}</span></span></button>`;
      if (m.text) body += `<div class="txt">${linkify(m.text)}</div>`;
    }
    const rx = Object.entries(m.reactions).map(([e, who]) => `<button type="button" class="rx${who.includes(chat.me) ? ' mine' : ''}" data-emoji="${e}" title="${esc(who.map((id) => chat.nameOf(id)).join(', '))}" aria-label="${e} ${who.length}">${e} ${who.length}</button>`).join('');
    const status = mine && !m.seq ? '<span class="st">Sending\u2026</span>' : lastMine && chat.seenByPartner(m) ? '<span class="st seen">Seen</span>' : '';
    const meta = `<div class="meta">${fmtTime(m.ts)}${m.edited ? ' \u00B7 edited' : ''}${m.pinned ? ' \u00B7 \u{1F4CC}' : ''}${status ? ' \u00B7 ' : ''}${status}</div>`;
    const tools = m.deleted ? '' : `<div class="mt" role="toolbar" aria-label="Message actions"><button type="button" data-a="react" aria-label="React">${svg('smile')}</button><button type="button" data-a="reply" aria-label="Reply">${svg('reply')}</button><button type="button" data-a="more" aria-label="More">${svg('more')}</button></div>`;
    const html = `${day ? `<div class="day"><span>${esc(fmtDay(m.ts))}</span></div>` : ''}
      <div class="crow ${mine ? 'mine' : 'theirs'}${grouped ? ' grp' : ''}">
        ${mine ? '' : `<i class="av" style="background:${esc(chat.colorOf(m.from))}">${esc(chat.nameOf(m.from).slice(0, 1).toUpperCase())}</i>`}
        <div class="bub${m.deleted ? ' del' : ''}">${tools}${body}${rx ? `<div class="rxs">${rx}</div>` : ''}${meta}</div></div>`;
    const sig = [m.seq || 'p', m.edited, m.deleted, m.pinned, JSON.stringify(m.reactions), status, day, grouped, speed].join('|');
    return { html, sig };
  }

  function render({ full = false } = {}) {
    if (!sync.enabled) { renderHeader(); return; }
    renderHeader();
    const all = chat.sortedList();
    const win = all.slice(Math.max(0, all.length - limit));
    const lastMineId = [...win].reverse().find((m) => m.from === chat.me && !m.deleted)?.id;
    if (full) { msgsEl.innerHTML = ''; rendered.clear(); }
    const keep = new Set();
    if (all.length > win.length) {
      let more = msgsEl.querySelector('.earlier');
      if (!more) { more = document.createElement('button'); more.type = 'button'; more.className = 'earlier'; more.textContent = 'Show earlier messages'; msgsEl.prepend(more); }
    } else msgsEl.querySelector('.earlier')?.remove();
    let prevNode = msgsEl.querySelector('.earlier');
    win.forEach((m, i) => {
      keep.add(m.id);
      const { html, sig } = msgHtml(m, win[i - 1], m.id === lastMineId);
      let r = rendered.get(m.id);
      if (!r) { r = { el: document.createElement('div'), sig: '' }; r.el.className = 'm'; r.el.dataset.id = m.id; rendered.set(m.id, r); }
      if (r.sig !== sig) { r.el.innerHTML = html; r.sig = sig; hydrate(r.el); }
      const want = prevNode ? prevNode.nextSibling : msgsEl.firstChild;
      if (r.el !== want) msgsEl.insertBefore(r.el, want);
      prevNode = r.el;
    });
    for (const [id, r] of rendered) if (!keep.has(id)) { r.el.remove(); rendered.delete(id); }
    if (stick) scrollBottom();
    updateJump();
    renderTyping();
    if (side) renderSide();
  }

  function hydrate(root) {
    root.querySelectorAll('img[data-hash]:not([src])').forEach((img) => {
      chat.url(img.dataset.hash, img.dataset.mime).then((u) => { img.src = u; img.onload = () => { if (stick) scrollBottom(); }; }).catch(() => { img.alt = 'Photo unavailable'; img.closest('.im, .pvc')?.classList.add('broken'); });
    });
  }

  function scrollBottom() { msgsEl.scrollTop = msgsEl.scrollHeight; }
  const nearBottom = () => msgsEl.scrollHeight - msgsEl.scrollTop - msgsEl.clientHeight < 90;
  function updateJump() {
    const j = $('#c-jump'); const un = chat.unread();
    j.hidden = stick || !un; j.textContent = `${un} new message${un === 1 ? '' : 's'} \u2193`;
  }
  function renderTyping() {
    $('#c-typing').textContent = chat.partnerTyping ? `${sync.partner?.name || 'Your partner'} is typing\u2026` : '';
  }
  function maybeRead() {
    if (visible() && document.hasFocus() && stick && sync.enabled) chat.markRead();
  }

  msgsEl.addEventListener('scroll', () => {
    stick = nearBottom();
    if (msgsEl.scrollTop < 60 && chat.sortedList().length > limit) {
      const h = msgsEl.scrollHeight; limit += 100; render(); msgsEl.scrollTop = msgsEl.scrollHeight - h;
    }
    updateJump(); maybeRead();
  });
  $('#c-jump').addEventListener('click', () => { stick = true; scrollBottom(); updateJump(); maybeRead(); });

  function jumpTo(id) {
    const all = chat.sortedList(); const idx = all.findIndex((m) => m.id === id);
    if (idx < 0) { toast('That message is not available'); return; }
    if (all.length - idx > limit) { limit = all.length - idx + 20; render(); }
    const r = rendered.get(id); if (!r) return;
    stick = false;
    r.el.scrollIntoView({ block: 'center' });
    r.el.classList.remove('flash'); void r.el.offsetWidth; r.el.classList.add('flash');
  }

  // ================================================================ audio
  let speed = Number(localStorage.getItem('burrow.chat.speed')) || 1;
  const audio = new Audio();
  let cur = null;
  function vpEl(key) { return msgsEl.querySelector(`.vp[data-vp="${CSS.escape(key)}"]`); }
  function paintVp(key, frac, playing) {
    const v = vpEl(key); if (!v) return;
    const bars = v.querySelectorAll('.vp-wave i'); const n = Math.round(frac * bars.length);
    bars.forEach((b, i) => b.classList.toggle('on', i < n));
    v.querySelector('.vp-btn').textContent = playing ? '\u275A\u275A' : '\u25B6';
    v.querySelector('.vp-btn').setAttribute('aria-label', playing ? 'Pause voice message' : 'Play voice message');
    v.querySelector('.vp-wave').setAttribute('aria-valuenow', String(Math.round(frac * 100)));
  }
  audio.addEventListener('timeupdate', () => { if (!cur) return; const d = cur.dur || (isFinite(audio.duration) ? audio.duration : 0); paintVp(cur.key, d ? Math.min(1, audio.currentTime / d) : 0, !audio.paused); const t = vpEl(cur.key)?.querySelector('.vp-t'); if (t) t.textContent = fmtDur(audio.paused ? d : Math.max(0, d - audio.currentTime)); });
  audio.addEventListener('ended', () => { if (!cur) return; paintVp(cur.key, 0, false); const t = vpEl(cur.key)?.querySelector('.vp-t'); if (t) t.textContent = fmtDur(cur.dur); cur = null; });
  audio.addEventListener('pause', () => { if (cur) paintVp(cur.key, audio.currentTime / (cur.dur || audio.duration || 1), false); });
  audio.addEventListener('play', () => { if (cur) paintVp(cur.key, audio.currentTime / (cur.dur || audio.duration || 1), true); });

  async function playVoice(v, seekFrac) {
    const key = v.dataset.vp, dur = Number(v.dataset.dur) || 0;
    if (cur && cur.key === key && seekFrac === undefined) { audio.paused ? audio.play() : audio.pause(); return; }
    if (cur && cur.key !== key) { const old = cur.key; audio.pause(); paintVp(old, 0, false); const t = vpEl(old)?.querySelector('.vp-t'); if (t) t.textContent = fmtDur(cur.dur); }
    if (!cur || cur.key !== key) {
      cur = { key, dur };
      try { audio.src = await chat.url(v.dataset.hash, v.dataset.mime); } catch { toast('Could not load that voice message', 'err'); cur = null; return; }
      await new Promise((r) => { audio.addEventListener('loadedmetadata', r, { once: true }); audio.load(); });
      if (!isFinite(audio.duration)) { audio.currentTime = 1e6; await new Promise((r) => audio.addEventListener('timeupdate', r, { once: true })); audio.currentTime = 0; }
    }
    audio.playbackRate = speed;
    if (seekFrac !== undefined) audio.currentTime = seekFrac * (dur || audio.duration || 0);
    audio.play().catch(() => {});
  }

  // ================================================================ message interactions
  msgsEl.addEventListener('click', async (e) => {
    const t = e.target;
    const row = t.closest('.m'); const id = row?.dataset.id; const m = id ? chat.get(id) : null;
    if (t.closest('.earlier')) { limit += 100; render(); return; }
    const link = t.closest('a[data-url]');
    if (link) { e.preventDefault(); api.openUrl(link.dataset.url).catch((er) => toast(String(er), 'err')); return; }
    const nl = t.closest('a[data-note]');
    if (nl) { e.preventDefault(); const p = vstore.resolve(nl.dataset.note); if (p) onOpenNote?.(p); else toast(`"${nl.dataset.note}" is not in your vault`); return; }
    const pvc = t.closest('.pvc'); if (pvc) { api.openUrl(pvc.dataset.url).catch((er) => toast(String(er), 'err')); return; }
    const q = t.closest('.q'); if (q) { jumpTo(q.dataset.jump); return; }
    const card = t.closest('.ncard'); if (card) { const p = card.dataset.card; if (vstore.notes.has(p)) onOpenNote?.(p); else toast('That note is not in your vault yet'); return; }
    const im = t.closest('.im'); if (im) { openLightbox(im.dataset.img.split(':')[0], Number(im.dataset.img.split(':')[1])); return; }
    const file = t.closest('.file'); if (file) { const [mid, i] = file.dataset.file.split(':'); saveToVault(chat.get(mid)?.att[Number(i)]); return; }
    const rx = t.closest('.rx'); if (rx && m) { chat.react(m.id, rx.dataset.emoji); return; }
    const vp = t.closest('.vp');
    if (vp) {
      const a = t.closest('[data-a]')?.dataset.a;
      if (a === 'play') playVoice(vp);
      else if (a === 'speed') { speed = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]; localStorage.setItem('burrow.chat.speed', String(speed)); audio.playbackRate = speed; msgsEl.querySelectorAll('.vp-sp').forEach((b) => (b.textContent = speed + 'x')); }
      else if (a === 'seek') { const r = t.closest('.vp-wave').getBoundingClientRect(); playVoice(vp, Math.min(1, Math.max(0, (e.clientX - r.left) / r.width))); }
      return;
    }
    const act = t.closest('[data-a]')?.dataset.a;
    if (act && m) {
      if (act === 'reply') setReply(m.id);
      else if (act === 'react') reactMenu(e.clientX, e.clientY, m);
      else if (act === 'more') moreMenu(e.clientX, e.clientY, m);
    }
  });
  msgsEl.addEventListener('contextmenu', (e) => { const row = e.target.closest('.m'); const m = row && chat.get(row.dataset.id); if (m && !m.deleted) { e.preventDefault(); moreMenu(e.clientX, e.clientY, m); } });
  msgsEl.addEventListener('keydown', (e) => { if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && e.target.classList.contains('vp-wave')) { const vp = e.target.closest('.vp'); const f = Number(e.target.getAttribute('aria-valuenow') || 0) / 100 + (e.key === 'ArrowRight' ? 0.1 : -0.1); playVoice(vp, Math.min(1, Math.max(0, f))); } });

  function reactMenu(x, y, m) {
    contextMenu(x, y, QUICK.map((emo) => ({ label: emo + ((m.reactions[emo] || []).includes(chat.me) ? '  (remove)' : ''), action: () => chat.react(m.id, emo) })));
  }
  function moreMenu(x, y, m) {
    const mine = m.from === chat.me;
    const items = [{ label: 'Reply', action: () => setReply(m.id) }, { label: 'React\u2026', action: () => reactMenu(x, y, m) }];
    if (m.text) items.push({ label: 'Copy text', action: () => navigator.clipboard?.writeText(m.text).then(() => toast('Copied')) });
    items.push({ label: m.pinned ? 'Unpin' : 'Pin', action: () => chat.pin(m.id, !m.pinned) });
    items.push({ label: 'Save to a note\u2026', action: () => saveToNote(m) });
    if (sync.partner) items.push({ label: `Nudge ${sync.partner.name} about this`, action: () => { sync.pet.sendNudge({ kind: 'message', text: snippetOf(m), ref: { type: 'chat', id: m.id } }); toast(`Nudge sent to ${sync.partner.name}`); } });
    if (mine && m.text && !m.att.length) items.push({ label: 'Edit', action: () => startEdit(m.id) });
    if (mine) items.push('-', { label: 'Delete', danger: true, action: async () => { if (await confirmBox({ title: 'Delete this message?', message: 'It will be removed for both of you.', confirmLabel: 'Delete', danger: true })) chat.remove(m.id); } });
    contextMenu(x, y, items);
  }

  async function saveToNote(m) {
    pickList({
      placeholder: 'Choose a note to add this message to',
      items: (q) => vstore.noteList().map((n) => ({ n, s: fuzzy(q, noteName(n.path)) })).filter((r) => r.s >= 0).sort((a, b) => b.s - a.s).slice(0, 30).map((r) => ({ label: noteName(r.n.path), detail: dirOf(r.n.path), path: r.n.path })),
      onChoose: async (it) => {
        try {
          const date = new Date(m.ts).toLocaleDateString([], { month: 'short', day: 'numeric' });
          const quoted = (m.text || snippetOf(m)).split('\n').map((l) => '> ' + l).join('\n');
          const n = vstore.notes.get(it.path);
          const next = (n?.text || '').replace(/\s*$/, '') + `\n\n${quoted}\n> \u2014 ${chat.nameOf(m.from)}, ${date}\n`;
          await vstore.save(it.path, next); vstore.setText(it.path, next);
          if (sync.enabled) await sync.setNoteText(it.path, next);
          vstore.emit('remote-text', it.path);
          toast(`Added to "${noteName(it.path)}"`);
        } catch (e) { toast(`Could not add it: ${e}`, 'err'); }
      },
    });
  }

  async function saveToVault(a) {
    if (!a) return;
    try {
      const bytes = await chat.bytes(a.hash);
      let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      const name = (a.name || 'file').replace(/[\\/:*?"<>|]/g, '-').replace(/^\.+/, '');
      const rel = await api.writeBinary(vstore.root, `attachments/${name}`, btoa(bin), false);
      await vstore.refresh(); vstore.hooks?.blob?.(rel);
      toast(`Saved to ${rel}`);
    } catch (e) { toast(`Could not save: ${e}`, 'err'); }
  }

  // ================================================================ lightbox
  function openLightbox(msgId, idx) {
    const list = chat.media('photos'); let i = list.findIndex((x) => x.m.id === msgId && x.m.att[idx] === x.a);
    if (i < 0) i = 0;
    const o = document.createElement('div'); o.className = 'ov lb'; o.tabIndex = -1;
    o.innerHTML = `<div class="lb-top"><span id="lb-cap"></span><span class="grow"></span><button class="btn" id="lb-save">Save to vault</button><button class="btn" id="lb-x" aria-label="Close">Close</button></div>
      <button class="lb-nav l" id="lb-p" aria-label="Previous photo">\u2039</button><img id="lb-img" alt=""><button class="lb-nav r" id="lb-n" aria-label="Next photo">\u203A</button>`;
    document.getElementById('window').appendChild(o);
    const show = async () => {
      const { m, a } = list[i];
      o.querySelector('#lb-cap').textContent = `${chat.nameOf(m.from)} \u00B7 ${new Date(m.ts).toLocaleString()} \u00B7 ${i + 1} of ${list.length}`;
      const img = o.querySelector('#lb-img'); img.removeAttribute('src'); img.alt = a.name;
      try { img.src = await chat.url(a.hash, a.mime); } catch { img.alt = 'Could not load this photo'; }
    };
    const close = () => { o.remove(); window.removeEventListener('keydown', key, true); };
    const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } else if (e.key === 'ArrowLeft') { i = (i - 1 + list.length) % list.length; show(); } else if (e.key === 'ArrowRight') { i = (i + 1) % list.length; show(); } };
    window.addEventListener('keydown', key, true);
    o.querySelector('#lb-x').onclick = close; o.querySelector('#lb-p').onclick = () => { i = (i - 1 + list.length) % list.length; show(); }; o.querySelector('#lb-n').onclick = () => { i = (i + 1) % list.length; show(); };
    o.querySelector('#lb-save').onclick = () => saveToVault(list[i].a);
    o.addEventListener('mousedown', (e) => { if (e.target === o) close(); });
    show(); o.focus();
  }

  // ================================================================ composer
  function autosize() { ta.style.height = 'auto'; ta.style.height = Math.min(160, ta.scrollHeight) + 'px'; }
  function updateSend() { $('#b-send').disabled = !(ta.value.trim() || pending.length || cardPending) && !editing; }

  function setReply(id) { replyTo = id; editing = null; renderBars(); ta.focus(); }
  function startEdit(id) { const m = chat.get(id); if (!m) return; editing = id; replyTo = null; ta.value = m.text; autosize(); renderBars(); updateSend(); ta.focus(); }
  function renderBars() {
    const r = $('#c-reply');
    if (editing) { r.hidden = false; r.innerHTML = `<span><b>Editing message</b></span><button type="button" class="ib" data-x="edit" aria-label="Cancel editing">${svg('x')}</button>`; }
    else if (replyTo) { const m = chat.get(replyTo); r.hidden = false; r.innerHTML = `<span>Replying to <b>${esc(m ? chat.nameOf(m.from) : '')}</b>: ${esc(snippetOf(m))}</span><button type="button" class="ib" data-x="reply" aria-label="Cancel reply">${svg('x')}</button>`; }
    else r.hidden = true;
    const p = $('#c-pend');
    p.hidden = !(pending.length || cardPending);
    p.innerHTML = pending.map((x, i) => `<div class="achip${x.status === 'err' ? ' err' : ''}">${x.thumb ? `<img src="${x.thumb}" alt="">` : '<span>\u{1F4CE}</span>'}<span class="cn">${esc(x.name)}${x.status === 'prep' ? ' \u2026' : ''}</span><button type="button" class="ib" data-x="att:${i}" aria-label="Remove ${esc(x.name)}">${svg('x')}</button></div>`).join('')
      + (cardPending ? `<div class="achip"><span>\u{1F4C4}</span><span class="cn">${esc(cardPending.title)}</span><button type="button" class="ib" data-x="card" aria-label="Remove note">${svg('x')}</button></div>` : '');
    const v = $('#c-prev');
    v.hidden = !pv || pv.status === 'none';
    if (pv && pv.status !== 'none') v.innerHTML = pv.status === 'loading' ? `<span class="muted">Getting a preview\u2026</span><button type="button" class="ib" data-x="prev" aria-label="Skip preview">${svg('x')}</button>` : `<span class="pvmini"><b>${esc(pv.data.title || pv.data.url)}</b><small>${esc(pv.data.site || '')}</small></span><button type="button" class="ib" data-x="prev" aria-label="Remove preview">${svg('x')}</button>`;
  }
  el.querySelector('.c-main').addEventListener('click', (e) => {
    const x = e.target.closest('[data-x]')?.dataset.x; if (!x) return;
    if (x === 'edit') { editing = null; ta.value = ''; autosize(); } else if (x === 'reply') replyTo = null;
    else if (x.startsWith('att:')) pending.splice(Number(x.slice(4)), 1);
    else if (x === 'card') cardPending = null;
    else if (x === 'prev') { dismissedUrl = pv?.url || ''; pv = null; }
    renderBars(); updateSend();
  });

  async function addFiles(files) {
    for (const f of files) {
      const item = { name: f.name || 'photo', status: 'prep', thumb: f.type.startsWith('image/') ? URL.createObjectURL(f) : '' };
      pending.push(item); renderBars(); updateSend();
      item.promise = chat.prepareFile(f).then((att) => { item.att = att; item.status = 'ready'; }).catch((er) => { item.status = 'err'; toast(String(er.message || er), 'err'); pending = pending.filter((p) => p !== item); }).finally(() => { renderBars(); updateSend(); });
    }
  }
  $('#b-attach').onclick = () => $('#c-file').click();
  $('#c-file').addEventListener('change', (e) => { addFiles([...e.target.files]); e.target.value = ''; });
  ta.addEventListener('paste', (e) => { const fs = [...(e.clipboardData?.files || [])]; if (fs.length) { e.preventDefault(); addFiles(fs); } });
  const main = $('#c-main');
  main.addEventListener('dragover', (e) => { if (e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); $('#c-drop').hidden = false; } });
  main.addEventListener('dragleave', (e) => { if (!main.contains(e.relatedTarget)) $('#c-drop').hidden = true; });
  main.addEventListener('drop', (e) => { $('#c-drop').hidden = true; const fs = [...(e.dataTransfer?.files || [])]; if (fs.length) { e.preventDefault(); addFiles(fs); } });

  $('#b-note').onclick = () => pickList({
    placeholder: 'Choose a note to share',
    items: (q) => vstore.noteList().map((n) => ({ n, s: fuzzy(q, noteName(n.path)) })).filter((r) => r.s >= 0).sort((a, b) => b.s - a.s).slice(0, 30).map((r) => ({ label: noteName(r.n.path), detail: dirOf(r.n.path), path: r.n.path })),
    onChoose: (it) => {
      const n = vstore.notes.get(it.path);
      const snippet = (n?.text || '').replace(/^#+\s.*\n?/, '').replace(/[#>*_`\[\]]/g, '').replace(/\s+/g, ' ').trim().slice(0, 140);
      cardPending = { path: it.path, title: noteName(it.path), snippet }; renderBars(); updateSend(); ta.focus();
    },
  });

  // link preview
  let pvTimer = null;
  function startPreview(u) {
    pv = { url: u, status: 'loading' }; renderBars();
    const mine = pv;
    mine.promise = (async () => {
      try {
        const r = await Promise.race([invoke('fetch_link_preview', { url: u }), new Promise((_, rej) => setTimeout(() => rej(new Error('slow')), 7000))]);
        const image = r.image_base64 ? await chat.prepareImageBase64(r.image_base64, r.image_mime || 'image/jpeg') : null;
        if (pv !== mine) return null;
        mine.data = { url: u, title: r.title, description: r.description, site: r.site, image }; mine.status = 'ready';
      } catch { if (pv === mine) mine.status = 'none'; }
      renderBars();
      return mine.data || null;
    })();
    return mine;
  }
  function watchLinks() {
    clearTimeout(pvTimer);
    pvTimer = setTimeout(() => {
      const u = urlsIn(ta.value)[0];
      if (!u || editing) { if (pv) { pv = null; renderBars(); } return; }
      if (u === dismissedUrl || pv?.url === u) return;
      startPreview(u);
    }, 450);
  }

  let typingOff = null;
  ta.addEventListener('input', () => {
    autosize(); updateSend(); watchLinks();
    if (ta.value.trim() && !editing) { chat.setTyping(true); clearTimeout(typingOff); typingOff = setTimeout(() => chat.setTyping(false), 4000); } else chat.setTyping(false);
  });
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); doSend(); }
    else if (e.key === 'Escape') { if (editing) { editing = null; ta.value = ''; autosize(); } else replyTo = null; renderBars(); updateSend(); }
    else if (e.key === 'ArrowUp' && !ta.value) { const mine = [...chat.sortedList()].reverse().find((m) => m.from === chat.me && !m.deleted && m.text && !m.att.length); if (mine) { e.preventDefault(); startEdit(mine.id); } }
  });
  $('#c-comp').addEventListener('submit', (e) => { e.preventDefault(); doSend(); });

  async function doSend() {
    if (!sync.enabled) return;
    const text = ta.value;
    if (editing) { chat.edit(editing, text); editing = null; ta.value = ''; autosize(); renderBars(); updateSend(); return; }
    if (pending.some((p) => p.status === 'prep')) await Promise.all(pending.map((p) => p.promise));
    const att = pending.filter((p) => p.status === 'ready').map((p) => p.att);
    if (!text.trim() && !att.length && !cardPending) return;
    let preview = null;
    clearTimeout(pvTimer);
    const firstUrl = urlsIn(text)[0];
    if (firstUrl && firstUrl !== dismissedUrl && (!pv || pv.url !== firstUrl)) startPreview(firstUrl);   // pasted and sent straight away
    if (pv && text.includes(pv.url)) {
      if (pv.status === 'loading') await Promise.race([pv.promise, new Promise((r) => setTimeout(r, 2500))]);
      if (pv.status === 'ready') preview = pv.data;
    }
    chat.send({ text, reply: replyTo, att, card: cardPending, preview });
    ta.value = ''; pending = []; cardPending = null; replyTo = null; pv = null; dismissedUrl = ''; autosize(); renderBars(); updateSend();
    chat.setTyping(false); stick = true; scrollBottom();
  }

  // ---------------------------------------------------------------- voice
  $('#b-mic').onclick = async () => {
    if (!canRecord()) { toast('Voice recording is not available here', 'err'); return; }
    const rec = $('#c-rec'); const bars = Array(40).fill(6);
    try {
      let t = 0;
      recorder = await startRecording((lv, secs) => { bars.shift(); bars.push(Math.max(6, Math.round(lv * 100))); t = secs; const w = rec.querySelector('.rec-wave'); if (w) w.innerHTML = bars.map((v) => `<i style="height:${v}%"></i>`).join(''); const tt = rec.querySelector('.rec-t'); if (tt) tt.textContent = fmtDur(secs); if (secs > 300) finishRecording(true); });
    } catch (e) { toast(e?.name === 'NotAllowedError' ? 'Allow microphone access to record a voice message' : 'Could not start the microphone', 'err'); return; }
    $('#c-comp').hidden = true; rec.hidden = false;
    rec.innerHTML = `<span class="rec-dot" aria-hidden="true"></span><span class="rec-t" role="timer">0:00</span><div class="rec-wave" aria-hidden="true"></div>
      <button type="button" class="btn" id="rec-x">Cancel</button><button type="button" class="btn primary" id="rec-ok">Send</button>`;
    rec.querySelector('#rec-x').onclick = () => finishRecording(false);
    rec.querySelector('#rec-ok').onclick = () => finishRecording(true);
    rec.querySelector('#rec-ok').focus();
  };
  async function finishRecording(send) {
    const r = recorder; if (!r) return; recorder = null;
    $('#c-rec').hidden = true; $('#c-comp').hidden = false;
    if (!send) { r.cancel(); ta.focus(); return; }
    try {
      const out = await r.stop();
      if (out.duration < 0.6) { toast('Hold on a little longer to record a message'); return; }
      const att = await chat.prepareVoice(out);
      chat.send({ att: [att], reply: replyTo }); replyTo = null; renderBars(); stick = true; scrollBottom();
    } catch (e) { toast(`Could not send the voice message: ${e}`, 'err'); }
  }
  el.addEventListener('keydown', (e) => { if (e.key === 'Escape' && recorder) { e.stopPropagation(); finishRecording(false); } });

  // ================================================================ side panel
  el.querySelectorAll('[data-side]').forEach((b) => b.addEventListener('click', () => { side = side === b.dataset.side ? '' : b.dataset.side; renderSide(); }));
  const hl = (text, terms) => { let h = esc(text); for (const t of terms) if (t) h = h.replace(new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), (x) => `<mark>${x}</mark>`); return h; };
  let sq = { q: '', from: '', has: '', after: '', before: '' };
  function renderSide() {
    const s = $('#c-side');
    s.hidden = !side;
    el.querySelectorAll('[data-side]').forEach((b) => b.classList.toggle('on', b.dataset.side === side));
    if (!side) return;
    if (side === 'search') {
      const q = [sq.q, sq.from && `from:${sq.from}`, sq.has && `has:${sq.has}`, sq.after && `after:${sq.after}`, sq.before && `before:${sq.before}`].filter(Boolean).join(' ');
      const res = q ? chat.search(q) : [];
      const terms = sq.q.toLowerCase().split(/\s+/).filter(Boolean);
      const keepFocus = document.activeElement?.id;
      s.innerHTML = `<h3>Search this chat</h3>
        <input id="s-q" type="search" placeholder="Search messages" aria-label="Search messages" value="${esc(sq.q)}" spellcheck="false">
        <div class="filters">
          <label>From<select id="s-from"><option value="">Anyone</option><option value="me"${sq.from === 'me' ? ' selected' : ''}>Me</option><option value="${esc((sync.partner?.name || 'them').toLowerCase())}"${sq.from && sq.from !== 'me' ? ' selected' : ''}>${esc(sync.partner?.name || 'Them')}</option></select></label>
          <label>Has<select id="s-has"><option value="">Anything</option>${['image', 'voice', 'link', 'file', 'note', 'pin'].map((h) => `<option value="${h}"${sq.has === h ? ' selected' : ''}>${{ image: 'Photo', voice: 'Voice message', link: 'Link', file: 'File', note: 'Shared note', pin: 'Pinned' }[h]}</option>`).join('')}</select></label>
          <label>After<input id="s-after" type="date" value="${esc(sq.after)}"></label>
          <label>Before<input id="s-before" type="date" value="${esc(sq.before)}"></label></div>
        <div class="res">${q ? (res.length ? res.slice(-80).reverse().map((m) => `<button class="hit" data-jump="${esc(m.id)}"><small>${esc(chat.nameOf(m.from))} \u00B7 ${esc(new Date(m.ts).toLocaleDateString())}</small><span>${hl(snippetOf(m), terms)}</span></button>`).join('') : '<p class="muted">Nothing found.</p>') : '<p class="muted">Type something, or pick a filter.</p>'}</div>`;
      if (keepFocus) { const f = s.querySelector('#' + keepFocus); if (f) { f.focus(); if (f.setSelectionRange && f.type === 'search') f.setSelectionRange(f.value.length, f.value.length); } }
      return;
    }
    if (side === 'pins') {
      const pins = chat.pinned();
      s.innerHTML = `<h3>Pinned messages</h3>${pins.length ? pins.map((m) => `<div class="hit"><button class="hit-b" data-jump="${esc(m.id)}"><small>${esc(chat.nameOf(m.from))} \u00B7 ${esc(new Date(m.ts).toLocaleDateString())}</small><span>${esc(snippetOf(m))}</span></button><button class="ib" data-unpin="${esc(m.id)}" aria-label="Unpin">${svg('x')}</button></div>`).join('') : '<p class="muted">Nothing is pinned. Use the \u22EF menu on a message to pin it.</p>'}`;
      return;
    }
    const tabs = ['photos', 'voice', 'files', 'links'];
    const items = chat.media(mediaTab);
    s.innerHTML = `<h3>Shared in this chat</h3><div class="seg sm" role="tablist">${tabs.map((t) => `<button role="tab" aria-selected="${t === mediaTab}" data-mt="${t}">${t[0].toUpperCase() + t.slice(1)}</button>`).join('')}</div>`
      + (mediaTab === 'photos' ? `<div class="grid">${items.slice().reverse().map(({ m, a }, i) => `<button class="gi" data-gimg="${m.id}:${m.att.indexOf(a)}" aria-label="Photo from ${esc(chat.nameOf(m.from))}"><img data-hash="${a.thumb || a.hash}" data-mime="${a.thumb ? 'image/jpeg' : esc(a.mime)}" alt=""></button>`).join('') || '<p class="muted">No photos yet.</p>'}</div>`
        : `<div class="res">${items.slice().reverse().map((x) => mediaTab === 'links' ? `<button class="hit" data-url="${esc(x.url)}"><small>${esc(chat.nameOf(x.m.from))} \u00B7 ${esc(new Date(x.m.ts).toLocaleDateString())}</small><span>${esc(x.preview?.title || x.url)}</span></button>` : `<button class="hit" data-jump="${esc(x.m.id)}"><small>${esc(chat.nameOf(x.m.from))} \u00B7 ${esc(new Date(x.m.ts).toLocaleDateString())}</small><span>${mediaTab === 'voice' ? '\u{1F3A4} Voice message \u00B7 ' + fmtDur(x.a.dur) : esc(x.a.name) + ' \u00B7 ' + fmtSize(x.a.size)}</span></button>`).join('') || `<p class="muted">Nothing here yet.</p>`}</div>`);
    hydrate(s);
  }
  $('#c-side').addEventListener('input', (e) => {
    const id = e.target.id; if (!id?.startsWith('s-')) return;
    sq[id.slice(2)] = e.target.value; renderSide();
  });
  $('#c-side').addEventListener('click', (e) => {
    const j = e.target.closest('[data-jump]'); if (j) { jumpTo(j.dataset.jump); return; }
    const u = e.target.closest('[data-unpin]'); if (u) { chat.pin(u.dataset.unpin, false); return; }
    const mt = e.target.closest('[data-mt]'); if (mt) { mediaTab = mt.dataset.mt; renderSide(); return; }
    const g = e.target.closest('[data-gimg]'); if (g) { const [id, i] = g.dataset.gimg.split(':'); openLightbox(id, Number(i)); return; }
    const l = e.target.closest('[data-url]'); if (l) api.openUrl(l.dataset.url).catch((er) => toast(String(er), 'err'));
  });
  $('#c-side').addEventListener('change', (e) => { if (e.target.id?.startsWith('s-')) { sq[e.target.id.slice(2)] = e.target.value; renderSide(); } });

  // ================================================================ wiring
  let raf = 0;
  const schedule = () => { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; if (visible()) { render(); maybeRead(); } else renderHeader(); }); };
  chat.on((kind) => { if (kind === 'typing') { renderHeader(); renderTyping(); } else schedule(); });
  sync.on((kind) => { if (kind === 'status' || kind === 'presence' || kind === 'config') { renderHeader(); if (kind === 'config') render({ full: true }); } });
  window.addEventListener('focus', () => maybeRead());
  renderHeader();

  return {
    el, jumpTo,
    onShow() { renderHeader(); if (!sync.enabled) return; stick = true; render({ full: true }); scrollBottom(); maybeRead(); setTimeout(() => ta.focus(), 0); },
    onHide() { if (recorder) finishRecording(false); audio.pause(); },
  };
}
