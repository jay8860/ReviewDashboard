'use strict';
/* State, the deadline field, the four pages, the task sheet, messages, palette. */
const $ = (q, r = document) => r.querySelector(q), $$ = (q, r = document) => [...r.querySelectorAll(q)];
const icon = n => `<svg aria-hidden="true"><use href="#i-${n}"/></svg>`;
const S = { tasks: [], src: 'sample', busy: false, full: true, err: '', page: 'today', who: null, pile: null, more: {}, f: { q: '', show: 'open', who: '', block: '', dept: '', also: '', sort: 'due', dir: 1 }, view: 'list', edit: new Set(), arg: '', picked: new Set(), limit: 60, undo: [], order: [] };
const byId = id => S.tasks.find(t => t.id === id);
const open = () => S.tasks.filter(isOpen);
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ---------- people, with their tasks counted ---------- */
function officers(list = S.tasks) {
  const m = new Map();
  for (const t of list) for (const w of t.who) {
    const o = m.get(w.id) || m.set(w.id, { ...w, open: [], late: 0, soon: 0, ahead: 0, ended: [], worst: 0 }).get(w.id);
    if (isOpen(t)) { o.open.push(t); const n = left(t); if (n < 0) { o.late++; o.worst = Math.max(o.worst, -n); } else { o.ahead++; if (n <= 7) o.soon++; } }
    else o.ended.push(t);
  }
  return [...m.values()].sort((a, b) => b.late - a.late || b.soon - a.soon || b.ahead - a.ahead || a.name.localeCompare(b.name));
}
const names = t => t.who.length ? t.who.map(w => esc(w.name)).join(' and ') : t.agency ? esc(t.agency) : 'No officer named';
const mid = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), h = s.length >> 1; return s.length % 2 ? s[h] : Math.round((s[h - 1] + s[h]) / 2); };
const took = t => t.end ? Math.max(0, between(t.end, t.given)) : null;

/* ---------- changes: always local, always undoable ---------- */
let toastTimer; const TOAST = $('#toast');
function toast(text, undo) {
  const el = TOAST, host = [...$$('dialog[open]')].pop() || document.body; host.append(el);
  el.innerHTML = `<span>${esc(text)}</span>${undo ? '<button>Undo</button>' : ''}`; el.className = 'on';
  if (undo) $('button', el).onclick = () => { undo(); el.className = ''; };
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.className = '', 5200);
}
function change(ids, fn, text) {
  const was = ids.map(byId).filter(Boolean).map(t => [t, { ...t, notes: [...t.notes], who: [...t.who], files: [...t.files] }]);
  was.forEach(([t]) => { fn(t); t.mine = true; }); refresh();
  if (text) toast(text, () => { was.forEach(([t, o]) => Object.assign(t, o)); refresh(); });
}
const note = (t, s) => { t.notes = [...t.notes, { d: TODAY, t: s }]; t.heard = TODAY; };
const act = {
  done: t => { t.state = 'done'; t.end = TODAY; note(t, 'Marked complete.'); },
  check: t => { t.state = 'check'; note(t, 'Provisionally complete. Waiting for sign-off.'); },
  reopen: t => { t.state = 'open'; t.end = null; t.reason = ''; note(t, 'Opened again.'); },
  drop: (t, why) => { t.state = 'dropped'; t.end = TODAY; t.reason = why; note(t, `Closed without doing. ${why}.`); },
  move: (t, d) => { t.due = d; t.noDue = false; note(t, `Deadline moved to ${dmy(d)}.`); }
};
const later = (t, n) => plus(t.due > TODAY ? t.due : TODAY, n);
const doneOne = id => change([id], act.done, `${byId(id).no} marked complete`);
const moveOne = (id, d) => change([id], t => act.move(t, d), `${byId(id).no} moved to ${wdm(d)}`);

/* ---------- the field: every open task stands on its deadline ---------- */
const Field = {
  el: null, nodes: new Map(), bins: [], first: true,
  html() {
    return `<section class="field" id="field" aria-label="Open tasks by deadline">
      <div class="say late"><b id="nLate"></b><p id="sLate"></p></div><div class="say ahead"><b id="nAhead"></b><p id="sAhead"></p></div>
      <div class="piles" id="piles"></div><div class="axis" id="axis"></div></section>
      <p class="key">Each square is one task, marked with its officer’s initials. Round means ongoing, a folded corner means high priority. <span class="mouse">Drag a square to give it a new deadline.</span></p>`;
  },
  mount() { this.el = $('#field'); this.nodes.clear(); this.first = true; this.draw(); },
  plan(tasks, W, H, s0) {
    let s = s0; const gap = 3, pad = W > 700 ? 28 : 14, minL = W > 900 ? 330 : W > 560 ? 230 : 142;
    const days = new Map(); tasks.forEach(t => { const d = left(t); (days.get(d) || days.set(d, []).get(d)).push(t); });
    const L = [], R = []; [...days].sort((a, b) => a[0] - b[0]).forEach(([d, ts]) => (d < 0 ? L : R).push({ a: d, b: d, ts }));
    const cols = b => Math.max(Math.ceil(b.ts.length / Math.max(4, Math.floor(H / (s + gap)))), b.ts.length < 4 ? 1 : Math.round(Math.sqrt(b.ts.length / 2.6)));
    const wide = b => Math.max(cols(b) * (s + gap) - gap, b.a === b.b ? 46 : 72);
    const need = A => A.reduce((w, b) => w + wide(b), 0) + Math.max(0, A.length - 1) * 10 + 2 * pad;
    while (Math.max(minL, need(L)) + Math.max(minL, need(R)) > W) {
      let best = null;
      for (const A of [L, R]) for (let i = 0; i < A.length - 1; i++) {
        const p = A[i], q = A[i + 1], far = Math.min(Math.abs(p.a), Math.abs(q.b));
        const c = (q.a - p.b + q.b - p.a) / (3 + far) * (1 + Math.min(p.ts.length, q.ts.length) / 3) + (p.a === 0 ? 3 : 0);
        if (!best || c < best.c) best = { c, A, i };
      }
      if (!best) break;
      const { A, i } = best; A.splice(i, 2, { a: A[i].a, b: A[i + 1].b, ts: [...A[i].ts, ...A[i + 1].ts] });
    }
    const fits = () => Math.max(minL, need(L)) + Math.max(minL, need(R)) <= W * .94;
    while (s < 44) { s++; if (!fits()) { s--; break; } }
    const step = s + gap;
    const gapsOf = (A, end) => A.map((b, i) => end ? Math.sqrt((i < A.length - 1 ? A[i + 1].a : 0) - b.b) : Math.sqrt(b.a - (i ? A[i - 1].b : 0)));
    const gl = gapsOf(L, true), gr = gapsOf(R, false), sum = a => a.reduce((x, y) => x + y, 0), nl = Math.max(minL, need(L)), nr = Math.max(minL, need(R));
    const spare = Math.max(0, W - nl - nr), B = Math.round(nl + spare * (sum(gl) / ((sum(gl) + sum(gr)) || 1)) * .8);
    const run = (A, x0, x1, g, end) => {
      const free = Math.max(0, x1 - x0 - need(A) + 2 * pad), tot = sum(g) || 1; let x = x0;
      A.forEach((b, i) => { if (!end) x += free * g[i] / tot; b.x = x; b.w = wide(b); b.cols = cols(b); x += b.w + 10; if (end) x += free * g[i] / tot; });
    };
    run(L, pad, B - pad, gl, true); run(R, B + pad, W - pad, gr, false);
    return { bins: [...L, ...R], B, step, s };
  },
  draw() {
    if (!this.el || !this.el.isConnected) return;
    const list = open(), box = $('#piles'), W = this.el.clientWidth, H = box.clientHeight, s = W > 1100 ? 30 : W > 700 ? 27 : 24;
    const { bins, B, step, s: size } = this.plan(list, W, H, s); this.bins = bins; this.B = B; this.el.style.setProperty('--s', size + 'px');
    document.documentElement.style.setProperty('--split', B + 'px');
    const count = new Map(); list.forEach(t => t.who[0] && count.set(t.who[0].id, (count.get(t.who[0].id) || 0) + 1));
    const seen = new Set();
    bins.forEach((b, bi) => {
      b.ts.sort((p, q) => (count.get(q.who[0]?.id) || 0) - (count.get(p.who[0]?.id) || 0) || (p.who[0]?.id || '').localeCompare(q.who[0]?.id || '') || left(p) - left(q));
      const x0 = b.x + (b.w - (b.cols * step - 3)) / 2;
      b.ts.forEach((t, i) => {
        seen.add(t.id); let n = this.nodes.get(t.id);
        const x = Math.round(x0 + (i % b.cols) * step), y = Math.round(H - step * (Math.floor(i / b.cols) + 1));
        if (!n) {
          n = document.createElement('button'); n.tabIndex = -1; n.dataset.id = t.id; this.nodes.set(t.id, n); box.append(n);
          if (this.first && !calm) { n.style.transition = 'none'; n.style.transform = `translate(${x}px,${y - 90 - Math.random() * 160}px)`; n.style.opacity = 0; n.offsetWidth; n.style.transition = ''; n.style.transitionDelay = bi * 14 + i * 9 + 'ms'; setTimeout(() => n.style.transitionDelay = '', 1300); n.style.opacity = ''; }
        }
        const d = left(t);
        n.className = `t ${t.state === 'check' ? 'check' : d < 0 ? 'late' : d <= 3 ? 'soon' : 'ahead'}${t.high ? ' high' : ''}${t.ongoing ? ' round' : ''}`;
        n.innerHTML = t.state === 'check' ? icon('tick') : t.who.length ? esc(t.who[0].ini) : '?';
        n.setAttribute('aria-label', `${t.no}, ${dueWords(t)}`); n.style.transform = `translate(${x}px,${y}px)`;
      });
    });
    for (const [id, n] of this.nodes) if (!seen.has(id)) { this.nodes.delete(id); n.classList.add('gone'); n.style.transform += ' translateY(70px) scale(.5)'; setTimeout(() => n.remove(), 520); }
    this.first = false;
    $('#axis').innerHTML = `<span class="now" style="left:${B}px">Today</span>` + bins.map((b, i) => {
      const a = plus(TODAY, b.a), z = plus(TODAY, b.b), same = a.getMonth() === z.getMonth();
      const lab = b.a === 0 && b.b === 0 ? 'Today' : b.a === b.b ? dm(a) : same ? `${a.getDate()}–${dm(z)}` : `${dm(a)}–${dm(z)}`;
      return `<button data-pile="${b.a},${b.b}" style="left:${b.x + b.w / 2}px" aria-pressed="${S.pile === b.a + ',' + b.b}" aria-label="${lab}, ${many(b.ts.length, 'task')}"><b>${b.ts.length}</b>${lab}</button>`;
    }).join('');
    this.words(); this.light();
  },
  words(id = S.who) {
    if (!this.el || !this.el.isConnected) return;
    const list = open().filter(t => !id || has(t, id)), late = list.filter(isLate), ahead = list.filter(t => !isLate(t)), who = id && officers().find(o => o.id === id);
    const big = (A, lo, hi) => { const m = new Map(); A.forEach(t => { const d = left(t); if (d >= lo && d <= hi) m.set(d, (m.get(d) || 0) + 1); }); return [...m].sort((a, b) => b[1] - a[1])[0]; };
    const og = late.filter(t => t.ongoing).length, pl = big(late, -999, -1), pa = big(ahead, 0, 45), old = late.reduce((m, t) => Math.max(m, -left(t)), 0), whose = who ? `${esc(who.first)}: ` : '';
    $('#nLate').innerHTML = `${late.length}<i>late</i>`; $('#nAhead').innerHTML = `${ahead.length}<i>ahead</i>`;
    $('#sLate').innerHTML = !late.length ? `${whose}Nothing is late` : pl && pl[1] > 3 ? `${whose}${pl[1]} have stood since ${dm(plus(TODAY, pl[0]))}` : `${whose}The oldest by ${many(old, 'day')}`; if (og && innerWidth > 760) $('#sLate').append(`, ${og} ${og === 1 ? 'is' : 'are'} marked ongoing`);
    $('#sAhead').innerHTML = !ahead.length ? `${whose}No deadlines ahead` : pa && pa[1] > 1 ? `${whose}${pa[1]} fall due on ${wdm(plus(TODAY, pa[0]))}` : `${whose}Next on ${wdm(ahead.reduce((m, t) => t.due < m ? t.due : m, ahead[0].due))}`;
  },
  light(id = S.who) {
    const p = S.pile && S.pile.split(',').map(Number);
    for (const [k, n] of this.nodes) { const t = byId(k); n.classList.toggle('dim', !!t && ((!!id && !has(t, id)) || (!!p && (left(t) < p[0] || left(t) > p[1])))); }
    $$('#axis button').forEach(b => b.setAttribute('aria-pressed', b.dataset.pile === S.pile));
  },
  dayAt(x) {
    const b = this.bins, c = b.map(k => [k.x + k.w / 2, k]); if (x <= this.B) return 0;
    const inside = b.find(k => k.a >= 0 && x >= k.x && x <= k.x + k.w); if (inside) return inside.b;
    const R = c.filter(k => k[1].a >= 0); let px = this.B, pd = 0;
    for (const [cx, k] of R) { if (x < cx) return Math.max(0, Math.round(pd + (k.a - pd) * (x - px) / (cx - px))); px = cx; pd = k.b; }
    return Math.round(pd + (x - px) / 6);
  }
};
document.addEventListener('pointerdown', e => {
  const n = e.target.closest('.piles .t'); if (!n || e.button || e.pointerType === 'touch') return;
  const box = $('#piles').getBoundingClientRect(), x0 = e.clientX, y0 = e.clientY, base = n.style.transform; let on = false, day = 0;
  const mv = v => {
    if (!on && Math.hypot(v.clientX - x0, v.clientY - y0) < 6) return;
    if (!on) { on = true; n.classList.add('held'); tipOff(); }
    day = Field.dayAt(v.clientX - box.left); const h = Field.nodes.size && n.offsetWidth / 2;
    n.style.transform = `translate(${v.clientX - box.left - h}px,${v.clientY - box.top - h}px) scale(1.25)`;
    const tip = $('#tip'); tip.className = 'on flag'; tip.innerHTML = `Move to <b>${wdm(plus(TODAY, day))}</b>`; place(tip, v.clientX, v.clientY - 30);
  };
  const up = () => {
    removeEventListener('pointermove', mv); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); if (!on) return;
    n.classList.remove('held'); n.style.transform = base; $('#tip').className = ''; Field.quiet = Date.now(); moveOne(n.dataset.id, plus(TODAY, day));
  };
  addEventListener('pointermove', mv); addEventListener('pointerup', up); addEventListener('pointercancel', up);
});
function place(el, x, y) { const w = el.offsetWidth, h = el.offsetHeight; el.style.left = Math.min(innerWidth - w - 10, Math.max(10, x - w / 2)) + 'px'; el.style.top = (y - h < 8 ? y + 46 : y - h) + 'px'; }
const tipOff = () => $('#tip').className = '';
document.addEventListener('pointerover', e => {
  if (e.pointerType === 'touch') return;
  const n = e.target.closest('.piles .t'), o = e.target.closest('[data-hold]'), c = e.target.closest('[data-tip]');
  if (o) { Field.words(o.dataset.hold); Field.light(o.dataset.hold); }
  if (n && !n.classList.contains('held')) {
    const t = byId(n.dataset.id); if (!t) return; const r = n.getBoundingClientRect(), tip = $('#tip'); tip.className = 'on';
    tip.innerHTML = `<b>${dueWords(t)}</b> <span>${esc(t.no)}, due ${dm(t.due)}</span><p>${esc(brief(gist(t.text), 150))}</p><span>${names(t)}</span>`; place(tip, r.left + r.width / 2, r.top - 10);
  } else if (c) { const r = c.getBoundingClientRect(), tip = $('#tip'); tip.className = 'on'; tip.textContent = c.dataset.tip; place(tip, r.left + r.width / 2, r.top - 8); }
});
document.addEventListener('pointerout', e => { if (e.target.closest('.piles .t:not(.held),[data-tip]')) tipOff(); if (e.target.closest('[data-hold]')) { Field.words(); Field.light(); } });

/* ---------- shared pieces ---------- */
const dueBig = t => { if (!isOpen(t)) return `<span class="due ${t.state}">${t.state === 'done' ? icon('tick') : icon('close')}<small>${t.state === 'done' ? 'Complete' : 'Closed'}</small></span>`; if (t.noDue) return '<span class="due"><small>No deadline</small></span>'; const n = left(t); return `<span class="due ${n < 0 ? 'late' : n <= 3 ? 'soon' : 'ahead'}"><b>${Math.abs(n)}</b><small>${n < 0 ? (n === -1 ? 'day late' : 'days late') : n === 0 ? 'due today' : n === 1 ? 'day left' : 'days left'}</small></span>`; };
const heardWords = t => { const n = lastNote(t); if (!n) return 'No update yet'; if (!t.heard) return 'Update has no date'; const q = quietFor(t); return q <= 0 ? 'Updated today' : `Updated ${many(q, 'day')} ago`; };
const pics = new WeakMap(), picOf = f => { if (f && f.url) return /^image\//.test(f.type) ? f.url : ''; if (!f || !f.file || !/^image\//.test(f.type)) return ''; if (!pics.has(f.file)) pics.set(f.file, URL.createObjectURL(f.file)); return pics.get(f.file); };
const thumb = t => { const u = picOf(t.files.find(f => /^image\//.test(f.type))); return u ? `<img class="th" src="${u}" alt="">` : ''; };
const row = (t, pick) => `<li class="row${pick && S.picked.has(t.id) ? ' on' : ''}">${pick ? `<label class="pick"><input type="checkbox" data-pick="${esc(t.id)}" ${S.picked.has(t.id) ? 'checked' : ''} aria-label="Select ${esc(t.no)}"></label>` : ''}
  <button class="body" data-open="${esc(t.id)}">${dueBig(t)}<span class="what">${thumb(t)}<span class="txt">${esc(brief(gist(t.text), 210))}</span><span class="meta"><b>${names(t)}</b><span>${esc(t.no)}</span>${t.high ? '<em>High priority</em>' : ''}${t.today && isOpen(t) ? '<span class="td">Today</span>' : ''}${t.ongoing ? '<span>Ongoing</span>' : ''}${t.files.length ? `<span>${many(t.files.length, 'file')}</span>` : ''}${/action_point|review/.test(t.source) ? '<span>From a review</span>' : ''}</span></span><span class="last"><span class="ln">${lastNote(t) ? esc(brief(lastNote(t).t, 96)) : ''}</span><small>${isOpen(t) ? heardWords(t) : t.reason ? esc(brief(t.reason, 60)) : t.end ? (t.state === 'done' ? 'Completed ' : 'Closed ') + dm(t.end) : ''}</small></span></button>
  <span class="acts">${isOpen(t) ? `<button data-done="${esc(t.id)}" data-tip="Mark complete" aria-label="Mark ${esc(t.no)} complete">${icon('tick')}</button><button data-week="${esc(t.id)}" data-tip="Give 7 more days" aria-label="Give ${esc(t.no)} 7 more days">+7</button><button data-do="reassign:${esc(t.id)}" data-tip="${t.who.length ? 'Change officer' : 'Name an officer'}" aria-label="Change officer of ${esc(t.no)}">${icon('swap')}</button>${t.who.length ? `<button data-msg="${esc(t.id)}" data-tip="Message ${esc(t.who[0].first)}" aria-label="Message ${esc(t.who[0].first)}">${icon('chat')}</button>` : ''}` : ''}</span></li>`;
const pull = (o, max) => `<span class="pull" aria-label="${o.late} late, ${o.ahead} ahead"><i class="l" style="width:${o.late / max * 36}%"><b>${o.late || ''}</b></i><i class="a" style="width:${o.ahead / max * 36}%"><b>${o.ahead || ''}</b></i></span>`;

const show = d => { d.tabIndex = -1; if (!d.open) d.showModal(); d.focus({ preventScroll: true }); }, shut = d => d.close();

/* ---------- Today ---------- */
function deskGroups() {
  const O = open(), used = new Set(), take = (title, fn, sort) => { const l = O.filter(t => !used.has(t.id) && fn(t)).sort(sort || ((a, b) => a.due - b.due)); l.forEach(t => used.add(t.id)); return { title, l }; };
  return [take('Provisionally complete, waiting for your sign-off', t => t.state === 'check'), take('Due today', t => left(t) === 0), take('High priority and late', t => t.high && isLate(t)), take('Late, with no officer named', t => isLate(t) && !t.who.length), take('Late, and nothing heard for two weeks', t => isLate(t) && quietFor(t) >= 14, (a, b) => quietFor(b) - quietFor(a)), take('Late, but moving', isLate)].filter(g => g.l.length);
}
function todayPage() { return `${Field.html()}<section class="days" id="days"></section><div class="work"><section class="desk" id="desk"></section><aside class="hold" id="hold"></aside></div><section class="dms" id="dms"></section>`; }
/* Today, tomorrow and the rest of the week: planner events, review sessions, visits, and tasks marked for today. */
const sampleTag = () => S.src !== 'sample' && DB.src === 'sample' ? '<em class="samp">Sample</em>' : '';
function dayItems(iso) {
  const E = DB.events.filter(e => e.date === iso && e.status !== 'Cancelled').map(e => ({ k: e.type === 'field-visit' ? 'visit' : 'review', at: e.time, t: e.title, sub: e.venue, go: e.meet && meetOf(e.meet) ? `href="#meeting-${esc(e.meet)}"` : `href="#planner"` }));
  const R = DB.sessions.filter(s => s.date === iso && s.status === 'Scheduled').map(s => ({ k: 'review', at: '', t: by('programs', s.prog)?.name || 'Review', sub: s.venue, go: `href="#session-${esc(s.id)}"` }));
  const V = DB.drafts.filter(f => f.date === iso && f.status === 'Planned' && !by('events', f.event)).map(f => ({ k: 'visit', at: f.time, t: f.title, sub: f.location, go: 'href="#visits"' })); return [...E, ...R, ...V].sort((a, b) => (toMin(a.at) ?? -1) - (toMin(b.at) ?? -1));
}
function drawDays() {
  const el = $('#days'); if (!el) return; const u = UI.kind || '', mark = open().filter(t => t.today), pass = l => l.filter(x => !u || x.k === u), item = (x, d) => `<li><a ${x.go}><time>${d ? WEEK[d.getDay()] + (x.at ? ' ' : '') : ''}${x.at ? clock(x.at) : d ? '' : 'All day'}</time><span>${esc(x.t)}${x.sub ? `<small>${esc(x.sub)}</small>` : ''}</span></a></li>`, end = plus(TODAY, Math.max(2, (7 - TODAY.getDay()) % 7)), rest = [];
  for (let d = plus(TODAY, 2); d <= end; d = plus(d, 1)) pass(dayItems(isoDay(d))).forEach(x => rest.push(item(x, d))); const a = pass(dayItems(today())), b = pass(dayItems(day(1))), tk = !u || u === 'task' ? mark : [], none = '<li class="none">Nothing fixed</li>';
  el.innerHTML = `${S.src !== 'sample' && DB.src === 'sample' ? `<p class="mixed"><b>The meetings below are invented.</b> Only the tasks are yours. ${btn('Show my own meetings', 'data', 'lk')}</p>` : ''}<div class="dcol"><h2>Today</h2><ul>${a.map(x => item(x)).join('')}${tk.slice(0, u === 'task' ? 12 : 3).map(t => `<li><button data-open="${esc(t.id)}"><time class="${isLate(t) ? 'lateT' : ''}">Task</time><span>${esc(brief(gist(t.text), 80))}</span></button></li>`).join('')}${tk.length > (u === 'task' ? 12 : 3) ? `<li><button data-do="gotoShow:today"><time></time><span class="lk">${tk.length - (u === 'task' ? 12 : 3)} more marked for today</span></button></li>` : ''}${a.length || tk.length ? '' : none}</ul></div>
  <div class="dcol"><h2>Tomorrow</h2><ul>${b.map(x => item(x)).join('') || none}</ul></div><div class="dcol"><h2>${wdm(plus(TODAY, 2))} to ${wdm(end)}</h2><ul>${rest.slice(0, 7).join('') || none}${rest.length > 7 ? `<li><a href="#planner"><time></time><span class="lk">${rest.length - 7} more in the planner</span></a></li>` : ''}</ul></div>
  <div class="dfil"><select data-on="kind" aria-label="Show">${[['', 'Everything'], ['task', 'Marked tasks'], ['review', 'Meetings and reviews'], ['visit', 'Field visits']].map(([k, l]) => opt(k, l, u)).join('')}</select><a class="mini" href="#planner">Open planner</a></div>`;
}
DO.gotoAlso = k => { jump('open'); S.f.also = k; if (S.page === 'tasks') drawTasks(); }; ON.kind = v => { UI.kind = v; drawDays(); }; DO.gotoShow = k => jump(k);
/* Department meetings: when each was last reviewed and what comes next. */
const DSORT = { next: 'Next meeting first', recent: 'Recently scheduled', last: 'Longest since review', name: 'Name A to Z' };
function drawDms() {
  const el = $('#dms'); if (!el) return; const s = pref.get('dmSort', 'next'), shutUp = pref.get('dmFold', '') === '1', far = '9999', L = depts().map(d => ({ d, a: lastReview(d.id), n: nextReview(d.id), m: deptMeets(d.id) })).sort((x, y) => ({ next: () => (x.n || far).localeCompare(y.n || far), recent: () => (y.m[y.m.length - 1]?.date || '').localeCompare(x.m[x.m.length - 1]?.date || ''), last: () => (x.a || '').localeCompare(y.a || ''), name: () => 0 }[s] || (() => 0))() || x.d.name.localeCompare(y.d.name)), n = S.more.dm ? 99 : 6, C = st => DB.meets.filter(m => m.status === st).length;
  el.innerHTML = `<div class="head"><h1>Department meetings${sampleTag()}</h1><p>${many(DB.meets.length, 'meeting')}: ${C('Scheduled')} scheduled, ${C('Done')} held, ${C('Cancelled')} cancelled</p><span class="grow"></span>${shutUp ? '' : `<select data-on="dmSort" aria-label="Order">${Object.entries(DSORT).map(([k, l]) => opt(k, l, s)).join('')}</select>`}${btn(shutUp ? 'Show' : 'Hide', 'dmFold')}<a class="mini" href="#departments">All departments</a></div>${shutUp ? '' : `<ul class="dlist">${L.slice(0, n).map(({ d, a, n, m }) => `<li class="drow dm"><a class="nm" href="#dept-${esc(d.id)}"><b><i class="dot c-${esc(d.color)}"></i>${esc(d.name)}</b><small>${esc(d.head || 'No head named')}, ${many(m.length, 'meeting')}</small></a><span class="last4">${m.filter(k => k.date < today() || k.status !== 'Scheduled').slice(-4).map(k => `<a href="#meeting-${esc(k.id)}"><b>${dm(D(k.date))}</b><small>${k.status === 'Done' ? 'Held' : k.status === 'Scheduled' ? 'Not marked' : k.status}${k.time ? ', ' + clock(k.time) : ''}</small></a>`).join('') || '<small>Never reviewed</small>'}</span><span class="tk"><b class="${n ? 'aheadT' : 'dimT'}">${n ? `Next ${wdm(D(n))}` : 'Nothing scheduled'}</b><small>${a ? `Reviewed ${awayWords(a)}` : 'Never reviewed'}</small></span><span class="tune">${btn('Schedule', 'meet:' + d.id)}</span></li>`).join('')}</ul>${L.length > n ? `<button class="more" data-more="dm">Show all ${L.length}</button>` : ''}`}`;
}
ON.dmSort = v => { pref.set('dmSort', v); drawDms(); }; DO.dmFold = () => { pref.set('dmFold', pref.get('dmFold', '') === '1' ? '' : '1'); drawDms(); };
function drawToday() {
  const O = officers(), who = S.who && O.find(o => o.id === S.who), p = S.pile && S.pile.split(',').map(Number); let h;
  if (who || p) {
    const l = open().filter(t => (!who || has(t, who.id)) && (!p || (left(t) >= p[0] && left(t) <= p[1]))).sort((a, b) => a.due - b.due), a = p && plus(TODAY, p[0]), z = p && plus(TODAY, p[1]);
    h = `<div class="head"><h1>${who ? esc(who.name) : ''}${who && p ? ', ' : ''}${p ? `${who ? 'due' : 'Due'} ${p[0] === p[1] ? wdm(a) : dm(a) + ' to ' + dm(z)}` : ''}</h1>${who ? `<button class="mini" data-msgwho="${esc(who.id)}">${icon('chat')}Message ${esc(who.first)}</button>` : ''}<button class="mini" id="clear">Show everything</button></div><ul class="rows">${l.map(t => row(t)).join('') || '<li class="none">No open tasks here.</li>'}</ul>`;
  } else {
    const g = deskGroups();
    const c = k => S.tasks.filter(SHOW.find(x => x[0] === k)[2]).length, og = open().filter(t => t.ongoing).length;
    h = `<div class="head"><h1>On your desk</h1><p>${WEEK[TODAY.getDay()]}, ${dmy(TODAY)}</p></div><p class="counts">${[['all', 'in all'], ['done', 'completed'], ['open', 'open'], ['late', 'late'], ['high', 'high priority']].map(([k, l]) => `<button data-do="gotoShow:${k}"><b>${S.full || !['all', 'done'].includes(k) ? c(k) : '…'}</b> ${l}</button>`).join('')}${og ? `<button data-do="gotoAlso:ongoing"><b>${og}</b> ongoing</button>` : ''}</p>` + (g.map((k, i) => `<h2>${k.title}<b>${k.l.length}</b></h2><ul class="rows">${k.l.slice(0, S.more[i] ? 99 : 4).map(t => row(t)).join('')}</ul>${k.l.length > 4 && !S.more[i] ? `<button class="more" data-more="${i}">Show all ${k.l.length}</button>` : ''}`).join('') || '<p class="none">Nothing is late and nothing is due today.</p>');
  }
  drawDays(); drawDms(); $('#desk').innerHTML = h;
  const top = O.filter(o => o.open.length), max = Math.max(1, ...top.map(o => Math.max(o.late, o.ahead))), n = S.more.hold ? 999 : Math.max(10, Math.min(28, top.filter(o => o.late).length));
  $('#hold').innerHTML = `<div class="head"><h1>Who is holding what</h1></div><p class="legend"><span class="l">Late</span><span class="a">Ahead</span></p><ul>${top.slice(0, n).map(o => `<li data-hold="${esc(o.id)}" class="${S.who === o.id ? 'on' : ''}"><button data-who="${esc(o.id)}" aria-pressed="${S.who === o.id}"><span class="nm"><b>${esc(o.name)}</b><small>${esc(o.des)}</small></span>${pull(o, max)}</button></li>`).join('')}</ul>${top.length > n ? `<button class="more" data-more="hold">Show all ${top.length} officers</button>` : ''}`;
}

/* ---------- Officers ---------- */
DO.oTab = k => { UI.people.tab = k; render(); };
const grade = o => o.late >= 5 || o.worst > 30 ? 'bad' : o.late ? 'fair' : 'good';
function officersPage() {
  const seg = `<span class="seg">${[['rank', 'Ranking'], ['dir', 'Directory']].map(([k, l]) => `<button data-do="oTab:${k}" aria-pressed="${(UI.people.tab || 'rank') === k}">${l}</button>`).join('')}</span>`; if (UI.people.tab === 'dir') return `<div class="page"><div class="otop">${seg}</div>${directory()}</div>`;
  const O = officers(), rows = O.filter(o => o.open.length || o.ended.length >= 3), max = Math.max(1, ...rows.map(o => Math.max(o.late, o.ahead)));
  const B = BLOCKS.map(b => { const l = S.tasks.filter(t => t.who.some(w => blockOf(w) === b)), op = l.filter(isOpen), late = op.filter(isLate).length, end = l.filter(t => t.state === 'done').length; return { b, late, ahead: op.length - late, end, all: l.length }; });
  return `<div class="page"><div class="otop">${seg}</div><div class="head"><h1>Four blocks, side by side</h1></div>
  <div class="blocks">${B.map(k => `<button data-block="${k.b}"><h2>${k.b}</h2><span class="split" style="grid-template-columns:minmax(74px,${k.late || (k.ahead ? .001 : 1)}fr) minmax(74px,${k.ahead || (k.late ? .001 : 1)}fr)"><span class="late"><b>${k.late}</b>late</span><span class="ahead"><b>${k.ahead}</b>ahead</span></span><small>${S.full ? `${k.end} of ${k.all} completed so far` : 'Loading completed tasks'}</small></button>`).join('')}</div>
  <div class="head"><h1>Officers</h1><button class="mini" id="share">Picture for WhatsApp</button></div>
  <div class="scroll"><table class="rank"><thead><tr><th>Officer</th><th class="c">Late and ahead</th><th>Oldest late</th><th>Due in 7 days</th><th>Completed</th><th>Usual time taken</th><th></th></tr></thead><tbody>${rows.map(o => { const m = mid(o.ended.filter(t => t.state === 'done').map(took).filter(x => x !== null)); return `<tr class="${grade(o)}"><td><button data-gowho="${esc(o.id)}"><b>${esc(o.name)}</b><small>${esc(o.des)}</small></button></td><td>${pull(o, max)}</td><td>${o.worst ? many(o.worst, 'day') : '–'}</td><td>${o.soon || '–'}</td><td>${o.ended.filter(t => t.state === 'done').length}</td><td>${m === null ? '–' : many(m, 'day')}</td><td>${o.open.length ? `<button class="ic" data-msgwho="${esc(o.id)}" aria-label="Message ${esc(o.first)}" data-tip="Message ${esc(o.first)}">${icon('chat')}</button>` : ''}</td></tr>`; }).join('')}</tbody></table></div>
  <p class="foot">Red: five or more late, or one late by over 30 days. Yellow: some late. Green: none late. Tasks shared by two officers count for both.</p></div>`;
}

/* ---------- Trends ---------- */
function months() {
  const f = S.tasks.reduce((m, t) => t.given < m ? t.given : m, TODAY), out = []; let d = new Date(f.getFullYear(), f.getMonth(), 1);
  while (d <= TODAY) { const e = new Date(d.getFullYear(), d.getMonth() + 1, 1); out.push({ l: MON[d.getMonth()], g: S.tasks.filter(t => t.given >= d && t.given < e).length, e: S.tasks.filter(t => { const x = t.state === 'done' && (t.end || (t.due < TODAY ? t.due : TODAY)); return x && x >= d && x < e; }).length }); d = e; }
  return out.slice(-8);
}
/* Where work is stuck, by officer. Tasks without an officer count under their agency. */
function standing() {
  const O = open(), late = O.filter(isLate).length, on = O.filter(t => t.ongoing && !isLate(t)).length, D = S.tasks.filter(t => t.state === 'done').length, X = S.tasks.filter(t => t.state === 'dropped').length, parts = [['done', 'Completed', D, 'done'], ['dropped', 'Closed without doing', X, 'off'], ['late', 'Late', late, 'late'], ['ongoing', 'Ongoing', on, 'soon'], ['ahead', 'Ahead', O.length - late - on, 'ahead']].filter(p => p[2]);
  const m = new Map(); S.tasks.forEach(t => (t.who.length ? t.who.map(w => [w.id, w.name, w.des]) : [['a:' + (t.agency || ''), t.agency || 'Nobody named', '']]).forEach(([id, name, des]) => { const k = m.get(id) || m.set(id, { id, name, des, all: 0, done: 0, off: 0, late: 0, on: 0, ahead: 0, days: [] }).get(id); k.all++; if (t.state === 'done') { k.done++; const d = took(t); if (d !== null) k.days.push(d); } else if (t.state === 'dropped') k.off++; else if (isLate(t)) k.late++; else if (t.ongoing) k.on++; else k.ahead++; }));
  const P = [...m.values()].sort((a, b) => b.late - a.late || b.ahead - a.ahead || b.all - a.all || a.name.localeCompare(b.name)), hot = P.filter(p => p.late).slice(0, 10), load = [...P].map(p => ({ ...p, open: p.late + p.on + p.ahead })).filter(p => p.open).sort((a, b) => b.open - a.open).slice(0, 10), old = [...O].sort((a, b) => a.given - b.given).slice(0, 10), bar = (l, k, cls) => `<div class="hb ${cls}">${l.map(p => `<button data-gowho="${esc(p.id)}">${esc(p.name)}</button><i style="width:${p[k] / l[0][k] * 100}%"></i><b>${p[k]}</b>`).join('')}</div>`, n = S.more.perf ? 999 : 12;
  return `<section class="lead hl"><h2>Where all ${S.tasks.length} tasks stand</h2><div class="health">${parts.map(([k, l, c, cls]) => `<button class="k-${cls}" style="flex-grow:${c}" data-do="${k === 'ongoing' ? 'gotoAlso' : 'gotoShow'}:${k}"><b>${c}</b><span>${l}</span></button>`).join('')}</div></section>
  <section><h2>Most late tasks</h2>${hot.length ? bar(hot, 'late', 'lt') : '<p class="none">Nothing is late.</p>'}</section><section><h2>Most open tasks</h2>${load.length ? bar(load, 'open', 'age') : '<p class="none">Nothing is open.</p>'}</section>
  <section class="lead"><h2>Ten oldest open tasks</h2><ul class="rows">${old.map(t => row(t)).join('')}</ul></section>
  <section class="lead"><h2>Officer by officer</h2><div class="scroll"><table class="plain perf"><thead><tr><th>Officer</th><th>All</th><th>Completed</th><th>Closed</th><th>Ahead</th><th>Ongoing</th><th>Late</th><th>Average days taken</th></tr></thead><tbody>${P.slice(0, n).map(p => `<tr><td><button data-gowho="${esc(p.id)}"><b>${esc(p.name)}</b><small>${esc(p.des)}</small></button></td><td>${p.all}</td><td>${p.done}</td><td>${p.off || '–'}</td><td>${p.ahead || '–'}</td><td>${p.on || '–'}</td><td class="${p.late ? 'lateT' : ''}">${p.late || '–'}</td><td>${p.days.length ? (p.days.reduce((a, b) => a + b, 0) / p.days.length).toFixed(1) : '–'}</td></tr>`).join('')}</tbody></table></div>${P.length > n ? btn(`Show all ${P.length}`, 'perfAll', 'more') : ''}<p class="foot">Worked out at ${new Date().toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}. A task shared by two officers counts for both.</p></section>`;
}
DO.perfAll = () => { S.more.perf = true; repaint(); };
function trendsPage() {
  if (!S.full) return `<div class="page"><div class="head"><h1>Trends</h1></div><p class="none">Loading completed tasks…</p></div>`;
  const D = S.tasks.filter(t => t.state === 'done'), X = S.tasks.filter(t => t.state === 'dropped'), M = months(), mm = Math.max(1, ...M.flatMap(m => [m.g, m.e])), T = D.map(took).filter(x => x !== null), md = mid(T);
  const bins = [['Within 7 days', 0, 7], ['8 to 15', 8, 15], ['16 to 30', 16, 30], ['31 to 60', 31, 60], ['61 to 90', 61, 90], ['Over 90', 91, 9999]].map(([l, a, b]) => [l, T.filter(x => x >= a && x <= b).length]), bm = Math.max(1, ...bins.map(b => b[1]));
  const ages = open().map(t => between(TODAY, t.given)), old = ages.filter(a => a > 60).length, ab = [['Under 15 days', 0, 14], ['15 to 30', 15, 30], ['31 to 60', 31, 60], ['61 to 90', 61, 90], ['Over 90', 91, 9999]].map(([l, a, b]) => [l, ages.filter(x => x >= a && x <= b).length]), am = Math.max(1, ...ab.map(b => b[1]));
  const why = {}; X.forEach(t => { const r = t.reason, k = !r ? 'No reason recorded' : /^(dropped|removed) on ceo/i.test(r) ? 'Dropped on CEO’s decision' : /^not feasible/i.test(r) ? 'Not feasible' : brief(r.replace(/[.:(].*$/, ''), 46); why[k] = (why[k] || 0) + 1; }); const W = Object.entries(why).sort((a, b) => b[1] - a[1]), lm = M[M.length - 1], undated = [...D, ...X].filter(t => !t.end).length;
  return `<div class="page trends"><section class="lead"><div class="head"><h1 id="tHead"></h1></div><div class="chart" id="backlog"></div></section>
  <section><h2>${lm.l}: ${lm.g} given, ${lm.e} completed</h2><p class="legend"><span class="g">Given</span><span class="e">Completed</span></p><div class="pairs">${M.map(m => `<div><span class="bars"><i class="g" style="height:${m.g / mm * 100}%"><b>${m.g}</b></i><i class="e" style="height:${m.e / mm * 100}%"><b>${m.e}</b></i></span><small>${m.l}</small></div>`).join('')}</div></section>
  <section><h2>${md === null ? 'Time taken' : `Half of the completed tasks took ${many(md, 'day')} or more`}</h2><div class="hb">${bins.map(([l, n]) => `<span>${l}</span><i style="width:${n / bm * 100}%"></i><b>${n}</b>`).join('')}</div></section>
  <section><h2>${D.length} completed, ${X.length} closed without doing</h2><div class="hb drop">${W.slice(0, 7).map(([l, n]) => `<span>${esc(l)}</span><i style="width:${n / W[0][1] * 100}%"></i><b>${n}</b>`).join('')}</div></section>
  <section><h2>${old} of ${many(ages.length, 'open task')} ${old === 1 ? 'was' : 'were'} given over two months ago</h2><div class="hb age">${ab.map(([l, n]) => `<span>${l}</span><i style="width:${n / am * 100}%"></i><b>${n}</b>`).join('')}</div></section>
  ${standing()}
  ${undated ? `<p class="foot">${many(undated, 'closed task')} ${undated === 1 ? 'has' : 'have'} no closing date, so the deadline is used instead. Tasks closed without doing are not counted as completed.</p>` : ''}</div>`;
}
function drawBacklog() {
  const el = $('#backlog'); if (!el) return;
  const start = S.tasks.reduce((m, t) => t.given < m ? t.given : m, TODAY), n = Math.max(1, between(TODAY, start)), diffs = new Array(n + 2).fill(0);
  S.tasks.forEach(t => { diffs[between(t.given, start)]++; if (!isOpen(t)) { const e = t.end || (t.due < TODAY ? t.due : TODAY); diffs[Math.min(n + 1, Math.max(between(t.given, start), between(e, start)))]--; } });
  const v = []; let c = 0; for (let i = 0; i <= n; i++) { c += diffs[i]; v.push(c); }
  const top = Math.max(...v), pk = v.indexOf(top), end = v[n]; $('#tHead').textContent = end < top ? `${end} tasks open now, down from ${top} on ${dm(plus(start, pk))}` : `${end} tasks open now, the most so far`;
  const W = el.clientWidth, H = W < 600 ? 220 : 300, r = 56, b = 28, tp = 26, X = i => i / n * (W - r), Y = k => tp + (1 - k / top) * (H - tp - b); let ticks = '';
  for (let i = 0; i <= n; i++) { const d = plus(start, i); if (d.getDate() === 1) ticks += `<text x="${X(i)}" y="${H - 6}">${MON[d.getMonth()]}</text><path class="g" d="M${X(i)} ${tp}V${H - b}"/>`; }
  const line = v.map((k, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)} ${Y(k).toFixed(1)}`).join('');
  el.innerHTML = `<svg width="${W}" height="${H}" role="img" aria-label="Open tasks each day">${ticks}<path class="fill" d="${line}V${H - b}H0Z"/><path class="ln" d="${line}"/><text class="v" x="${Math.min(W - r - 30, Math.max(14, X(pk)))}" y="${Y(top) - 9}" text-anchor="middle">${top}</text><circle cx="${X(n)}" cy="${Y(end)}" r="5"/><text class="v" x="${X(n) + 12}" y="${Y(end) + 6}">${end}</text><g class="x" hidden><path d="M0 ${tp}V${H - b}"/><circle r="4.5"/></g></svg>`;
  const g = $('.x', el), tip = $('#tip');
  el.onpointermove = e => { const bx = el.getBoundingClientRect(), i = Math.min(n, Math.max(0, Math.round((e.clientX - bx.left) / (W - r) * n))); g.removeAttribute('hidden'); g.firstChild.setAttribute('transform', `translate(${X(i)})`); g.lastChild.setAttribute('cx', X(i)); g.lastChild.setAttribute('cy', Y(v[i])); tip.className = 'on'; tip.innerHTML = `<b>${v[i]} open</b> <span>${wdm(plus(start, i))}</span>`; place(tip, bx.left + X(i), bx.top + Y(v[i]) - 12); };
  el.onpointerleave = () => { g.setAttribute('hidden', ''); tipOff(); };
}

async function copy(text, ok = 'Copied') { try { await navigator.clipboard.writeText(text); toast(ok); } catch { toast('Copy was blocked. Select the text and copy it.'); } }

/* ---------- picture for WhatsApp groups ---------- */
let picBlob = null;
function drawPic() {
  const O = officers().filter(o => o.open.length), W = 1080, rh = 64, H = 210 + O.length * rh + 70, c = document.createElement('canvas'); c.width = W; c.height = H; const x = c.getContext('2d'), F = (w, s) => x.font = `${w} ${s}px "Anek Latin Variable","Anek Devanagari Variable",sans-serif`;
  x.fillStyle = '#fff'; x.fillRect(0, 0, W, H); const L = open().filter(isLate).length, A = open().length - L, cut = Math.max(300, Math.min(W - 300, W * L / (L + A || 1)));
  x.fillStyle = '#9C3320'; x.fillRect(0, 0, cut, 150); x.fillStyle = '#0C4A5F'; x.fillRect(cut, 0, W - cut, 150); x.fillStyle = '#fff'; F(700, 76); x.fillText(L + ' late', 32, 84); x.fillText(A + ' ahead', cut + 28, 84); F(500, 25); x.fillText('Officer-wise open tasks', 34, 126); x.fillText(dmy(TODAY), cut + 30, 126);
  const col = [660, 780, 900, 1040]; x.textAlign = 'right'; x.fillStyle = '#56676D'; F(500, 23); ['Late', 'In 7 days', 'All open', 'Oldest late'].forEach((h, i) => x.fillText(h, col[i], 192)); x.textAlign = 'left'; x.fillText('Officer', 32, 192);
  O.forEach((o, i) => { const y = 208 + i * rh, g = grade(o); x.fillStyle = { bad: '#F6D3CB', fair: '#FBE7AE', good: '#D3E8C6' }[g]; x.fillRect(16, y, W - 32, rh - 5); x.fillStyle = '#12232A'; F(700, 27); x.fillText(o.name, 32, y + 38, 330); const w = Math.min(330, x.measureText(o.name).width); x.fillStyle = '#3C4E54'; F(450, 21); x.fillText(o.des, 46 + w, y + 37, 560 - w); x.textAlign = 'right'; x.fillStyle = '#12232A'; F(750, 32); x.fillText(o.late, col[0], y + 40); F(500, 27); x.fillText(o.soon, col[1], y + 39); x.fillText(o.open.length, col[2], y + 39); x.fillText(o.worst ? o.worst + ' days' : '–', col[3], y + 39); x.textAlign = 'left'; });
  F(450, 20); x.fillStyle = '#56676D'; x.fillText('Tasks shared by two officers count for both.' + (S.src === 'sample' ? ' Sample data.' : ''), 32, H - 26);
  c.toBlob(b => { picBlob = b; const u = URL.createObjectURL(b); $('#pic').innerHTML = `<div class="bar"><h1>Picture for WhatsApp</h1><button data-shut aria-label="Close">${icon('close')}</button></div><img src="${u}" alt="Officer-wise open tasks, colour coded"><div class="go"><button class="solid" id="savePic">Save picture</button><button class="line" id="copyPic">Copy picture</button></div>`; show($('#pic')); }, 'image/png');
}
async function save(filename, data) {
  if (DASH) { const a = document.createElement('a'); a.href = URL.createObjectURL(data); a.download = filename; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 6e4); return; }
  let d = null; try { d = window.claude && window.claude.use ? await window.claude.use('downloads') : null; } catch { /* none here */ }
  if (!d) { toast('Saving is not available in this view. Use Copy instead.'); return; }
  try { await d.save({ filename, data }); } catch { toast('The file was not saved.'); }
}
