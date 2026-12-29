'use strict';
/* The second map: tasks where they belong. A task stands at the panchayat its words name, else at its block, else in the list below the map. What you place by hand always wins and is saved with the task. */

/* ---------- reading the place of a task ---------- */
const squash = z => flat(z).replace(/[ h]/g, ''), CALLED = /(?:\b(?:[Gg]ram [Pp]anchayats?|GPs?|[Vv]illages?)\b|ग्राम पंचायत)\W{0,3}([A-Z][a-z]{2,}(?: [A-Z][a-z]+)?)/g, WH = { l: null, m: new Map(), sq: [] };
/* letters added, dropped, changed or swapped between two spellings */
function lettersOff(a, b) { if (Math.abs(a.length - b.length) > 2) return 9; let p = [], q = [...Array(b.length + 1).keys()]; for (let i = 1; i <= a.length; i++) { const r = [i]; for (let j = 1; j <= b.length; j++) { r[j] = Math.min(q[j] + 1, r[j - 1] + 1, q[j - 1] + (a[i - 1] !== b[j - 1])); if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) r[j] = Math.min(r[j], p[j - 2] + 1); } p = q; q = r; } return q[b.length]; }
/* "Gram Panchayat Biretra" is Biretara: taken only when one panchayat alone comes that close. */
function nearGp(text, blk) {
  for (const m of text.matchAll(CALLED)) { const w = m[1].split(' '); for (let n = w.length; n; n--) { const k = squash(w.slice(0, n).join(' ')); if (k.length < 5) continue; let top = k.length < 9 ? 1 : 2, who = new Set(); for (const [z, id, b] of WH.sq) { if (z[0] !== k[0] || (blk && b !== blk)) continue; const d = lettersOff(k, z); if (d < top) { top = d; who = new Set([id]); } else if (d === top) who.add(id); } if (who.size === 1) return [...who][0]; } } return '';
}
const inPosts = s => BLOCKS.filter(b => b === 'Dhamtari' ? /\b(?:JP|PO|BPM|BEO|BMO|SDM|SDO|Janpad|Block)\b[^\n]{0,16}\bDhamtari\b/i.test(s) : BLOCK_IN[b].test(s));
function whereOf(t) {
  if (WH.l !== DB.gps) { WH.l = DB.gps; WH.m.clear(); const bare = n => squash(n.replace(/\(.*?\)|\[.*?\]/g, '')); WH.sq = DB.gps.flatMap(g => [g.name, ...g.vill].map(n => [bare(n), g.id, g.block])).filter(x => x[0].length > 3); }
  const posts = t.who.map(w => w.des || '').join('\n') || t.agency || '', hand = t.place || '', old = DB.placed[t.id] || '', key = [hand, old, posts, t.text].join('\u0001'); if (WH.m.has(key)) return WH.m.get(key);
  const out = r => { const v = { gps: [], blocks: [], maybe: [], hand: false, ...r }; WH.m.set(key, v); return v; };
  if (hand === '-') return out({ hand: true }); if (hand) { const i = hand.indexOf('/'), b = i < 0 ? hand : hand.slice(0, i), g = i < 0 ? null : DB.gps.find(x => x.block === b && x.name === hand.slice(i + 1)); if (g) return out({ gps: [g.id], hand: true }); if (i < 0 && DB.gps.some(x => x.block === b)) return out({ blocks: [b], hand: true }); }
  if (old && old !== 'none' && by('gps', old)) return out({ gps: [old], hand: true });
  const h = gpsIn(t.text, postsOf(t)); if (h.hits.length) return out({ gps: oneBlock(h) });
  const T = BLOCKS.filter(b => BLOCK_IN[b].test(t.text)), Q = inPosts(posts), one = T.length === 1 ? T[0] : Q.length === 1 ? Q[0] : '';
  if (h.open.length) { const ids = h.open.flatMap(o => o.ids), l = one ? ids.filter(id => by('gps', id).block === one) : ids, bs = [...new Set(l.map(id => by('gps', id).block))]; if (l.length === 1) return out({ gps: l }); if (bs.length === 1) return out({ blocks: bs, maybe: l }); return out({ blocks: T.length ? T : Q, maybe: ids }); }
  const n = nearGp(t.text, one); if (n) return out({ gps: [n] }); return out({ blocks: T.length ? T : Q });
}
/* A list of villages in one block means that block's Bhothli, not the one elsewhere. */
function oneBlock(h) {
  const G = h.hits.map(id => by('gps', id)), n = b => G.filter(g => g.block === b).length, top = BLOCKS.find(b => n(b) > 2 && n(b) > G.length / 2); if (!top) return h.hits; const bare = g => squash(g.name.replace(/\(.*?\)|\[.*?\]/g, ''));
  const l = G.map(g => { if (g.block === top) return g.id; const near = DB.gps.filter(x => x.block === top && lettersOff(bare(x), bare(g)) < 2 && bare(x)[0] === bare(g)[0]); return near.length === 1 ? near[0].id : g.id; }); h.open.forEach(o => { const k = o.ids.filter(id => by('gps', id).block === top); if (k.length === 1) l.push(k[0]); }); return [...new Set(l)];
}
const whereWords = t => { const w = whereOf(t); return w.gps.length ? w.gps.map(id => by('gps', id)).map(g => `${g.name}, ${g.block}`).join('; ') : w.blocks.length ? `${w.blocks.join(' and ')} block` : w.hand ? 'Whole district' : 'No place named'; };

/* ---------- which tasks, and where they stand ---------- */
const TPICK = [['open', 'All open tasks', isOpen], ['late', 'Late', isLate], ['soon', 'Due in 7 days', t => isOpen(t) && !t.noDue && left(t) >= 0 && left(t) <= 7], ['ok', 'Due later', t => isOpen(t) && (t.noDue || left(t) > 7)], ['check', 'Provisional', t => t.state === 'check'], ['high', 'High priority', t => isOpen(t) && t.high], ['done', 'Completed', t => t.state === 'done']];
const toneOf = l => l.some(isLate) ? 'late' : l.some(TPICK[2][2]) ? 'soon' : l.some(isOpen) ? 'ok' : 'done', lateOf = l => l.filter(isLate).length;
const tCount = l => l.length ? `${many(l.length, 'task')}${lateOf(l) ? `, ${lateOf(l)} late` : ''}` : 'No task';
const byDue = (a, b) => isOpen(a) && isOpen(b) ? a.noDue - b.noDue || a.due - b.due : (b.end || 0) - (a.end || 0);
const tasksHere = pick => { const v = UI.tmap, q = v.q.trim().toLowerCase(), f = flat(q), ok = TPICK.find(p => p[0] === pick)[2]; return S.tasks.filter(t => ok(t) && (!v.who || t.who.some(w => w.id === v.who)) && (!q || `${t.no} ${t.text} ${whereWords(t)} ${t.who.map(w => w.name + ' ' + w.des).join(' ')}`.toLowerCase().includes(q) || (f.length > 3 && flat(t.text + ' ' + whereWords(t)).includes(f)))).sort(byDue); };
function taskLand() {
  const at = new Map(), blk = new Map(), none = [], dist = [], add = (m, k, t) => (m.get(k) || m.set(k, []).get(k)).push(t), all = tasksHere(UI.tmap.pick);
  for (const t of all) { const w = whereOf(t); w.gps.forEach(id => add(at, id, t)); if (!w.gps.length) { w.blocks.forEach(b => add(blk, b, t)); if (!w.blocks.length) (w.hand ? dist : none).push(t); } }
  const inB = b => { const s = new Set(blk.get(b)); at.forEach((l, id) => { if (by('gps', id).block === b) l.forEach(t => s.add(t)); }); return [...s].sort(byDue); };
  return { all, at, blk, none, dist, block: inB };
}

/* ---------- the page ---------- */
function taskMapPage() {
  const v = UI.tmap, M = taskLand(), P = plot(), C = DB.gps, blocks = [...new Set(C.map(g => g.block))].sort(), sel = v.at.startsWith('g:') ? by('gps', v.at.slice(2)) : null, O = officers().filter(o => o.open.length || o.id === v.who).sort((a, b) => a.name.localeCompare(b.name));
  const look = g => { const l = M.at.get(g.id); return { cls: `${l ? 't-' + toneOf(l) : 't-0'}${sel === g ? ' here' : ''}`, go: 'tLand:' + g.id, tip: `${g.name}, ${g.block}. ${l ? tCount(l) : 'No task'}.`, top: (sel === g) * 2 + !!l }; };
  return `<section class="land tasksOn"><div class="tell ${v.at ? 'card' : ''}${v.at && !sel ? ' blk' : ''}">${sel ? placeCard(sel, M) : v.at ? blockCard(v.at.slice(2), M) : taskTell(M, blocks)}</div>
  <div class="map" id="mapBox"><div class="mbar"><label class="search">${icon('find')}<input id="tmq" type="search" data-on="tmQ" data-keep value="${esc(v.q)}" placeholder="Find a task, place or officer" aria-label="Find a task, place or officer" autocomplete="off"></label><select id="tmw" data-on="tmWho" aria-label="Officer">${opt('', 'Every officer', v.who)}${O.map(o => opt(o.id, `${o.name}, ${o.des}`, v.who)).join('')}</select><select id="tmp" data-on="tmPick" aria-label="Which tasks">${TPICK.map(([k, l]) => opt(k, l, v.pick)).join('')}</select>${visitTabs()}</div>
    <svg id="gmap" viewBox="${lands().map(n => Math.round(n)).join(' ')}" role="img" aria-label="Map of ${many(M.all.length, 'task')} by gram panchayat">${ground(P, C, look)}</svg>
    <ul class="mkey">${TONES.map(([k, l]) => `<li><button data-do="tmPick:${k}" aria-pressed="${v.pick === k}"><i class="t-${k}"></i>${l}</button></li>`).join('')}</ul>${mapTools(P)}</div></section><div class="page visits">${byPlace(M, blocks)}</div>`;
}
const TONES = [['late', 'Late'], ['soon', 'Due in 7 days'], ['ok', 'Due later']];
function taskTell(M, blocks) {
  const v = UI.tmap, n = M.all.length, at = new Set([...M.at.values()].flat()).size, none = M.none.length, whole = M.dist.length, bl = n - at - none - whole, what = { open: 'open task', late: 'late task', soon: 'task due in 7 days', ok: 'task due later', check: 'provisional task', high: 'high-priority task', done: 'completed task' }[v.pick], o = v.who && officers().find(k => k.id === v.who);
  return `<p class="huge2"><b>${n}</b> ${n === 1 ? what : what.replace('task', 'tasks')}${o ? ` with ${esc(o.name)}` : ''}</p><p class="how">${n ? `${at} at a panchayat, ${bl} for a whole block, ${whole ? `${whole} for the whole district, ` : ''}${none} with no place named. A circle shows how many tasks a panchayat has. Press it to read them.` : 'No task matches.'}</p>
    <ul class="lkey">${TONES.map(([k, l]) => `<li><button data-do="tmPick:${k}" aria-pressed="${v.pick === k}"><i class="t-${k}"></i>${l}<b>${tasksHere(k).length}</b></button></li>`).join('')}</ul>
    <h2>By block</h2><ul class="lblocks tb">${blocks.map(b => ({ b, l: M.block(b) })).sort((a, b) => lateOf(b.l) - lateOf(a.l) || b.l.length - a.l.length).map(({ b, l }) => `<li><button data-do="tAt:b:${esc(b)}"><span>${esc(b)}</span><b>${tCount(l)}</b></button></li>`).join('')}${none ? `<li><button data-do="tNone"><span>No place named</span><b>${tCount(M.none)}</b></button></li>` : ''}</ul>${v.pick !== 'open' || v.who || v.q ? btn('Show all open tasks', 'tmAll', 'lk') : ''}${mapWords(plot())}`;
}
const tBadge = t => t.state === 'done' ? (t.end ? dm(t.end) : 'Done') : t.noDue ? '–' : isLate(t) ? `${-left(t)} late` : left(t) === 0 ? 'Today' : `${left(t)} left`;
const tRow = (t, put) => `<li><button data-open="${esc(t.id)}"><b class="b-${toneOf([t])}">${tBadge(t)}</b><span>${esc(brief(gist(t.text), 130))}<small>${esc(t.who.map(w => w.name).join(', ') || t.agency || 'No officer named yet')}${t.state === 'check' ? ', provisional' : ''}</small></span></button>${put ? btn(whereOf(t).hand ? 'Change' : 'Put on map', 'tPut:' + t.id, 'mini') : ''}</li>`;
const tList = (l, put) => `<ul class="wlist">${l.map(t => tRow(t, put)).join('')}</ul>`;
function placeCard(g, M) {
  const v = UI.tmap, l = M.at.get(g.id) || [], b = M.blk.get(g.block) || [], c = coverage().find(x => x.id === g.id);
  return `<button class="back" data-do="tShut">${icon('left')}${v.block ? esc(v.block) : 'Whole district'}</button><h1>${esc(g.name)}</h1>${g.hi ? `<p class="hi" lang="hi">${esc(g.hi)}</p>` : ''}<p class="where">${esc(g.block)} block${g.pop ? `, ${g.pop.toLocaleString('en-IN')} people` : ''}. ${agoWords(c)}.</p>
    <h2>${l.length ? tCount(l) : 'No task here'}</h2>${tList(l)}${b.length ? `<button class="lk" data-do="tAt:b:${esc(g.block)}">${many(b.length, 'more task')} for the whole of ${esc(g.block)}</button>` : ''}
    <div class="links">${btn('New task here', 'gpTask:' + g.id)}${btn('Add to visit plan', 'gpPlan1:' + g.id)}${btn('See visits', 'gpGo:' + g.id)}${link(g.lat ? `https://www.google.com/maps/search/?api=1&query=${g.lat},${g.lng}` : mapLink(`${g.name}, ${g.block}, ${g.district}`), 'Google Maps')}</div>`;
}
/* tasks of a block, together when they stand at the same panchayats, so that nothing is listed twice */
function groupsIn(b, M) {
  const m = new Map(); for (const t of M.block(b)) { const l = whereOf(t).gps.map(id => by('gps', id)).filter(g => g.block === b); if (!l.length) continue; const k = l.map(g => g.id).sort().join(' '), q = m.get(k) || m.set(k, { gs: l, l: [] }).get(k); q.l.push(t); }
  return [...m.values()].sort((x, y) => lateOf(y.l) - lateOf(x.l) || y.l.length - x.l.length || x.gs[0].name.localeCompare(y.gs[0].name));
}
const plNames = gs => gs.map(g => `<button class="pl" data-do="tGo:${esc(g.id)}">${esc(g.name)}</button>`).join(', ');
function blockCard(b, M) {
  const w = M.blk.get(b) || [], L = groupsIn(b, M);
  return `<button class="back" data-do="tShut">${icon('left')}Whole district</button><h1>${esc(b)}</h1><p class="where">${tCount(M.block(b))}</p>${w.length ? `<h2>For the whole block</h2>${tList(w)}` : ''}${L.map(({ gs, l }) => `<h2>${plNames(gs)}</h2>${tList(l)}`).join('')}`;
}
/* the same tasks as a list, block by block */
function byPlace(M, blocks) {
  const row = (name, l) => `<div class="tp"><h4>${name}</h4>${tList(l)}</div>`;
  return `<section class="index places">${blocks.map(b => { const w = M.blk.get(b) || [], L = groupsIn(b, M); return w.length || L.length ? `<h3>${esc(b)}<small>${tCount(M.block(b))}</small></h3>${w.length ? row('Whole block', w) : ''}${L.map(({ gs, l }) => row(plNames(gs), l)).join('')}` : ''; }).join('')}
  ${M.dist.length ? `<h3>Whole district<small>${tCount(M.dist)}</small></h3>${tList(M.dist, true)}` : ''}
  ${M.none.length ? `<h3 id="noPlace">No place named<small>${tCount(M.none)}</small></h3><p class="dimT">These tasks name no panchayat or block. Many are for the whole district. Put the others on the map yourself.</p>${tList(M.none, true)}` : ''}</section>`;
}

/* ---------- what the buttons do ---------- */
ON.tmQ = q => { UI.tmap.q = q; repaint(); }; ON.tmWho = w => { UI.tmap.who = w; repaint(); }; ON.tmPick = k => { UI.tmap.pick = k; repaint(); }; DO.tmPick = k => { UI.tmap.pick = UI.tmap.pick === k ? 'open' : k; repaint(); };
DO.tmAll = () => { Object.assign(UI.tmap, { q: '', who: '', pick: 'open' }); const q = $('#tmq'); if (q) q.value = q.defaultValue; repaint(); };
DO.tAt = at => { const v = UI.tmap; if (at.startsWith('b:')) { Object.assign(v, { at, block: at.slice(2), view: null }); repaint(); $('.tell').scrollTop = 0; if (scrollY > 200) scrollTo({ top: 0, behavior: 'smooth' }); return; } if (innerWidth < 901) return DO.tGo(at.slice(2)); v.at = v.at === at ? (v.block ? 'b:' + v.block : '') : at; repaint(); $('.tell').scrollTop = 0; };
DO.tLand = id => { const v = UI.tmap, svg = $('#gmap'); if (!v.view && !v.block && 1 / unit(svg, lands()) < .15) return DO.vZoom(by('gps', id).block); DO.tAt('g:' + id); };
DO.tGo = id => { const v = UI.tmap, p = plot().at.get(id), g = by('gps', id); v.at = 'g:' + id; if (v.block && v.block !== g.block) v.block = ''; if (p) { const low = innerWidth < 901, w = low ? 640 : 1100, h = w * (low ? 1.28 : .72); v.view = [p.x - w / 2, p.y - h * (low ? .3 : .5), w, h]; } repaint(); scrollTo({ top: 0, behavior: 'smooth' }); };
DO.tShut = () => { const v = UI.tmap; v.view = null; if (v.at.startsWith('g:') && v.block) v.at = 'b:' + v.block; else { v.at = ''; v.block = ''; } repaint(); };
DO.tNone = () => $('#noPlace')?.scrollIntoView({ behavior: 'smooth' });
DO.taskMap = () => { UI.visit.tab = 'tasks'; location.hash = 'visits'; };
DO.tSee = id => { const w = whereOf(byId(id)), v = UI.tmap; $$('dialog[open]').forEach(shut); Object.assign(v, { q: '', who: '', pick: isOpen(byId(id)) ? 'open' : byId(id).state === 'done' ? 'done' : v.pick, view: null }); const q = $('#tmq'); if (q) q.value = q.defaultValue; UI.visit.tab = 'tasks'; v.at = w.gps.length ? 'g:' + w.gps[0] : 'b:' + w.blocks[0]; v.block = w.gps.length ? '' : w.blocks[0]; if (S.page !== 'visits') location.hash = 'visits'; if (w.gps.length) { const f = () => DO.tGo(w.gps[0]); S.page === 'visits' ? f() : setTimeout(f, 60); } else repaint(); };
/* placing a task by hand */
const placeHits = (id, q) => { const f = flat(q), s = q.trim().toLowerCase(), t = byId(id), l = s ? DB.gps.filter(g => (g.name + ' ' + g.hi + ' ' + g.vill.join(' ')).toLowerCase().includes(s) || (f.length > 2 && flat(g.name + ' ' + g.vill.join(' ')).includes(f))).sort((a, b) => (flat(b.name).startsWith(f)) - (flat(a.name).startsWith(f)) || a.name.localeCompare(b.name)).slice(0, 8) : whereOf(t).maybe.map(i => by('gps', i)); return l.map(g => `<li><button data-do="tSet:${esc(id)}:${esc(g.block + '/' + g.name)}"><b>${esc(g.name)}</b><small>${esc(g.block)}</small></button></li>`).join('') || (s ? '<li class="none">No panchayat matches.</li>' : ''); };
DO.tPut = id => box({ title: 'Where does this task belong?', html: () => { const t = byId(id); return `<p>${esc(brief(t.text, 220))}</p><p class="dimT">Now: ${esc(whereWords(t))}</p><label class="search">${icon('find')}<input id="tpQ" type="search" data-on="tpQ" data-id="${esc(id)}" placeholder="Find a panchayat or village" aria-label="Find a panchayat or village" autocomplete="off" autofocus></label><ul class="tphits" id="tpHits">${placeHits(id, '')}</ul><h2>Or a larger area</h2><div class="go">${[...new Set(DB.gps.map(g => g.block))].sort().map(b => btn(esc(b) + ' block', `tSet:${id}:${b}`, 'line')).join('')}${btn('Whole district', `tSet:${id}:-`, 'line')}</div>${t.place ? `<p class="foot">${btn('Read the place from the words again', `tSet:${id}:`, 'lk')}</p>` : ''}`; } });
ON.tpQ = (q, el) => { $('#tpHits').innerHTML = placeHits(el.dataset.id, q); };
DO.tSet = a => { const i = a.indexOf(':'), id = a.slice(0, i), to = a.slice(i + 1), t0 = byId(id), k = to.indexOf('/'); shut($('#dlg')); t0.place ??= ''; change([id], t => { t.place = to; delete DB.placed[id]; }, `${t0.no}: ${to === '' ? 'place read from the words' : to === '-' ? 'whole district' : k < 0 ? `${to} block` : `${to.slice(k + 1)}, ${to.slice(0, k)}`}`); };
