// The Connect page: create a shared space, join with an invite code, see who is online.
import { sync } from './index.js';
import { store } from '../vault/store.js';
import { COLORS, createSpace, joinSpace, fetchMe, renewInvite, loadConfig } from './engine.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const DEF_KEY = 'burrow.sync.defaults';
const defaults = () => { try { return { server: '', name: '', color: COLORS[0], ...JSON.parse(localStorage.getItem(DEF_KEY) || '{}') }; } catch { return { server: '', name: '', color: COLORS[0] }; } };
const remember = (d) => { try { localStorage.setItem(DEF_KEY, JSON.stringify(d)); } catch {} };

export function renderConnectPage(host) {
  let me = null, meErr = '';
  let color = defaults().color;

  const off = sync.on((kind) => {
    if (!host.isConnected || !host.querySelector('.connect')) { off(); return; }
    if (kind === 'status' || kind === 'presence' || kind === 'config') draw();
  });

  function swatches(selected) {
    return `<div class="swatches" role="radiogroup" aria-label="Your colour">${COLORS.map((c) => `<button type="button" role="radio" aria-checked="${c === selected}" data-color="${c}" style="--c:${c}" aria-label="${c}"></button>`).join('')}</div>`;
  }

  function draw() {
    host.innerHTML = '<div class="connect"></div>';
    const root = host.querySelector('.connect');
    if (sync.enabled) drawConnected(root); else drawSetup(root);
  }

  // ---------------------------------------------------------------- not connected
  function drawSetup(root) {
    const d = defaults();
    root.innerHTML = `
      <h1>Share this vault</h1>
      <p class="lead">Burrow keeps your notes in step between two people, even when one of you is offline. You need a Burrow server that you can both reach. <a href="#" id="how">How do I get one?</a></p>
      <div class="two">
        <section class="card">
          <h3>Start a shared space</h3>
          <p class="hint">You go first. This uploads the notes in your vault, then gives you a code for your partner.</p>
          <form id="f-create" novalidate>
            <label>Server address<input name="server" type="text" placeholder="http://192.168.1.20:8787" value="${esc(d.server)}" spellcheck="false" required></label>
            <label>Your name<input name="name" type="text" value="${esc(d.name)}" maxlength="40" required></label>
            <div class="lbl">Your colour</div>${swatches(color)}
            <p class="err" role="alert" hidden></p>
            <button class="btn primary" type="submit">Create space</button>
          </form>
        </section>
        <section class="card">
          <h3>Join with a code</h3>
          <p class="hint">Your partner sends you a code like <b>K7M2Q-9XR3T</b>. Notes with the same name that differ are kept as two copies, nothing is overwritten.</p>
          <form id="f-join" novalidate>
            <label>Server address<input name="server" type="text" placeholder="http://192.168.1.20:8787" value="${esc(d.server)}" spellcheck="false" required></label>
            <label>Invite code<input name="code" type="text" placeholder="XXXXX-XXXXX" autocomplete="off" spellcheck="false" required></label>
            <label>Your name<input name="name" type="text" value="${esc(d.name)}" maxlength="40" required></label>
            <div class="lbl">Your colour</div>${swatches(color)}
            <p class="err" role="alert" hidden></p>
            <button class="btn primary" type="submit">Join</button>
          </form>
        </section>
      </div>
      <p class="hint" style="margin-top:14px">Connecting vault: <b>${esc(store.root)}</b></p>`;
    root.querySelector('#how').addEventListener('click', (e) => { e.preventDefault(); alert('Run the burrow-server program on a computer or small server you both can reach, then type its address here. Step by step: docs/SERVER.md in the Burrow project folder.'); });
    root.querySelectorAll('.swatches').forEach((sw) => sw.addEventListener('click', (e) => {
      const b = e.target.closest('[data-color]'); if (!b) return; color = b.dataset.color;
      root.querySelectorAll('.swatches [data-color]').forEach((x) => x.setAttribute('aria-checked', String(x.dataset.color === color)));
    }));
    const wire = (id, run) => root.querySelector(id).addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target, errEl = f.querySelector('.err'), btn = f.querySelector('button[type=submit]');
      const v = Object.fromEntries(new FormData(f));
      errEl.hidden = true;
      if (!v.server?.trim() || !v.name?.trim() || (id === '#f-join' && !v.code?.trim())) { errEl.textContent = 'Please fill in every box.'; errEl.hidden = false; return; }
      btn.disabled = true; btn.textContent = 'Working\u2026';
      try { remember({ server: v.server.trim(), name: v.name.trim(), color }); await run(v); }
      catch (err) { errEl.textContent = err.message || String(err); errEl.hidden = false; btn.disabled = false; btn.textContent = id === '#f-join' ? 'Join' : 'Create space'; }
    });
    wire('#f-create', async (v) => {
      const r = await createSpace(v.server, { display_name: v.name.trim(), color, name: 'Our Burrow' });
      await sync.configure({ serverUrl: v.server.trim(), token: r.token, spaceId: r.space_id, userId: r.user_id, name: v.name.trim(), color, spaceName: 'Our Burrow' });
      me = { invite_code: r.invite_code };
    });
    wire('#f-join', async (v) => {
      const r = await joinSpace(v.server, { invite_code: v.code, display_name: v.name.trim(), color });
      await sync.configure({ serverUrl: v.server.trim(), token: r.token, spaceId: r.space_id, userId: r.user_id, name: v.name.trim(), color, spaceName: r.space_name });
    });
  }

  // ---------------------------------------------------------------- connected
  async function refreshMe() {
    try { me = await fetchMe(sync.cfg); meErr = ''; } catch (e) { meErr = e.message; }
    if (host.querySelector('.connect')) drawConnected(host.querySelector('.connect'));
  }

  function drawConnected(root) {
    const cfg = sync.cfg; if (!cfg) return draw();
    const st = sync.status, partner = sync.partner;
    const label = { online: 'Connected', connecting: 'Connecting\u2026', offline: 'Offline. Your changes are saved and will sync when you reconnect.', error: sync.statusMsg || 'Sync problem' }[st] || st;
    const cls = st === 'online' ? 'ok' : st === 'error' ? 'bad' : 'warn';
    const members = me?.members || sync.members || [];
    const code = me?.invite_code;
    root.innerHTML = `
      <h1>Sharing</h1>
      <p class="lead">This vault is shared as <b>${esc(cfg.spaceName || 'Our Burrow')}</b>. Notes, folders and attachments stay in step on both computers.</p>
      <section class="card">
        <div class="row"><div><div class="t"><i class="sdot ${cls}"></i>${esc(label)}</div><div class="d">Server: ${esc(cfg.serverUrl)}</div></div>
          <button class="btn" id="re">Reconnect now</button></div>
        <div class="row"><div><div class="t">People</div>
          <div class="people">${members.length ? members.map((m) => `<span class="person"><i class="pcol" style="background:${esc(m.color)}"></i>${esc(m.name)}${m.id === (me?.you || sync.you) ? ' (you)' : ''}<em class="${m.online ? 'on' : ''}">${m.online ? (m.path ? 'editing ' + esc(m.path.replace(/\.md$/, '')) : 'online') : 'offline'}</em></span>`).join('') : '<span class="d">Loading\u2026</span>'}</div></div></div>
        ${meErr ? `<p class="err" role="alert">${esc(meErr)}</p>` : ''}
      </section>
      ${members.length < 2 ? `<section class="card"><h3>Invite your partner</h3>
        <p class="hint">Send them this code. They choose <b>Join with a code</b> on this page. It works once and expires in 7 days.</p>
        <div class="invite"><code id="code">${esc(code || '\u2026')}</code><button class="btn" id="copy">Copy</button><button class="btn" id="renew">New code</button></div>
        <p class="hint" style="margin-bottom:0">They also need the server address: <b>${esc(cfg.serverUrl)}</b></p></section>` : ''}
      <section class="card"><h3>This device</h3>
        <p class="hint">Disconnecting stops syncing and forgets the link. Your notes stay exactly as they are on this computer.</p>
        <button class="btn danger-o" id="dis">Disconnect this vault</button></section>`;
    root.querySelector('#re').onclick = () => sync.reconnectNow();
    root.querySelector('#copy')?.addEventListener('click', async (e) => { try { await navigator.clipboard.writeText(code || ''); e.target.textContent = 'Copied'; setTimeout(() => (e.target.textContent = 'Copy'), 1500); } catch {} });
    root.querySelector('#renew')?.addEventListener('click', async () => { try { const r = await renewInvite(cfg); me = { ...(me || {}), invite_code: r.invite_code }; drawConnected(root); } catch (e) { meErr = e.message; drawConnected(root); } });
    root.querySelector('#dis').onclick = async () => { if (confirm('Disconnect this vault from the shared space? Your notes stay on this computer.')) { me = null; await sync.disconnect(); } };
    if (!me || !me.members) setTimeout(refreshMe, 0);
  }

  draw();
}
