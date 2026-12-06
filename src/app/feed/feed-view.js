import { sync } from '../sync/index.js';
import { STORY_COLORS, STORY_MS } from './store.js';
import { contextMenu, confirmBox, toast, esc } from '../vault/dialogs.js';

const ICON = {
  heart: '<path d="M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.4a4.3 4.3 0 0 1 7.5 2.4C19.5 15.4 12 20 12 20z"/>',
  comment: '<path d="M4 6a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3h-6l-5 4v-4H7a3 3 0 0 1-3-3z"/>',
  more: '<path d="M6 12h.01M12 12h.01M18 12h.01"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  trash: '<path d="M5 7h14M10 7V4.5h4V7M7 7l1 13h8l1-13"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  multi: '<rect x="8" y="3.5" width="12.5" height="12.5" rx="2.5"/><path d="M5 8v9.5A2.5 2.5 0 0 0 7.5 20H16"/>',
};
const svg = (n, cls = '') => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICON[n]}</svg>`;
const ago = (ts) => {
  const s = (Date.now() - ts) / 1000;
  if (s < 60) return 'just now'; if (s < 3600) return Math.floor(s / 60) + ' min ago'; if (s < 86400) return Math.floor(s / 3600) + ' h ago';
  if (s < 7 * 86400) return Math.floor(s / 86400) + ' d ago';
  return new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric', year: new Date(ts).getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined });
};
const clock = (ts) => new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
function captionHtml(t) {
  return esc(t).replace(/(^|\s)#([\p{L}\p{N}_\-]+)/gu, '$1<a href="#" data-tag="$2">#$2</a>').replace(/https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)]/g, (u) => `<a href="#" data-url="${u}">${u}</a>`).replace(/\n/g, '<br>');
}

export function createFeed({ onSearch, onOpenUrl }) {
  const feed = sync.feed, chat = sync.chat;
  const el = document.createElement('div');
  el.className = 'fd';
  el.innerHTML = `
    <header class="fd-head">
      <h1>Feed</h1>
      <div class="seg" role="tablist" aria-label="Feed view"><button role="tab" data-t="feed" aria-selected="true">Feed</button><button role="tab" data-t="profiles" aria-selected="false">Profiles</button></div>
      <span class="grow"></span>
      <button class="btn" id="fd-story-add">Add story</button>
      <button class="btn primary" id="fd-new">New post</button>
    </header>
    <div class="fd-scroll" id="fd-scroll"><div class="fd-col" id="fd-col"></div></div>
    <div class="fd-empty" id="fd-off" hidden></div>`;
  const $ = (s) => el.querySelector(s);
  const host = () => document.getElementById('window');
  let tab = 'feed', person = '', expanded = new Set();
  const visible = () => el.isConnected && el.offsetParent !== null;
  const me = () => feed.me;
  const partnerId = () => sync.partner?.id || '';
  const avatar = (id, size = '') => `<i class="av ${size}" style="background:${esc(feed.colorOf(id))}">${esc(feed.nameOf(id).slice(0, 1).toUpperCase())}</i>`;

  // ================================================================ rendering
  function hydrate(root) {
    root.querySelectorAll('img[data-hash]:not([src])').forEach((img) => {
      chat.url(img.dataset.hash, img.dataset.mime).then((u) => { img.src = u; }).catch(() => { img.alt = 'Photo unavailable'; img.closest('.fd-slide, .fd-tile')?.classList.add('broken'); });
    });
  }

  function storiesRow() {
    const users = [me(), partnerId()].filter(Boolean);
    return `<div class="fd-stories" role="list" aria-label="Stories">${users.map((id) => {
      const act = feed.activeStories(id), unseen = feed.hasUnseen(id);
      const ring = !act.length ? 'none' : id === me() ? 'mine' : unseen ? 'new' : 'seen';
      return `<div class="fd-sitem" role="listitem"><button type="button" class="fd-story" data-story-user="${esc(id)}" aria-label="${id === me() ? 'Your story' : esc(feed.nameOf(id)) + "'s story"}${unseen ? ', new' : ''}"><span class="ring ${ring}">${avatar(id, 'lg')}</span>${id === me() ? `<span class="plus" data-add-story="1" role="button" aria-label="Add to your story">${svg('plus')}</span>` : ''}</button><small>${id === me() ? 'Your story' : esc(feed.nameOf(id))}</small></div>`;
    }).join('')}</div>`;
  }

  function postHtml(p, { modal = false } = {}) {
    const mine = p.from === me();
    const likes = p.likes.length, liked = p.likes.includes(me());
    const cs = feed.commentsFor(p.id);
    const showAll = expanded.has(p.id) || modal;
    const shown = showAll ? cs : cs.slice(-3);
    const first = p.att[0];
    const media = p.att.length ? `<div class="fd-media" data-n="${p.att.length}"><div class="fd-slides" tabindex="0" aria-label="Photos">${p.att.map((a, i) => `<button type="button" class="fd-slide" data-photo="${p.id}:${i}" style="aspect-ratio:${a.w && a.h ? Math.min(1.9, Math.max(0.75, a.w / a.h)) : 1.25}" aria-label="Open photo ${i + 1} of ${p.att.length}"><img data-hash="${a.thumb || a.hash}" data-mime="${a.thumb ? 'image/jpeg' : esc(a.mime)}" alt="${esc(a.name || 'Photo')}"></button>`).join('')}</div>${p.att.length > 1 ? `<div class="fd-dots" aria-hidden="true">${p.att.map((_, i) => `<i class="${i ? '' : 'on'}"></i>`).join('')}</div>` : ''}</div>` : '';
    void first;
    return `<article class="fd-post" data-post="${p.id}" aria-label="Post by ${esc(feed.nameOf(p.from))}">
      <header>${avatar(p.from)}<div class="fd-who"><b>${esc(feed.nameOf(p.from))}</b><small>${esc(ago(p.ts))}${p.edited ? ' \u00B7 edited' : ''}</small></div><span class="grow"></span>${mine ? `<button class="ib" data-a="menu" aria-label="Post options">${svg('more')}</button>` : ''}${modal ? `<button class="ib" data-a="close-modal" aria-label="Close">${svg('x')}</button>` : ''}</header>
      ${media}
      ${!p.att.length && p.caption ? `<div class="fd-textpost">${captionHtml(p.caption)}</div>` : ''}
      <div class="fd-actions"><button class="fd-like${liked ? ' on' : ''}" data-a="like" aria-pressed="${liked}" aria-label="${liked ? 'Unlike' : 'Like'}">${svg('heart')}</button><button class="fd-cbtn" data-a="focus-comment" aria-label="Comment">${svg('comment')}</button></div>
      ${likes ? `<div class="fd-likes" title="${esc(p.likes.map((id) => feed.nameOf(id)).join(', '))}">${likes} like${likes === 1 ? '' : 's'}</div>` : ''}
      ${p.att.length && p.caption ? `<div class="fd-cap"><b>${esc(feed.nameOf(p.from))}</b> ${captionHtml(p.caption)}</div>` : ''}
      <div class="fd-comments">${!showAll && cs.length > 3 ? `<button class="fd-viewall" data-a="all">View all ${cs.length} comments</button>` : ''}${shown.map((c) => `<div class="fd-comment" data-c="${c.id}"><span><b>${esc(feed.nameOf(c.from))}</b> ${captionHtml(c.text)}</span><span class="fd-cx">${c.likes.length ? `<small>${c.likes.length}</small>` : ''}<button class="fd-clike${c.likes.includes(me()) ? ' on' : ''}" data-a="clike" aria-label="Like comment" aria-pressed="${c.likes.includes(me())}">${svg('heart')}</button>${c.from === me() || p.from === me() ? `<button class="fd-cdel" data-a="cdel" aria-label="Delete comment">${svg('x')}</button>` : ''}</span></div>`).join('')}</div>
      <form class="fd-cform" data-post-form="${p.id}"><input type="text" placeholder="Add a comment" aria-label="Add a comment" maxlength="500"><button type="submit" class="btn">Post</button></form></article>`;
  }

  function profileHtml() {
    const id = person || me();
    const posts = feed.postsOf(id), act = feed.activeStories(id);
    const tile = (p) => p.att[0] ? `<button class="fd-tile" data-open-post="${p.id}" aria-label="Open post"><img data-hash="${p.att[0].thumb || p.att[0].hash}" data-mime="${p.att[0].thumb ? 'image/jpeg' : esc(p.att[0].mime)}" alt="">${p.att.length > 1 ? svg('multi', 'multi') : ''}</button>` : `<button class="fd-tile txt" data-open-post="${p.id}" aria-label="Open post"><span>${esc(p.caption.slice(0, 90))}</span></button>`;
    const arch = id === me() ? feed.archive(me()) : [];
    const people = [me(), partnerId()].filter(Boolean);
    return `<div class="fd-prof">
      <div class="fd-people" role="tablist">${people.map((x) => `<button role="tab" aria-selected="${x === id}" data-person="${esc(x)}">${avatar(x)}<span>${esc(x === me() ? 'You' : feed.nameOf(x))}</span></button>`).join('')}</div>
      <div class="fd-pinfo">${avatar(id, 'xl')}<div><h2>${esc(id === me() ? 'You' : feed.nameOf(id))}</h2><div class="fd-stats"><span><b>${posts.length}</b> post${posts.length === 1 ? '' : 's'}</span><span><b>${act.length}</b> active stor${act.length === 1 ? 'y' : 'ies'}</span></div>${act.length ? `<button class="btn" data-story-user="${esc(id)}">View story</button>` : ''}</div></div>
      <div class="fd-pgrid">${posts.length ? posts.map(tile).join('') : '<p class="muted" style="grid-column:1/-1">No posts yet.</p>'}</div>
      ${id === me() ? `<h3 class="fd-h3">Story archive</h3><p class="hint">Stories disappear for your partner after 24 hours. You keep them here.</p><div class="fd-pgrid">${arch.length ? arch.map((s) => `<button class="fd-tile${s.kind === 'text' ? ' txt' : ''}" data-archive="${s.id}" ${s.kind === 'text' ? `style="background:${esc(s.bg)}"` : ''} aria-label="Story from ${esc(new Date(s.ts).toLocaleDateString())}">${s.kind === 'image' && s.att[0] ? `<img data-hash="${s.att[0].thumb || s.att[0].hash}" data-mime="${s.att[0].thumb ? 'image/jpeg' : esc(s.att[0].mime)}" alt="">` : `<span>${esc((s.text || '').slice(0, 60))}</span>`}<small>${esc(new Date(s.ts).toLocaleDateString([], { month: 'short', day: 'numeric' }))}</small></button>`).join('') : '<p class="muted" style="grid-column:1/-1">Expired stories will appear here.</p>'}</div>` : ''}
    </div>`;
  }

  function render() {
    const on = sync.enabled;
    $('#fd-off').hidden = on; $('.fd-head').hidden = !on; $('#fd-scroll').hidden = !on;
    if (!on) {
      $('#fd-off').innerHTML = `<div class="v-empty"><h2>The feed needs a connection</h2><p>Connect this vault to your partner to share posts and stories.</p><div class="btns"><button class="btn primary" id="fd-conn">Connect</button></div></div>`;
      $('#fd-conn').onclick = () => el.dispatchEvent(new CustomEvent('connect', { bubbles: true })); return;
    }
    el.querySelectorAll('[data-t]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.t === tab)));
    const col = $('#fd-col');
    const drafts = {}; col.querySelectorAll('[data-post-form] input').forEach((i) => { if (i.value) drafts[i.closest('form').dataset.postForm] = i.value; });
    const focusedForm = document.activeElement?.closest?.('[data-post-form]')?.dataset.postForm;
    if (tab === 'feed') {
      const posts = feed.feedPosts();
      col.innerHTML = storiesRow() + (posts.length ? posts.map((p) => postHtml(p)).join('') : `<div class="v-empty" style="padding:40px 10px"><h2>Nothing here yet</h2><p>Share a photo or a thought with a new post, or add a story that lasts 24 hours.</p></div>`);
    } else col.innerHTML = profileHtml();
    col.querySelectorAll('[data-post-form] input').forEach((i) => { const k = i.closest('form').dataset.postForm; if (drafts[k]) i.value = drafts[k]; if (focusedForm === k) i.focus(); });
    hydrate(col);
    if (modalPost) renderModal();
  }

  // ================================================================ post modal
  let modalPost = null, modalEl = null;
  function openPostModal(id) {
    modalPost = id;
    modalEl = document.createElement('div'); modalEl.className = 'ov fd-modal';
    host().appendChild(modalEl);
    modalEl.tabIndex = -1; modalEl.focus();
    modalEl.addEventListener('mousedown', (e) => { if (e.target === modalEl) closeModal(); });
    modalEl.addEventListener('click', (e) => handle(e, modalEl));
    modalEl.addEventListener('submit', (e) => submitComment(e));
    modalEl.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeModal(); } });
    renderModal();
  }
  function renderModal() {
    if (!modalEl) return;
    const p = feed.posts.get(modalPost);
    if (!p || p.deleted) { closeModal(); return; }
    const draft = modalEl.querySelector('input')?.value || '';
    modalEl.innerHTML = `<div class="fd-modal-card">${postHtml(p, { modal: true })}</div>`;
    const i = modalEl.querySelector('.fd-cform input'); if (i && draft) i.value = draft;
    hydrate(modalEl);
  }
  function closeModal() { modalEl?.remove(); modalEl = null; modalPost = null; }

  // ================================================================ photo viewer
  function openPhotos(atts, index, caption) {
    let i = index;
    const o = document.createElement('div'); o.className = 'ov lb'; o.tabIndex = -1;
    o.innerHTML = `<div class="lb-top"><span id="pv-cap"></span><span class="grow"></span><button class="btn" id="pv-x">Close</button></div>${atts.length > 1 ? '<button class="lb-nav l" id="pv-p" aria-label="Previous photo">\u2039</button><button class="lb-nav r" id="pv-n" aria-label="Next photo">\u203A</button>' : ''}<img id="pv-img" alt="">`;
    host().appendChild(o);
    const show = async () => { const a = atts[i]; o.querySelector('#pv-cap').textContent = `${caption ? caption.slice(0, 80) + ' \u00B7 ' : ''}${i + 1} of ${atts.length}`; const img = o.querySelector('#pv-img'); img.removeAttribute('src'); try { img.src = await chat.url(a.hash, a.mime); } catch { img.alt = 'Could not load this photo'; } };
    const close = () => { o.remove(); window.removeEventListener('keydown', key, true); };
    const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } else if (e.key === 'ArrowLeft') { i = (i - 1 + atts.length) % atts.length; show(); } else if (e.key === 'ArrowRight') { i = (i + 1) % atts.length; show(); } };
    window.addEventListener('keydown', key, true);
    o.querySelector('#pv-x').onclick = close; o.querySelector('#pv-p') && (o.querySelector('#pv-p').onclick = () => { i = (i - 1 + atts.length) % atts.length; show(); });
    o.querySelector('#pv-n') && (o.querySelector('#pv-n').onclick = () => { i = (i + 1) % atts.length; show(); });
    o.addEventListener('mousedown', (e) => { if (e.target === o) close(); });
    show(); o.focus();
  }

  // ================================================================ interactions
  function handle(e, root) {
    const t = e.target;
    const tag = t.closest('a[data-tag]'); if (tag) { e.preventDefault(); onSearch?.('#' + tag.dataset.tag); return; }
    const url = t.closest('a[data-url]'); if (url) { e.preventDefault(); onOpenUrl?.(url.dataset.url); return; }
    const postEl = t.closest('[data-post]'); const pid = postEl?.dataset.post; const p = pid ? feed.posts.get(pid) : null;
    const a = t.closest('[data-a]')?.dataset.a;
    if (a === 'close-modal') { closeModal(); return; }
    if (a === 'like' && p) { feed.like(p.id); return; }
    if (a === 'focus-comment' && postEl) { postEl.querySelector('.fd-cform input')?.focus(); return; }
    if (a === 'all' && p) { expanded.add(p.id); render(); return; }
    if (a === 'clike') { feed.like(t.closest('[data-c]').dataset.c); return; }
    if (a === 'cdel') { feed.deleteComment(t.closest('[data-c]').dataset.c); return; }
    if (a === 'menu' && p) {
      const r = t.closest('[data-a]').getBoundingClientRect();
      contextMenu(r.left, r.bottom, [
        { label: 'Edit caption', action: () => editCaption(p) },
        { label: 'Delete post', danger: true, action: async () => { if (await confirmBox({ title: 'Delete this post?', message: 'It will be removed for both of you.', confirmLabel: 'Delete', danger: true })) feed.deletePost(p.id); } },
      ]); return;
    }
    const ph = t.closest('[data-photo]'); if (ph) { const [id, i] = ph.dataset.photo.split(':'); const pp = feed.posts.get(id); if (pp) openPhotos(pp.att, Number(i), pp.caption); return; }
    const op = t.closest('[data-open-post]'); if (op) { openPostModal(op.dataset.openPost); return; }
    const su = t.closest('[data-story-user]'); if (su) {
      if (t.closest('[data-add-story]')) { openCreator(); return; }
      const id = su.dataset.storyUser;
      if (feed.activeStories(id).length) openStories(id); else if (id === me()) openCreator();
      return;
    }
    const ar = t.closest('[data-archive]'); if (ar) { openStories(me(), { archive: true, startId: ar.dataset.archive }); return; }
    const pr = t.closest('[data-person]'); if (pr) { person = pr.dataset.person; render(); }
    void root;
  }
  el.addEventListener('click', (e) => {
    const tabBtn = e.target.closest('[data-t]'); if (tabBtn) { tab = tabBtn.dataset.t; render(); return; }
    handle(e, el);
  });
  el.addEventListener('dblclick', (e) => {
    const sl = e.target.closest('.fd-slide'); if (!sl) return;
    const p = feed.posts.get(sl.closest('[data-post]').dataset.post);
    if (p && !p.likes.includes(me())) { feed.like(p.id); const h = document.createElement('i'); h.className = 'fd-pop'; h.innerHTML = svg('heart'); sl.appendChild(h); setTimeout(() => h.remove(), 800); }
  });
  function submitComment(e) {
    const f = e.target.closest('[data-post-form]'); if (!f) return;
    e.preventDefault();
    const inp = f.querySelector('input'); const text = inp.value.trim(); if (!text) return;
    feed.comment(f.dataset.postForm, text); inp.value = '';
  }
  el.addEventListener('submit', submitComment);
  el.addEventListener('scroll', (e) => {
    const sl = e.target.closest?.('.fd-slides'); if (!sl) return;
    const idx = Math.round(sl.scrollLeft / sl.clientWidth);
    sl.closest('.fd-media').querySelectorAll('.fd-dots i').forEach((d, i) => d.classList.toggle('on', i === idx));
  }, true);
  $('#fd-new').onclick = () => openComposer();
  $('#fd-story-add').onclick = () => openCreator();

  function editCaption(p) {
    const o = document.createElement('div'); o.className = 'ov';
    o.innerHTML = `<form class="dlg" role="dialog" aria-label="Edit caption"><h3>Edit caption</h3><textarea rows="4" class="fd-ta" aria-label="Caption" maxlength="2000">${esc(p.caption)}</textarea><div class="dbtns"><button type="button" class="btn" data-x>Cancel</button><button class="btn primary">Save</button></div></form>`;
    host().appendChild(o); const ta = o.querySelector('textarea'); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
    o.querySelector('[data-x]').onclick = () => o.remove();
    o.addEventListener('mousedown', (e) => { if (e.target === o) o.remove(); });
    o.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); o.remove(); } });
    o.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); feed.editPost(p.id, ta.value); o.remove(); });
  }

  // ================================================================ new post
  function openComposer(initial = []) {
    const files = []; const o = document.createElement('div'); o.className = 'ov';
    o.innerHTML = `<form class="dlg wide fd-comp" role="dialog" aria-label="New post"><h3>New post</h3>
      <div class="fd-drop" id="c-drop" tabindex="0" role="button" aria-label="Choose photos"><b>Choose photos</b><span>or drop them here</span></div>
      <input type="file" id="c-files" accept="image/*" multiple hidden>
      <div class="fd-prev" id="c-prev"></div>
      <textarea class="fd-ta" id="c-cap" rows="3" placeholder="Write a caption (optional)" aria-label="Caption" maxlength="2000"></textarea>
      <div class="dbtns"><button type="button" class="btn" data-x>Cancel</button><button class="btn primary" id="c-go" disabled>Post</button></div></form>`;
    host().appendChild(o);
    const prev = o.querySelector('#c-prev'), go = o.querySelector('#c-go'), cap = o.querySelector('#c-cap');
    const update = () => {
      prev.innerHTML = files.map((f, i) => `<div class="fd-pthumb">${f.thumb ? `<img src="${f.thumb}" alt="">` : ''}<span>${f.status === 'prep' ? '\u2026' : ''}</span><button type="button" class="ib" data-rm="${i}" aria-label="Remove photo">${svg('x')}</button></div>`).join('');
      go.disabled = !(files.some((f) => f.status === 'ready') || cap.value.trim()) || files.some((f) => f.status === 'prep');
    };
    const add = (list) => { for (const f of list) { if (!f.type.startsWith('image/')) { toast(`${f.name} is not a photo`, 'err'); continue; } const it = { status: 'prep', thumb: URL.createObjectURL(f) }; files.push(it); chat.prepareFile(f).then((att) => { it.att = att; it.status = 'ready'; }).catch((er) => { toast(String(er.message || er), 'err'); files.splice(files.indexOf(it), 1); }).finally(update); } update(); };
    o.querySelector('#c-drop').onclick = () => o.querySelector('#c-files').click();
    o.querySelector('#c-drop').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); o.querySelector('#c-files').click(); } });
    o.querySelector('#c-files').addEventListener('change', (e) => { add([...e.target.files]); e.target.value = ''; });
    o.addEventListener('dragover', (e) => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
    o.addEventListener('drop', (e) => { const fs = [...(e.dataTransfer?.files || [])]; if (fs.length) { e.preventDefault(); add(fs); } });
    prev.addEventListener('click', (e) => { const r = e.target.closest('[data-rm]'); if (r) { files.splice(Number(r.dataset.rm), 1); update(); } });
    cap.addEventListener('input', update);
    o.querySelector('[data-x]').onclick = () => o.remove();
    o.addEventListener('mousedown', (e) => { if (e.target === o) o.remove(); });
    o.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); o.remove(); } });
    o.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); feed.post({ caption: cap.value, att: files.filter((f) => f.status === 'ready').map((f) => f.att) }); o.remove(); tab = 'feed'; render(); $('#fd-scroll').scrollTop = 0; toast('Posted'); });
    o.tabIndex = -1; add(initial); cap.focus();
  }

  // ================================================================ story creator
  function openCreator() {
    let mode = 'photo', color = STORY_COLORS[0]; const files = [];
    const o = document.createElement('div'); o.className = 'ov';
    o.innerHTML = `<form class="dlg wide" role="dialog" aria-label="Add to your story"><h3>Add to your story</h3>
      <div class="seg" role="tablist"><button type="button" role="tab" data-m="photo" aria-selected="true">Photo</button><button type="button" role="tab" data-m="text" aria-selected="false">Text</button></div>
      <div id="sc-photo"><div class="fd-drop" id="sc-drop" tabindex="0" role="button" aria-label="Choose photos"><b>Choose photos</b><span>Each photo becomes its own story</span></div><input type="file" id="sc-files" accept="image/*" multiple hidden><div class="fd-prev" id="sc-prev"></div><input class="fd-cap-in" id="sc-cap" type="text" placeholder="Caption (optional)" aria-label="Caption" maxlength="140"></div>
      <div id="sc-text" hidden><div class="sv-textcard" id="sc-card"><textarea id="sc-t" placeholder="Type something" aria-label="Story text" maxlength="180" rows="4"></textarea></div><div class="swatches" role="radiogroup" aria-label="Background colour" id="sc-sw">${STORY_COLORS.map((c, i) => `<button type="button" role="radio" aria-checked="${i === 0}" data-c="${c}" style="--c:${c}" aria-label="${c}"></button>`).join('')}</div></div>
      <p class="hint">Your partner can see it for 24 hours. You keep it in your archive.</p>
      <div class="dbtns"><button type="button" class="btn" data-x>Cancel</button><button class="btn primary" id="sc-go" disabled>Share</button></div></form>`;
    host().appendChild(o);
    const q = (s) => o.querySelector(s); const go = q('#sc-go');
    const update = () => {
      q('#sc-photo').hidden = mode !== 'photo'; q('#sc-text').hidden = mode !== 'text';
      o.querySelectorAll('[data-m]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.m === mode)));
      q('#sc-prev').innerHTML = files.map((f, i) => `<div class="fd-pthumb">${f.thumb ? `<img src="${f.thumb}" alt="">` : ''}<span>${f.status === 'prep' ? '\u2026' : ''}</span><button type="button" class="ib" data-rm="${i}" aria-label="Remove photo">${svg('x')}</button></div>`).join('');
      q('#sc-card').style.background = color;
      go.disabled = mode === 'photo' ? !(files.some((f) => f.status === 'ready')) || files.some((f) => f.status === 'prep') : !q('#sc-t').value.trim();
    };
    const add = (list) => { for (const f of list) { if (!f.type.startsWith('image/')) continue; const it = { status: 'prep', thumb: URL.createObjectURL(f) }; files.push(it); chat.prepareFile(f).then((att) => { it.att = att; it.status = 'ready'; }).catch((er) => { toast(String(er.message || er), 'err'); files.splice(files.indexOf(it), 1); }).finally(update); } update(); };
    o.querySelectorAll('[data-m]').forEach((b) => b.addEventListener('click', () => { mode = b.dataset.m; update(); }));
    q('#sc-drop').onclick = () => q('#sc-files').click();
    q('#sc-drop').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); q('#sc-files').click(); } });
    q('#sc-files').addEventListener('change', (e) => { add([...e.target.files]); e.target.value = ''; });
    q('#sc-prev').addEventListener('click', (e) => { const r = e.target.closest('[data-rm]'); if (r) { files.splice(Number(r.dataset.rm), 1); update(); } });
    q('#sc-sw').addEventListener('click', (e) => { const b = e.target.closest('[data-c]'); if (!b) return; color = b.dataset.c; q('#sc-sw').querySelectorAll('[data-c]').forEach((x) => x.setAttribute('aria-checked', String(x === b))); update(); });
    q('#sc-t').addEventListener('input', update);
    q('[data-x]').onclick = () => o.remove();
    o.addEventListener('mousedown', (e) => { if (e.target === o) o.remove(); });
    o.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); o.remove(); } });
    q('form').addEventListener('submit', (e) => {
      e.preventDefault();
      if (mode === 'photo') { for (const f of files.filter((x) => x.status === 'ready')) feed.addStory({ kind: 'image', att: [f.att], caption: q('#sc-cap').value.trim() }); }
      else feed.addStory({ kind: 'text', text: q('#sc-t').value.trim(), bg: color });
      o.remove(); render(); toast('Added to your story');
    });
    o.tabIndex = -1; o.focus();
    update();
  }

  // ================================================================ story viewer
  function openStories(userId, { archive = false, startId = '' } = {}) {
    let items = archive ? [...feed.archive(userId)].reverse() : feed.activeStories(userId);
    if (!items.length) return;
    let i = Math.max(0, items.findIndex((s) => s.id === startId));
    const SHOW = 5000;
    const o = document.createElement('div'); o.className = 'ov sv'; o.tabIndex = -1;
    host().appendChild(o);
    let raf = 0, started = 0, elapsed = 0, paused = false;
    const mineView = userId === me();
    function drawBars() {
      return `<div class="sv-bars" aria-hidden="true">${items.map((_, k) => `<span><i style="width:${k < i ? 100 : 0}%"></i></span>`).join('')}</div>`;
    }
    function show() {
      const s = items[i]; if (!s) { close(); return; }
      cancelAnimationFrame(raf); elapsed = 0; started = performance.now(); paused = false;
      if (!mineView && !archive) feed.viewStory(s.id);
      const views = Object.entries(s.views);
      o.innerHTML = `<div class="sv-card" role="dialog" aria-label="${esc(feed.nameOf(userId))}'s story">
        ${drawBars()}
        <header>${avatar(userId)}<div class="sv-who"><b>${esc(mineView ? 'Your story' : feed.nameOf(userId))}</b><small>${esc(archive ? new Date(s.ts).toLocaleString() : ago(s.ts))}</small></div><span class="grow"></span>${mineView ? `<button class="ib" data-sv="del" aria-label="Delete this story">${svg('trash', 'del')}</button>` : ''}<button class="ib" data-sv="close" aria-label="Close story">${svg('x')}</button></header>
        <div class="sv-media">${s.kind === 'text' ? `<div class="sv-textcard big" style="background:${esc(s.bg)}"><p>${esc(s.text)}</p></div>` : `<img data-hash="${s.att[0]?.hash}" data-mime="${esc(s.att[0]?.mime || 'image/jpeg')}" alt="Story photo">`}</div>
        ${s.caption ? `<div class="sv-cap">${esc(s.caption)}</div>` : ''}
        <button class="sv-zone l" data-sv="prev" aria-label="Previous story"></button><button class="sv-zone r" data-sv="next" aria-label="Next story"></button>
        <footer>${mineView ? `<div class="sv-seen">${views.length ? 'Seen by ' + esc(views.map(([id, ts]) => `${feed.nameOf(id)} at ${clock(ts)}`).join(', ')) : 'No views yet'}</div>`
          : archive ? '' : `<form class="sv-reply" id="sv-reply"><input type="text" placeholder="Reply to ${esc(feed.nameOf(userId))}" aria-label="Reply to story" maxlength="500" autocomplete="off"><button type="button" class="ib" data-sv="heart" aria-label="Send a heart">${svg('heart')}</button></form>`}</footer></div>`;
      hydrate(o);
      if (!archive || true) tick();
    }
    function tick() {
      cancelAnimationFrame(raf);
      const step = (now) => {
        if (!o.isConnected) return;
        if (!paused) elapsed += now - started;
        started = now;
        const bar = o.querySelectorAll('.sv-bars span i')[i]; if (bar) bar.style.width = Math.min(100, (elapsed / SHOW) * 100) + '%';
        if (elapsed >= SHOW) { next(); return; }
        raf = requestAnimationFrame(step);
      };
      started = performance.now(); raf = requestAnimationFrame(step);
    }
    const next = () => { if (i < items.length - 1) { i++; show(); } else close(); };
    const prev = () => { if (i > 0) { i--; show(); } else { elapsed = 0; } };
    const close = () => { cancelAnimationFrame(raf); o.remove(); window.removeEventListener('keydown', key, true); render(); };
    const key = (e) => {
      if (!o.isConnected) return;
      if (e.target?.tagName === 'INPUT' && e.key !== 'Escape') return;
      if (e.key === 'Escape') { e.stopPropagation(); close(); } else if (e.key === 'ArrowRight') next(); else if (e.key === 'ArrowLeft') prev(); else if (e.key === ' ') { e.preventDefault(); paused = !paused; }
    };
    window.addEventListener('keydown', key, true);
    const sendReply = (text) => {
      const s = items[i]; if (!text.trim()) return;
      chat.send({ text, story: { id: s.id, owner: userId, kind: s.kind, hash: s.att[0]?.thumb || s.att[0]?.hash || '', mime: s.att[0]?.thumb ? 'image/jpeg' : (s.att[0]?.mime || ''), text: s.text || '', bg: s.bg } });
      toast(`Reply sent to ${feed.nameOf(userId)} in chat`);
    };
    o.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-sv]'); if (!b) { if (e.target === o) close(); return; }
      const a = b.dataset.sv;
      if (a === 'close') close(); else if (a === 'next') next(); else if (a === 'prev') prev();
      else if (a === 'heart') sendReply('\u2764\uFE0F');
      else if (a === 'del') { paused = true; if (await confirmBox({ title: 'Delete this story?', message: 'It will be removed for both of you, including your archive.', confirmLabel: 'Delete', danger: true })) { feed.deleteStory(items[i].id); items = items.filter((_, k) => k !== i); if (!items.length) close(); else { i = Math.min(i, items.length - 1); show(); } } else paused = false; }
    });
    o.addEventListener('submit', (e) => { e.preventDefault(); const inp = o.querySelector('#sv-reply input'); sendReply(inp.value); inp.value = ''; inp.blur(); paused = false; });
    o.addEventListener('focusin', (e) => { if (e.target.tagName === 'INPUT') paused = true; });
    o.addEventListener('focusout', (e) => { if (e.target.tagName === 'INPUT') paused = false; });
    o.addEventListener('pointerdown', (e) => { if (e.target.closest('.sv-zone')) paused = true; });
    window.addEventListener('pointerup', () => { if (o.isConnected && document.activeElement?.tagName !== 'INPUT') paused = false; });
    show(); o.focus();
    return { close };
  }

  // ================================================================ wiring
  let raf2 = 0;
  const schedule = () => { if (raf2) return; raf2 = requestAnimationFrame(() => { raf2 = 0; if (visible()) { render(); feed.markVisited?.(); } }); };
  feed.on((k, d) => { if (d?.kind === 'visit') return; schedule(); });
  sync.on((k) => { if (k === 'config' || k === 'presence') schedule(); });
  setInterval(() => { if (visible() && !modalEl) render(); }, 60000);   // keep "5 min ago" and story expiry fresh

  return {
    el,
    onShow() { render(); feed.markVisited(); },
    openPost(id) { tab = 'feed'; render(); openPostModal(id); },
    openStories: (id) => openStories(id),
  };
}
