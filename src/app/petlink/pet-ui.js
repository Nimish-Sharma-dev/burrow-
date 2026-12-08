// Pet page sections that need your partner: consent and do-not-disturb, wardrobe and gifts,
// your partner's pet (with live controls), and the nudge inbox.
import { sync } from '../sync/index.js';
import { loadSettings, saveSettings } from '../../shared/settings.js';
import { loadPack, BUNDLED_ID } from '../../shared/petpack.js';
import { PetSprite } from '../../shared/sprite.js';
import { SLOTS, ITEMS, SKINS, GIFTABLE, STARTER_SKINS, artUrl, cleanOutfit, itemName } from '../../shared/cosmetics.js';
import { isDnd } from '../../shared/petlogic.js';
import { toast, askText, esc } from '../vault/dialogs.js';

const ago = (ts) => { const s = (Date.now() - ts) / 1000; return s < 60 ? 'just now' : s < 3600 ? Math.floor(s / 60) + ' min ago' : s < 86400 ? Math.floor(s / 3600) + ' h ago' : new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric' }); };

export function mountPetLink(host, { preview, bridge, openItem }) {
  let slot = 'hat';
  let partnerSprite = null, partnerPackId = '';
  const S = () => loadSettings();
  const partnerName = () => sync.partner?.name || 'your partner';

  host.innerHTML = `
    <section class="card" id="pl-settings"></section>
    <section class="card" id="pl-wardrobe"></section>
    <section class="card" id="pl-partner"></section>
    <section class="card" id="pl-inbox"></section>`;
  const $ = (s) => host.querySelector(s);

  // ================================================================ settings
  function drawSettings() {
    const s = S(), dnd = isDnd(s);
    const until = (s.dndUntil || 0) > Date.now() ? new Date(s.dndUntil).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
    $('#pl-settings').innerHTML = `<h3>Connected pet</h3>
      <p class="hint">You decide what ${esc(partnerName())} can do to your pet. Do not disturb always wins.</p>
      <div class="row"><div><div class="t">Do not disturb</div><div class="d">${dnd ? (until ? `On until ${esc(until)}. ` : 'On. ') : ''}No commands, nudges or gifts reach your pet. They wait in your inbox.</div></div>
        <div class="dndctl"><button class="btn sm" id="pl-1h">${(s.dndUntil || 0) > Date.now() ? 'Cancel timer' : 'Pause for 1 hour'}</button><label class="switch"><input type="checkbox" id="pl-dnd" ${s.dnd ? 'checked' : ''} aria-label="Do not disturb"><i></i></label></div></div>
      <div class="row"><div><div class="t">Let my partner make my pet wave, sleep and walk</div><div class="d">Short animations only. They cannot move the pet.</div></div><label class="switch"><input type="checkbox" id="pl-anim" ${s.remoteControl ? 'checked' : ''}><i></i></label></div>
      <div class="row"><div><div class="t">Let my partner call my pet to my cursor</div><div class="d">Moves the pet across your screen. Off by default.</div></div><label class="switch"><input type="checkbox" id="pl-move" ${s.remoteMove ? 'checked' : ''}><i></i></label></div>
      <div class="row"><div><div class="t">My pet reflects my partner</div><div class="d">It naps when they are offline, waves when they return, and types while they write.</div></div><label class="switch"><input type="checkbox" id="pl-mirror" ${s.presenceMirror ? 'checked' : ''}><i></i></label></div>`;
  }
  $('#pl-settings').addEventListener('change', (e) => {
    const m = { 'pl-dnd': 'dnd', 'pl-anim': 'remoteControl', 'pl-move': 'remoteMove', 'pl-mirror': 'presenceMirror' }[e.target.id];
    if (m) saveSettings({ [m]: e.target.checked }).then(drawSettings);
  });
  $('#pl-settings').addEventListener('click', (e) => { if (e.target.id === 'pl-1h') saveSettings({ dndUntil: (S().dndUntil || 0) > Date.now() ? 0 : Date.now() + 3600000 }).then(drawSettings); });

  // ================================================================ wardrobe
  function setOutfit(patch) {
    const outfit = cleanOutfit({ ...S().outfit, ...patch });
    saveSettings({ outfit });
    preview?.setOutfit(outfit);
    if (sync.enabled) sync.pet.setOutfit(outfit, S().petPack);
    drawWardrobe();
  }
  function drawWardrobe() {
    const s = S(), o = cleanOutfit(s.outfit);
    const ownedI = sync.enabled ? sync.pet.ownedItems() : new Set(Object.keys(ITEMS).filter((k) => ITEMS[k].starter));
    const ownedS = sync.enabled ? sync.pet.ownedSkins() : new Set(STARTER_SKINS);
    const gifts = sync.enabled ? sync.pet.pendingGifts() : [];
    const tabs = [...SLOTS, { id: 'skin', label: 'Skin' }];
    let grid = '';
    if (slot === 'skin') {
      grid = Object.entries(SKINS).map(([id, k]) => `<button class="wd-item${o.skin === id ? ' on' : ''}${ownedS.has(id) ? '' : ' locked'}" data-skin="${id}" ${ownedS.has(id) ? '' : 'disabled'} aria-pressed="${o.skin === id}"><span class="sw" style="background:${k.swatch}"></span><span>${esc(k.name)}</span>${ownedS.has(id) ? '' : '<small>Not yet</small>'}</button>`).join('');
    } else {
      grid = `<button class="wd-item${!o[slot] ? ' on' : ''}" data-item="" aria-pressed="${!o[slot]}"><span class="none">\u2715</span><span>None</span></button>` +
        Object.entries(ITEMS).filter(([, v]) => v.slot === slot && !v.auto).map(([id, v]) => `<button class="wd-item${o[slot] === id ? ' on' : ''}${ownedI.has(id) ? '' : ' locked'}" data-item="${id}" ${ownedI.has(id) ? '' : 'disabled'} aria-pressed="${o[slot] === id}"><img src="${artUrl(id)}" alt=""><span>${esc(v.name)}</span>${ownedI.has(id) ? '' : '<small>Ask for it</small>'}</button>`).join('');
    }
    $('#pl-wardrobe').innerHTML = `<h3>Wardrobe</h3>
      ${gifts.map((g) => `<div class="wd-gift"><span class="gi">\u{1F381}</span><div><b>${esc(sync.pet.nameOf(g.from))} sent you ${esc(sync.pet.itemLabel(g.item))}</b>${g.note ? `<div class="d">\u201C${esc(g.note)}\u201D</div>` : ''}</div><div class="gb"><button class="btn primary sm" data-gift="${g.id}" data-do="wear">Accept and wear</button><button class="btn sm" data-gift="${g.id}" data-do="keep">Accept</button><button class="btn sm" data-gift="${g.id}" data-do="no">No thanks</button></div></div>`).join('')}
      <p class="hint">Try things on in the preview. Your outfit shows on your pet and on ${esc(partnerName())}'s screen.</p>
      <div class="seg wd-tabs" role="tablist">${tabs.map((t) => `<button role="tab" aria-selected="${t.id === slot}" data-slot="${t.id}">${esc(t.label)}</button>`).join('')}</div>
      <div class="wd-grid">${grid}</div>
      <div class="row"><div><div class="t">Mood items</div><div class="d">A night cap while it sleeps and a party hat when it celebrates, if its hat slot is empty.</div></div><label class="switch"><input type="checkbox" id="wd-mood" ${o.mood ? 'checked' : ''}><i></i></label></div>
      ${sync.enabled && sync.partner ? giftBox() : ''}`;
  }
  function partnerOwns(item) {
    if (String(item).startsWith('skin:')) return STARTER_SKINS.includes(item.slice(5)) || sync.pet.sentGifts().some((g) => g.item === item && g.status !== 'declined');
    return ITEMS[item]?.starter || sync.pet.sentGifts().some((g) => g.item === item && g.status !== 'declined');
  }
  function giftBox() {
    const items = [...GIFTABLE, ...Object.keys(SKINS).filter((k) => !STARTER_SKINS.includes(k)).map((k) => 'skin:' + k)].filter((i) => !partnerOwns(i));
    const sent = sync.pet.sentGifts().slice(0, 4);
    return `<h4 class="wd-h">Send ${esc(partnerName())} a gift</h4>
      <div class="wd-gifts">${items.length ? items.map((i) => `<button class="wd-gbtn" data-send="${esc(i)}" title="Send ${esc(itemName(i.replace('skin:', '')))}">${String(i).startsWith('skin:') ? `<span class="sw" style="background:${SKINS[i.slice(5)].swatch}"></span>` : `<img src="${artUrl(i)}" alt="">`}<span>${esc(sync.pet.itemLabel(i))}</span></button>`).join('') : '<p class="hint">They already have everything.</p>'}</div>
      ${sent.length ? `<div class="hint">Sent: ${sent.map((g) => `${esc(sync.pet.itemLabel(g.item))} (${g.status === 'pending' ? 'waiting' : g.status})`).join(', ')}</div>` : ''}`;
  }
  $('#pl-wardrobe').addEventListener('click', async (e) => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.dataset.slot) { slot = t.dataset.slot; drawWardrobe(); return; }
    if (t.dataset.skin) { setOutfit({ skin: t.dataset.skin }); return; }
    if (t.dataset.item !== undefined && t.classList.contains('wd-item')) { setOutfit({ [slot]: t.dataset.item }); return; }
    if (t.dataset.gift) {
      const g = sync.pet.gifts.get(t.dataset.gift); if (!g) return;
      sync.pet.answerGift(g.id, t.dataset.do !== 'no');
      if (t.dataset.do === 'wear') { if (String(g.item).startsWith('skin:')) setOutfit({ skin: g.item.slice(5) }); else setOutfit({ [ITEMS[g.item].slot]: g.item }); }
      else drawWardrobe();
      toast(t.dataset.do === 'no' ? 'Declined' : `${sync.pet.itemLabel(g.item)} added to your wardrobe`);
      return;
    }
    if (t.dataset.send) {
      const label = sync.pet.itemLabel(t.dataset.send);
      const note = await askText({ title: `Send ${label} to ${partnerName()}`, value: '', placeholder: 'A note (optional)', confirmLabel: 'Send gift' });
      if (note === null && !document.querySelector('.dlg')) { /* cancelled */ }
      if (note !== null) { sync.pet.sendGift(t.dataset.send, note); toast('Gift sent'); drawWardrobe(); }
    }
  });
  $('#pl-wardrobe').addEventListener('change', (e) => { if (e.target.id === 'wd-mood') setOutfit({ mood: e.target.checked }); });

  // ================================================================ partner
  async function drawPartnerSprite() {
    const box = $('#pp-box'); if (!box) return;
    const po = sync.enabled ? sync.pet.partnerOutfit() : null;
    const want = po?.pack || BUNDLED_ID;
    if (!partnerSprite || partnerSprite.root !== box || partnerPackId !== want) {
      const sp = new PetSprite(box); sp.footY = 0.86; sp.size = 150; partnerSprite = sp; partnerPackId = want;
      let pack = null;
      try { pack = await loadPack(want); } catch { try { pack = await loadPack(BUNDLED_ID); } catch {} }
      if (partnerSprite !== sp) return;          // the card was redrawn while the pack was loading
      if (pack) sp.setPack(pack);
    }
    partnerSprite.setOutfit(po?.outfit ? cleanOutfit(po.outfit) : null);
    partnerSprite.render(sync.partner?.online ? 'idle' : 'sleep', true);
  }
  function drawPartner() {
    if (!sync.enabled || !sync.partner) {
      $('#pl-partner').innerHTML = `<h3>Your partner's pet</h3><p class="hint">${sync.enabled ? 'Waiting for your partner to join.' : 'Connect to your partner to see their pet, wave at it, and send nudges.'}</p>`;
      partnerSprite = null; return;
    }
    const p = sync.partner, perms = bridge.partnerPerms();
    const online = !!p.online;
    let note = '';
    if (!online) note = `${p.name} is offline. Their pet is napping.`;
    else if (perms?.dnd) note = `${p.name} has Do Not Disturb on.`;
    else if (perms && !perms.anim) note = `${p.name} has paused remote control. You can still send nudges.`;
    const can = (k) => online && !perms?.dnd && (!perms || (k === 'move' ? perms.move : perms.anim));
    const btn = (id, label, kind = 'anim') => `<button class="btn" data-cmd="${id}" ${can(kind) ? '' : 'disabled'}>${label}</button>`;
    $('#pl-partner').innerHTML = `<h3>${esc(p.name)}'s pet</h3>
      <div class="pp"><div class="pp-box" id="pp-box"></div>
        <div class="pp-side"><div class="pp-status"><i class="sdot ${online ? 'ok' : 'off'}"></i>${online ? 'Online' : 'Offline'}</div>
          <div class="pp-btns">${btn('wave', 'Wave')}${btn('celebrate', 'Cheer')}${btn('sleep', 'Sleep')}${btn('walk', 'Walk')}${btn('come', 'Come closer', 'move')}${btn('home', 'Send home', 'move')}</div>
          ${note ? `<p class="hint">${esc(note)}</p>` : '<p class="hint">Come closer and Send home only work if they allow moving their pet.</p>'}</div></div>
      <form class="pp-nudge" id="pp-form"><input type="text" id="pp-text" maxlength="140" placeholder="Send a nudge to ${esc(p.name)}" aria-label="Nudge message"><button class="btn primary" type="submit">Nudge</button></form>`;
    drawPartnerSprite();
  }
  $('#pl-partner').addEventListener('click', (e) => {
    const b = e.target.closest('[data-cmd]'); if (!b) return;
    const r = bridge.sendCommand(b.dataset.cmd);
    if (!r.ok) toast(r.reason, 'err'); else toast('Sent');
  });
  $('#pl-partner').addEventListener('submit', (e) => {
    if (e.target.id !== 'pp-form') return; e.preventDefault();
    const inp = $('#pp-text'); sync.pet.sendNudge({ kind: 'ping', text: inp.value }); inp.value = ''; toast('Nudge sent');
  });

  // ================================================================ inbox
  function drawInbox() {
    const items = sync.enabled ? sync.pet.inbox().slice(0, 12) : [];
    const unread = sync.enabled ? sync.pet.unreadNudges() : 0;
    $('#pl-inbox').innerHTML = `<h3>Nudges ${unread ? `<span class="pl-badge">${unread} new</span>` : ''}</h3>` + (items.length ? `<div class="nu-list">${items.map((n) => {
      const mine = n.from === sync.pet.me;
      const what = n.kind === 'message' ? 'about a message' : n.kind === 'note' ? 'about a note' : 'nudge';
      return `<button class="nu-row${!mine && n.ts > sync.pet.lastRead ? ' new' : ''}" data-nudge="${n.id}"><i class="pcol" style="background:${esc(sync.chat.colorOf(n.from))}"></i><span class="nu-t"><b>${mine ? 'You' : esc(sync.pet.nameOf(n.from))}</b> <small>${what}</small><span>${esc(n.text || (n.kind === 'ping' ? 'Hi!' : ''))}</span></span><small>${esc(ago(n.ts))}</small></button>`;
    }).join('')}</div><button class="btn sm" id="nu-read" style="margin-top:8px">Mark all read</button>` : '<p class="hint">Nudges you send and receive show up here. To nudge about a message, use its \u22EF menu in chat. To point at a paragraph, use the command palette in a note.</p>');
  }
  $('#pl-inbox').addEventListener('click', (e) => {
    if (e.target.id === 'nu-read') { sync.pet.markRead(); return; }
    const r = e.target.closest('[data-nudge]'); if (!r) return;
    const n = sync.pet.nudges.get(r.dataset.nudge); if (n) openItem({ type: 'nudge', ...n });
  });

  // ================================================================ refresh
  const drawAll = () => { drawSettings(); drawWardrobe(); drawPartner(); drawInbox(); };
  drawAll();
  const offs = [
    sync.on((k) => { if (['config', 'presence', 'status'].includes(k)) { drawWardrobe(); drawPartner(); drawInbox(); } }),
    sync.pet.on(() => { drawWardrobe(); drawInbox(); const po = sync.pet.partnerOutfit(); if (partnerSprite && po) { if (po.pack !== partnerPackId) drawPartnerSprite(); else partnerSprite.setOutfit(cleanOutfit(po.outfit)); } }),
    bridge.on((k) => { if (k === 'perms' || k === 'partner') drawPartner(); else if (k === 'inbox') drawInbox(); }),
  ];
  return { destroy() { offs.forEach((o) => o()); }, refresh: drawAll };
}
