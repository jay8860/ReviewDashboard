'use strict';
/* The new design inside the real dashboard: the same sign-in, the same database, nothing invented.
   Every change on screen is compared with the last copy from the server and only the difference is sent. */
const Net = { base: {}, raws: {}, hash: '', ids: {}, gone: new Map(), write: {}, busy: false, more: false, err: '', wait: 0, timer: 0, readAt: 0, day: isoDay(new Date()) };
const token = () => String(localStorage.getItem('token') || '').trim().replace(/^['"]|['"]$/g, '');
async function api(path, o = {}) {
  const r = await fetch('/api' + path, { ...o, headers: { Authorization: 'Bearer ' + token(), ...(o.body && !(o.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}) } });
  if (r.ok) return o.raw ? r : r.json();
  let d = ''; try { d = (await r.json()).detail; } catch { /* no words from the server */ } const e = new Error(typeof d === 'string' && d ? d : `The server answered ${r.status}`); e.status = r.status; if (r.status === 401) askSignIn(); throw e;
}

/* ---- what each table looks like, read and written ---- */
const T1 = k => TABLES[k][1], T2 = k => TABLES[k][2], numId = o => String(o.id), GP_READ = r => ({ id: ref(r.id), district: str(r.district), block: str(r.block) || 'Unassigned', name: str(r.name), vill: str(r.sample_villages).split(/\s*[;,]\s*/).filter(Boolean), lat: r.latitude, lng: r.longitude });
const VISIT_READ = r => ({ id: ref(r.id), gp: ref(r.gp_id), on: d10(r.visited_on), type: r.visit_type === 'legacy' || r.source === 'legacy' ? 'legacy' : 'exact', notes: str(r.notes) });
const withWho = t => ({ ...t, who: t.who.map(id => DB.staff.find(p => p.id === id)).filter(Boolean).map(({ id, name, first, ini, des, phone }) => ({ id, name, first, ini, des, phone })) });
const SYNC = {
  ...Object.fromEntries(Object.keys(TABLES).filter(k => k !== 'document_attachments').map(k => [k, { list: () => DB[TABLES[k][0]], read: T1(k), write: T2(k) }])),
  employees: { list: () => DB.staff, read: T1('employees'), write: o => ({ name: o.name, display_username: o.des, mobile_number: o.phone || '', department_id: o.dept, is_active: !o.off }) },
  tasks: { list: () => S.tasks, read: r => withWho(taskFrom(r)), write: taskRow },
  dept_data_grids: { list: () => Object.entries(DB.grids).map(([d, g]) => ({ id: g.raw ? ref(g.raw.id) : 'grid' + d, dept: d, g })), write: o => ({ department_id: o.dept, columns: o.g.cols, rows: o.g.rows }) },
  planner_settings: { list: () => DB.set.raw ? [{ id: ref(DB.set.raw.id), s: DB.set, raw: DB.set.raw }] : [], write: ({ s }) => ({ day_start: s.start, day_end: s.end, slot_minutes: s.slot, slot_gap_minutes: s.gap, lunch_start: s.lunchA, lunch_end: s.lunchB, apple_ics_url: s.ics || '', recurring_blocks: s.blocks }) },
  field_visit_planning_notes: { list: () => DB.plan.raw || DB.plan.text ? [{ id: DB.plan.raw ? ref(DB.plan.raw.id) : 'plan1', p: DB.plan, raw: DB.plan.raw }] : [], write: ({ p }) => ({ note_text: p.text, home_base: p.base }) },
  gram_panchayats: { list: () => [...DB.gps, ...(DB.gpsOther || [])].filter(g => !g.ghost || Net.base.gram_panchayats?.has(g.id)), write: g => ({ district: g.district, block: g.block, name: g.name, sample_villages: (g.own || g.vill).join(', '), latitude: g.lat0 ?? null, longitude: g.lng0 ?? null, is_active: true }) },
  field_visit_gp_visits: { list: () => DB.visits, read: VISIT_READ, write: v => ({ gp_id: v.gp, visited_on: v.on, visit_type: v.type, notes: v.notes }) }
};
const flatRow = row => { const o = {}; for (const k in row) { const v = row[k]; o[k] = Array.isArray(v) ? JSON.stringify(v) : v === undefined ? null : v; } return o; };
const rowOf = (k, o) => flatRow(SYNC[k].write(o)), rawOf = (k, o) => k === 'dept_data_grids' ? o.g.raw : o.raw;
const setBase = () => { Net.base = {}; Net.raws = {}; for (const k in SYNC) if (k in Net.write) { const l = SYNC[k].list(); Net.base[k] = new Map(l.map(o => [numId(o), rowOf(k, o)])); Net.raws[k] = new Map(l.map(o => [numId(o), rawOf(k, o) || {}])); } };

/* ---- the panchayat list of the dashboard, matched to the shapes of the map ---- */
const apart = (a, b) => { let p = Array.from({ length: b.length + 1 }, (_, i) => i); for (let i = 1; i <= a.length; i++) { const r = [i]; for (let j = 1; j <= b.length; j++) r[j] = Math.min(r[j - 1] + 1, p[j] + 1, p[j - 1] + (a[i - 1] !== b[j - 1])); p = r; } return p[b.length]; };
const alike = (a, b) => apart(a, b) <= Math.floor(Math.max(a.length, b.length) / 6);
const GHOSTS = used => PANCHAYATS.filter(g => !used.has(g.id)).map(g => ({ ...g, id: 'g' + g.shape, own: g.vill, lat0: g.lat, lng0: g.lng, ghost: true }));
function shapeUp(rows) {
  const q = n => (/\d|\(.*?\)|\[.*?\]/.exec(n) || [''])[0].replace(/[^a-z0-9]/gi, '').toLowerCase(), bare = n => flat(n.replace(/\(.*?\)|\[.*?\]/g, '')).replace(/ /g, ''), bone = n => bare(n).replace(/[aeiou]/g, ''), used = new Set(), left = PANCHAYATS.map(g => ({ g, b: bone(g.block), n: bare(g.name), q: q(g.name), o: bone(g.name) })), [px, py] = GEO.proj;
  const near = (g, c) => { if (!g.lat || !g.lng) return 9e9; const s = GEO.gps[c.g.shape]; return Math.hypot(px[0] * g.lng + px[1] * g.lat + px[2] - s[7], py[0] * g.lng + py[1] * g.lat + py[2] - s[8]) / 40; };
  const steps = [(g, c) => c.n === bare(g.name) && c.q === q(g.name), (g, c) => c.n === bare(g.name), (g, c) => c.o === bone(g.name) && (near(g, c) < 4 || !g.lat), (g, c) => near(g, c) < 1.6 && c.n[0] === bare(g.name)[0], (g, c) => near(g, c) < .7, (g, c) => alike(c.n, bare(g.name))];
  for (const same of steps) for (const g of rows) { if (g.shape !== undefined || !/dhamtari/i.test(g.district)) continue; const l = left.filter(c => !used.has(c.g.id) && c.b === bone(g.block) && same(g, c)).sort((a, b) => near(g, a) - near(g, b)); if (!l.length || (l.length > 1 && !g.lat && steps.indexOf(same) > 1)) continue; const k = l[0].g; used.add(k.id); Object.assign(g, { shape: k.shape, hi: k.hi, pop: k.pop, vill: [...new Set([...g.own, ...k.vill])], lat: g.lat || k.lat, lng: g.lng || k.lng }); }
  rows.forEach(g => { g.hi ||= ''; g.pop ||= 0; }); DB.gpsMissing = rows.length ? GHOSTS(used) : []; return rows;
}
function gpsFrom(rows) {
  const all = rows.filter(r => r.is_active !== false).map(r => { const g = GP_READ(r); return { ...g, own: g.vill, lat0: g.lat, lng0: g.lng, raw: r }; }), low = x => String(x).trim().toLowerCase(), ds = [...new Map(all.map(g => [low(g.district), g.district])).values()]; if (!ds.some(x => /dhamtari/i.test(x))) { all.push(...GHOSTS(new Set())); ds.push('Dhamtari'); } const want = pref.get('district', ''), d = ds.includes(want) ? want : ds.find(x => /dhamtari/i.test(x)) || ds[0];
  return [shapeUp(all.filter(g => low(g.district) === low(d))), all.filter(g => low(g.district) !== low(d))];
}
ON.vDist = d => { pref.set('district', d); const all = [...DB.gps, ...DB.gpsOther]; Object.assign(UI.visit, { block: '', gp: '', q: '', view: null, state: '' }); DB.gps = shapeUp(all.filter(g => g.district === d)); DB.gpsOther = all.filter(g => g.district !== d); repaint(); };

/* ---- reading everything ---- */
const LATER = 'Opening the analysis…';
const docFrom = r => ({ ...T1('document_attachments')(r), out: r.analysis_output || (r.analysis_status === 'Completed' ? LATER : ''), text: r.analysis_status === 'Completed' ? ' ' : '', raw: r });
const fileFrom = r => ({ id: ref(r.id), name: str(r.original_filename) || 'File', size: r.file_size || 0, type: str(r.mime_type || r.file_type) || (/\.(png|jpe?g|gif|webp|bmp)$/i.test(r.original_filename || '') ? 'image/' : ''), url: `/api/tasks/${r.task_id}/attachments/${r.id}/download`, server: true });
function takeState(j) {
  const T = j.tables, B = fromBackup({ tables: { ...T, tasks: T.tasks || [] }, exported_at: j.read_at }), db = B.db; Net.hash = j.hash; Net.write = Object.fromEntries(Object.entries(j.write).filter(([k]) => k in T)); Net.readAt = Date.now();
  ME = { id: String(j.user.id), name: j.user.username, role: j.user.role, mods: j.user.module_access, order: Net.tabs || j.user.page_order || [], email: str(j.user.email), hint: str(j.user.hint) };
  const users = DB.users && DB.src === 'server' ? DB.users : [], files = new Map(); (T.task_attachments || []).forEach(r => { const k = ref(r.task_id); (files.get(k) || files.set(k, []).get(k)).push(fileFrom(r)); }); B.tasks.forEach(t => { t.files = files.get(t.id) || []; });
  let kept = [{}, []]; try { kept = JSON.parse(pref.get('placed', '[{},[]]')); } catch { /* start clean */ }
  delete db.first; delete db.missing; Object.assign(db, { src: 'server', name: '', report: [], users, docs: (T.document_attachments || []).map(docFrom), visits: (T.field_visit_gp_visits || []).map(r => ({ ...VISIT_READ(r), raw: r })), placed: kept[0], notVisit: kept[1] }); Object.keys(DB).forEach(k => delete DB[k]); Object.assign(DB, db); [DB.gps, DB.gpsOther] = gpsFrom(T.gram_panchayats || []); S.tasks = B.tasks; Object.assign(S, { src: 'server', full: true, gone: null, busy: false, err: '' }); setBase();
}
async function fetchAll(force) {
  if (!force && !quietNow()) return; try { const j = await api('/workspace/state' + (Net.hash && !force ? '?have=' + Net.hash : '')); if (j.same) { Net.readAt = Date.now(); Net.err = ''; pill(); return true; } if (!force && !quietNow()) return; takeState(j); if (admin() && S.page === 'access') await pullUsers(); Net.err = ''; draw0(); pill(); return true; } catch { return false; /* tried again a little later */ }
}
async function pullUsers() { try { DB.users = (await api('/auth/users')).map(u => ({ id: String(u.id), name: u.username, email: str(u.email), role: u.role === 'admin' ? 'admin' : 'user', mods: u.module_access || [], hint: str(u.hint) })); } catch { /* shown empty */ } }

/* ---- sending what changed ---- */
/* The panchayats of the map join the list for good with the first visit marked on them. */
const solid = () => { const g = new Set(DB.gps.filter(x => x.ghost).map(x => x.id)); if (g.size && DB.visits.some(v => g.has(v.gp))) DB.gps.forEach(x => { delete x.ghost; }); };
DO.gpAdd = () => box({ title: 'Panchayats missing from your list', html: () => `<p>${many(DB.gpsMissing.length, 'panchayat')} of the district map ${DB.gpsMissing.length === 1 ? 'is' : 'are'} not in your list: ${esc(DB.gpsMissing.map(g => `${g.name} (${g.block})`).join(', '))}.</p><p>If one of them is already there under another spelling, correct the spelling in the list file instead.</p><div class="go">${btn('Add them', 'gpAddAll', 'solid')}<button data-shut>Not now</button></div>` });
DO.gpAddAll = () => { shut($('#dlg')); const l = DB.gpsMissing; edit(`${many(l.length, 'panchayat')} added`, () => { DB.gps = [...DB.gps, ...l.map(({ ghost, ...g }) => ({ ...g, district: DB.gps[0]?.district || 'Dhamtari' }))]; DB.gpsMissing = []; }); };
/* A new comment is sent as an addition, so the older text stays exactly as it was typed. */
function differences() {
  solid(); const out = []; for (const k in Net.base) {
    const base = Net.base[k], raws = Net.raws[k], seen = new Set();
    for (const o of SYNC[k].list()) {
      const id = numId(o), row = rowOf(k, o), was = base.get(id), raw = rawOf(k, o) || {}; seen.add(id);
      if (!was) { const v = {}; for (const c in raw) if (!(c in row)) v[c] = raw[c]; out.push({ table: k, op: 'insert', id, values: { ...v, ...row } }); continue; }
      const values = {}, old = {}, add = {}, now = raws.get(id) || {}; let n = 0; for (const c in row) if (row[c] !== was[c]) { n++; if (c === 'steno_comment' && was[c] && row[c].startsWith(was[c] + '\n')) { add[c] = row[c].slice(was[c].length + 1); continue; } values[c] = row[c]; if (c in now) old[c] = now[c]; } if (n) out.push({ table: k, op: 'update', id, values, was: old, add });
    }
    for (const id of base.keys()) if (!seen.has(id)) out.push({ table: k, op: 'delete', id });
  } return out;
}
/* A new entry has a passing number until the server gives it the real one. */
const ID_FIELDS = ['id', 'dirTask', 'dept', 'meet', 'session', 'prog', 'check', 'task', 'who', 'event', 'gp'];
function realIds() {
  const M = Net.ids; if (!Object.keys(M).length) return; const fix = o => { for (const k of ID_FIELDS) if (typeof o[k] === 'string' && M[o[k]]) o[k] = String(M[o[k]]); };
  for (const k in DB) if (Array.isArray(DB[k])) DB[k].forEach(o => o && typeof o === 'object' && fix(o)); DB.events.forEach(e => { const m = /^field_visit_draft:(.+)$/.exec(e.source || ''); if (m && M[m[1]]) e.source = 'field_visit_draft:' + M[m[1]]; });
  for (const d in DB.grids) if (M[d]) { DB.grids[M[d]] = DB.grids[d]; delete DB.grids[d]; } for (const d in DB.grids) if (!DB.grids[d].raw && M['grid' + d]) DB.grids[d].raw = { id: M['grid' + d] }; if (!DB.plan.raw && M.plan1) DB.plan.raw = { id: M.plan1 };
  S.tasks.forEach(t => { fix(t); t.who.forEach(fix); }); DB.agenda.forEach(a => { if (a.tasks?.some(x => M[x])) a.tasks = a.tasks.map(x => M[x] ? String(M[x]) : x); }); const one = x => M[x] ? String(M[x]) : x, set = s => { for (const x of [...s]) if (M[x]) { s.delete(x); s.add(String(M[x])); } };
  if (sheetId) sheetId = one(sheetId); pbIds(one); S.order = (S.order || []).map(one); [S.picked, S.edit, UI.visit.picked, UI.todo.picked].forEach(s => s instanceof Set && set(s)); UI.visit.gp = one(UI.visit.gp); if (UI.visit.last) UI.visit.last = UI.visit.last.map(one); R.q.forEach(c => { c.id = one(c.id); }); for (const m of [R.log, R.said]) for (const [k, v] of [...m]) if (M[k]) { m.delete(k); m.set(String(M[k]), v); }
  for (const k in DB.placed) if (M[DB.placed[k]] || M[k]) { const v = DB.placed[k]; delete DB.placed[k]; DB.placed[M[k] || k] = String(M[v] || v); } DB.notVisit = DB.notVisit.map(k => k.replace(/^t:([^:]+):/, (m, g) => M[g] ? `t:${M[g]}:` : m));
  if (S.arg && M[S.arg]) { const h = location.hash.replace('-' + S.arg, '-' + M[S.arg]); S.arg = String(M[S.arg]); history.replaceState(null, '', h); }
}
const swapIds = s => s.replace(/"(n[0-9a-z]+|g\d+|grid\w+|plan1)"/g, (m, k) => Net.ids[k] ? `"${Net.ids[k]}"` : m);
function settle(sent, r) {
  for (const c of sent) {
    const id = String(Net.ids[c.id] || c.id), base = Net.base[c.table], raws = Net.raws[c.table]; if (c.op === 'delete') { base.delete(id); raws.delete(id); Net.gone.delete(c.table + c.id); continue; }
    const row = r.rows[c.table]?.[id], S1 = SYNC[c.table], o = S1.list().find(x => numId(x) === id); if (!row) { if (c.op === 'insert' && o) base.set(id, rowOf(c.table, o)); continue; }
    raws.set(id, row); const same = o && JSON.stringify(rowOf(c.table, o)) === swapIds(c.shown);
    if (c.table === 'dept_data_grids') { if (o) o.g.raw = row; } else if (c.table === 'planner_settings') DB.set.raw = row; else if (c.table === 'field_visit_planning_notes') DB.plan.raw = row; else if (c.table === 'gram_panchayats') { if (o) o.raw = row; }
    else if (same) { const n = S1.read(row), kept = c.table === 'tasks' ? { files: o.files, ...(joinNotes(n) === joinNotes(o) ? { notes: o.notes } : {}) } : {}; Object.assign(o, n, { raw: row }, kept); if (c.table === 'tasks') delete o.mine; base.set(id, rowOf(c.table, o)); continue; }
    if (o) { if (!['dept_data_grids', 'planner_settings', 'field_visit_planning_notes'].includes(c.table)) o.raw = row; base.set(id, same ? rowOf(c.table, o) : S1.read ? rowOf(c.table, { ...S1.read(row), raw: row }) : JSON.parse(swapIds(c.shown))); } else if (S1.read) base.set(id, rowOf(c.table, { ...S1.read(row), raw: row })); else base.set(id, JSON.parse(swapIds(c.shown)));
  }
}
const later1 = ms => { clearTimeout(Net.timer); Net.timer = setTimeout(() => send(), ms); };
/* A deletion waits as long as its Undo button is on screen. */
async function send(now) {
  if (Net.busy) { Net.more = true; return; } if (S.src !== 'server') return; clearTimeout(Net.timer); realIds(); const t = Date.now(), all = differences(), dels = new Set(); let wait = 0;
  const go = all.filter(c => { if (c.op !== 'delete') return true; const k = c.table + c.id; dels.add(k); if (!Net.gone.has(k)) Net.gone.set(k, t); const w = 9000 - (t - Net.gone.get(k)); if (now || w <= 0) return true; wait = Math.max(wait, w); return false; }); for (const k of Net.gone.keys()) if (!dels.has(k)) Net.gone.delete(k);
  if (!go.length) { if (wait) later1(wait + 50); else Net.err = ''; return pill(); }
  go.forEach(c => { if (c.op !== 'delete') c.shown = JSON.stringify(rowOf(c.table, SYNC[c.table].list().find(o => numId(o) === c.id))); }); Net.busy = true; pill();
  try {
    const r = await api('/workspace/changes', { method: 'POST', body: JSON.stringify({ changes: go.map(({ shown, ...c }) => c) }) }); for (const k in r.ids) if (!/^\d+$/.test(k)) Net.ids[k] = r.ids[k]; realIds(); settle(go, r); Net.err = ''; Net.wait = 0; Net.hash = '';
    if (r.kept.length) { toast(r.kept.some(k => k.why === 'gone') ? 'Someone else deleted this in the meantime' : 'Someone else changed this in the meantime. Their version was kept.'); setTimeout(() => fetchAll(true), 300); }
    if (go.some(c => c.op === 'delete' && ['departments', 'review_programs', 'review_sessions', 'employees', 'department_meetings', 'gram_panchayats'].includes(c.table))) setTimeout(() => quietNow() && fetchAll(true), 400); if (S.page !== 'review' && go.some(c => c.op === 'insert')) draw0();
  } catch (e) {
    if (e.status === 401) Net.err = 'Your sign-in has ended'; else if (e.status && e.status < 500 && e.status !== 429) { toast(`Not saved. ${e.message}.`); Net.err = ''; Net.busy = false; await fetchAll(true); return; } else { Net.err = e.status ? e.message : 'No connection'; Net.wait = Math.min(60000, (Net.wait || 2000) * 2); later1(Net.wait); }
  } finally { Net.busy = false; pill(); if (Net.more) { Net.more = false; later1(50); } }
}
const unsent = () => S.src === 'server' && differences().length > 0;
const quietNow = () => !document.hidden && !Net.busy && !Net.err && !$$('dialog[open]').length && !S.edit.size && !UI.grid && !UI.agenda && !document.activeElement?.matches('input,textarea,select') && !$('#toast').className && !unsent();
const draw0 = refresh; refresh = () => { draw0(); later1(200); }; keepSafe = () => { later1(150); pill(); };
setInterval(() => { if (S.src !== 'server') return; if (isoDay(new Date()) !== Net.day && quietNow()) return location.reload(); if (!Net.busy && !Net.err) send(); }, 5000);
setInterval(() => Date.now() - Net.readAt > 45000 && S.src === 'server' && fetchAll(), 15000);
document.addEventListener('visibilitychange', () => { if (S.src !== 'server') return; if (document.hidden) send(true); else if (Date.now() - Net.readAt > 5000) setTimeout(fetchAll, 200); });
addEventListener('beforeunload', e => { if (!S.src || S.src !== 'server') return; if (unsent()) { send(true); if (Net.err || Net.busy) e.preventDefault(); } }); addEventListener('online', () => { if (Net.err) { Net.wait = 0; send(); } });

/* ---- the pill in the header, and the box behind it ---- */
const HOME_OF = { today: '/', tasks: '/tasks', planner: '/planner', departments: '/departments', visits: '/field-visits', todos: '/todos', officers: '/employees', trends: '/analytics', access: '/access' };
const oldPath = () => { const id = S.arg, m = S.page === 'meeting' && meetOf(id), d = S.page === 'doc' && by('docs', id); return S.page === 'dept' ? `/departments/${id}` : m ? `/departments/${m.dept}/meetings/${id}` : d ? `/departments/${d.dept}${d.meet ? `/meetings/${d.meet}` : ''}/documents/${id}/analysis` : S.page === 'session' ? `/reviews/${id}` : HOME_OF[S.page] || '/'; };
function pill() { const b = $('#srcBtn'); if (!b) return; const w = S.src !== 'server' ? 'Opening' : Net.err ? 'Not saved' : Net.busy || unsent() ? 'Saving' : 'Saved'; b.className = 'src ' + (w === 'Saved' ? 'live' : w === 'Not saved' ? 'bad' : 'busy'); $('span', b).textContent = w; }
source = pill;
const designSwitch = () => `<button type="button" class="design" role="switch" aria-checked="true" data-do="oldDesign"><span><b>New design</b><small>Switch off to go back to the old one. Your data stays the same.</small></span><i></i></button>`;
srcBox = () => { $('#src').innerHTML = `<div class="bar"><h1>${Net.err ? 'Not everything is saved' : 'Everything is saved'}</h1><button data-shut aria-label="Close">${icon('close')}</button></div>${Net.err ? `<p class="err">${esc(Net.err)}. Your changes are on this screen and will be sent again by themselves. Do not close the page.</p>` : '<p>Changes are saved in your dashboard as you make them. Both designs use the same data.</p>'}<dl class="facts"><dt>Signed in as</dt><dd>${esc(ME ? ME.name : '')}</dd><dt>Last checked</dt><dd>${Net.readAt ? new Date(Net.readAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : 'Not yet'}</dd></dl>${designSwitch()}<div class="go">${btn('Refresh now', 'reload', 'solid')}${btn('Sign out', 'signOut', 'line')}</div>`; show($('#src')); };
const flip = on => $$('.design').forEach(b => b.setAttribute('aria-checked', on));
DO.oldDesign = async () => { flip(false); await send(true); if (Net.err) { flip(true); return toast('Some changes are not saved yet. Try again in a moment.'); } pref.set('design', 'old'); location.assign(oldPath()); };
DO.signOut = async () => { await send(true); if (Net.err && Net.err !== 'Your sign-in has ended') return toast('Some changes are not saved yet. Try again in a moment.'); fetch('/api/auth/logout', { method: 'POST', keepalive: true }).catch(() => {}); localStorage.removeItem('token'); localStorage.removeItem('user'); location.assign('/login'); };
DO.reload = async () => { $$('dialog[open]').forEach(shut); await send(true); toast(!Net.err && await fetchAll(true) ? 'Up to date' : 'No connection just now'); };
DO.backup = async () => { shut($('#dlg')); try { await send(true); const r = await api('/backup/export', { raw: true }); save(`review-dashboard-backup-${today()}.json`, await r.blob()); } catch (e) { toast(e.message); } };
DO.menu = () => { const small = innerWidth <= 760, P = tabs().slice(4).map(k => [k, TABS[k]]); box({ title: 'More', cls: 'menu', html: () => `${designSwitch()}<ul>${small ? P.map(([h, l]) => `<li><a href="#${h}">${l}</a></li>`).join('') : ''}<li><button data-do="tabs">Arrange the tabs</button></li>${admin() ? '<li><a href="#access">Who can see what</a></li>' : ''}${admin() ? '<li><button data-do="backup">Save a backup</button></li>' : ''}<li><button data-do="reload">Refresh now</button></li><li><button data-do="signOut">Sign out ${esc(ME.name)}</button></li></ul><h2>Look</h2><div class="seg">${[['', 'As the device'], ['light', 'Light'], ['dark', 'Dark']].map(([k, l]) => `<button data-do="look:${k}" aria-pressed="${pref.get('look', '') === k}">${l}</button>`).join('')}</div>${UI.as ? `<div class="go">${btn(`Stop seeing as ${esc(viewer().name)}`, 'as:', 'line')}</div>` : ''}` }); };
goLive = () => fetchAll(true); useSample = () => {};
/* The session lasts a day. When it ends, sign in here and nothing typed is lost. */
function askSignIn() { if (S.src !== 'server') { localStorage.removeItem('token'); localStorage.removeItem('user'); return void location.replace('/login'); } if ($('#dlg').open && BX?.title === 'Sign in again') return; Net.err = 'Your sign-in has ended'; box({ title: 'Sign in again', html: () => form('again', `<p>Your sign-in has ended. What you changed is still on this screen.</p>${fld('Username', inp('name', ME ? ME.name : '', 'required autocomplete="username"'))}${fld('Password', inp('password', '', 'type="password" required autofocus autocomplete="current-password"'))}`, 'Sign in') }); }
FORM.again = async v => { const r = await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: v.name, password: v.password }) }), j = await r.json().catch(() => ({})); if (!r.ok) return toast(j.detail || 'That did not work'); localStorage.setItem('token', j.access_token); localStorage.setItem('user', JSON.stringify(j.user)); shut($('#dlg')); Net.err = ''; if (ME && j.user.username !== ME.name) return location.reload(); send(true); };

/* ---- files on tasks ---- */
ON.fileAdd = async (_, el) => { const l = [...el.files]; if (!l.length) return; if (!/^\d+$/.test(sheetId)) await send(true); const id = sheetId; toast(`Adding ${many(l.length, 'file')}`); let n = 0; for (const f of l) { const d = new FormData(); d.append('file', f); d.append('source', 'portal'); try { const r = await api(`/tasks/${id}/attachments`, { method: 'POST', body: d }); byId(id)?.files.push(fileFrom({ ...r, task_id: id })); n++; } catch (e) { toast(`${f.name}: ${e.message}`); } } if (n) { toast(`${many(n, 'file')} added`); draw0(); } };
const fetchFile = async (path, name) => { try { const r = await api(path, { raw: true }); save(name.replace(/[\\/:*?"<>|]/g, ' '), await r.blob()); } catch (e) { toast(e.status === 404 ? 'This file is missing on the server. Please add it again.' : e.message); } };
DO.fileGet = id => { const f = fileOf(id); fetchFile(f.url.replace('/api', ''), f.name); };
DO.fileDel = id => { const f = fileOf(id), t = sheetId; sure('Delete this file?', `${f.name}. This cannot be undone.`, 'Delete file', async () => { try { await api(f.url.replace('/api', '').replace('/download', ''), { method: 'DELETE' }); const k = byId(t); if (k) k.files = k.files.filter(x => x.id !== id); toast('File deleted'); draw0(); } catch (e) { toast(e.message); } }); };

/* ---- documents: read and analysed on the server ---- */
const docPath = d => `/departments/${d.dept}${d.meet ? `/meetings/${d.meet}` : ''}/documents/${d.id}`;
ON.docAdd = async (_, el) => { const fs = [...el.files]; if (!fs.length) return; await send(true); const { dept: dp, meet } = el.dataset, d = new FormData(); fs.forEach(f => d.append('files', f)); toast(`Adding ${many(fs.length, 'document')}`); try { const r = await api(`/departments/${dp}${meet ? `/meetings/${meet}` : ''}/documents`, { method: 'POST', body: d }); DB.docs.push(...(r.uploaded || [r]).map(docFrom)); toast(`${many(fs.length, 'document')} added`); draw0(); } catch (e) { toast(e.message); } };
async function analyse(id, prompt) { const d = by('docs', id); if (d.busy) return; d.busy = true; d.err = ''; draw0(); try { const r = await api(docPath(d) + '/analyze', { method: 'POST', body: JSON.stringify(prompt ? { mode: 'custom', prompt } : { mode: 'default' }) }); Object.assign(by('docs', id) || d, docFrom(r), { busy: false }); toast('Analysis ready'); } catch (e) { Object.assign(by('docs', id) || d, { busy: false, err: e.message, state: 'Failed' }); toast(e.message); } draw0(); }
DO.docRun = id => analyse(id); FORM.docAsk = v => { shut($('#dlg')); analyse(v.id, v.q); }; DO.docGet = id => { const d = by('docs', id); fetchFile(docPath(d) + '/download', d.name); };
DO.docDel = id => { const d = by('docs', id); sure('Delete this document?', `${d.name}. This cannot be undone.`, 'Delete document', async () => { try { await api(docPath(d), { method: 'DELETE' }); DB.docs = DB.docs.filter(k => k.id !== id); toast('Document deleted'); if (S.page === 'doc') location.hash = d.meet ? 'meeting-' + d.meet : 'dept-' + d.dept; else draw0(); } catch (e) { toast(e.message); } }); };
const doc0 = PAGES.doc[0]; PAGES.doc[0] = () => { const d = by('docs', S.arg); if (d && d.out === LATER && !d.opening) { d.opening = true; api(docPath(d)).then(r => { Object.assign(by('docs', d.id) || d, docFrom(r), { opening: false }); if (S.page === 'doc') draw0(); }, e => { d.opening = false; d.out = ''; d.err = e.message; draw0(); }); } return doc0(); };
DO.cmp = (dep, b) => { const a = $('#cmpA').value, z = $('#cmpB').value; if (a === z) return toast('Choose two different documents'); busy(b, `${READER} is comparing`, async () => { const r = await api(`/departments/${dep}/documents/compare-analysis`, { method: 'POST', body: JSON.stringify({ left_doc_id: +a, right_doc_id: +z }) }); UI.cmp = { dept: dep, a, b: z, out: r.comparison_output }; repaint(); }); };
const takeSuggestions = (key, dep, j) => { const l = (j.suggestions || []).filter(s => s && s.description); if (!l.length) throw new Error('No tasks were found in this text.'); Pads[key] = { dept: dep, rows: l.map(s => { const w = (s.assigned_employee_id && staff(s.assigned_employee_id)) || people().find(p => p.des && p.des.toLowerCase() === String(s.assigned_agency || '').toLowerCase()); return padRow({ text: String(s.description), agency: w ? '' : str(s.assigned_agency), who: w ? w.id : '', prio: PRIO.includes(s.priority) ? s.priority : 'Normal', due: d10(s.deadline_date), tg: str(s.time_given), remarks: str(s.remarks), proof: str(s.source_snippet), sure: typeof s.confidence === 'number' ? Math.min(1, Math.max(0, s.confidence)) : null, dup: sameAs(String(s.description), dep) }); }) }; drawPad(key); };
DO.meetAI = (id, b) => { const typed = $('#mNotes')?.value.trim(), m0 = meetOf(id); if (!typed && !m0.notes && !m0.rows.length) return toast('Write some notes or action points first'); busy(b, `${READER} is reading the notes`, async () => { if (typed && typed !== m0.notes) meetOf(id).notes = typed; await send(true); const m = meetOf(id) || m0; takeSuggestions('meet-' + id, m.dept, await api(`/departments/${m.dept}/meetings/${m.id}/task-suggestions`, { method: 'POST', body: '{}' })); }); };
DO.docAI = (id, b) => { const d = by('docs', id); busy(b, `${READER} is reading the analysis`, async () => takeSuggestions('doc-' + id, d.dept, await api(docPath(d) + '/task-suggestions', { method: 'POST', body: '{}' }))); };

/* ---- users: passwords go only to the sign-in service ---- */
const access0 = PAGES.access[0]; let usersAt = 0; PAGES.access[0] = () => { if (Date.now() - usersAt > 20000) { usersAt = Date.now(); pullUsers().then(() => S.page === 'access' && draw0()); } return access0(); };
const userSave = async (id, body, words) => { try { await api('/auth/users' + (id ? '/' + id : ''), { method: id ? 'PUT' : 'POST', body: JSON.stringify(body) }); await pullUsers(); toast(words); draw0(); return true; } catch (e) { toast(e.message); draw0(); return false; } };
ON.mod = (k, el) => { const u = by('users', el.dataset.id); userSave(u.id, { module_access: el.checked ? [...u.mods, k] : u.mods.filter(x => x !== k) }, 'Access changed'); };
FORM.user = async (v, f) => { const mods = v.role === 'admin' ? MODULES.map(m => m[0]) : new FormData(f).getAll('m'), b = { username: v.name, role: v.role, email: v.email, hint: v.hint, module_access: mods }; if (v.password) b.password = v.password; if (await userSave(v.id, b, v.id ? 'User saved' : 'User created')) shut($('#dlg')); };
DO.userDel = id => { const u = by('users', id); sure(`Delete ${u.name}?`, 'They will not be able to sign in.', 'Delete user', async () => { try { await api('/auth/users/' + id, { method: 'DELETE' }); if (UI.as === id) UI.as = ''; await pullUsers(); toast('User deleted'); draw0(); } catch (e) { toast(e.message); } }); };

/* ---- calendars ---- */
const readCalendar = async quiet => { try { const w = monday(TODAY), r = await api('/planner/sync-ics', { method: 'POST', body: JSON.stringify({ start_date: isoDay(plus(w, -7)), end_date: isoDay(plus(w, 60)) }) }); if (!quiet) toast(`Calendar read: ${r.created} new, ${r.updated} checked, ${r.deleted} removed`); if (r.created || r.deleted) await fetchAll(!quiet); } catch (e) { if (!quiet) toast(e.message); } };
DO.sync = async () => { await send(true); if (!DB.set.ics) return toast('Add the calendar link in Settings first'); shut($('#dlg')); toast('Reading your calendar'); readCalendar(); };
DO.subLink = () => { const u = `${location.origin}/api/planner/export.ics?token=${DB.set.token}`; box({ title: 'Subscribe link', html: () => `<p>Your phone calendar can follow the planner through this private link.</p>${fld('Web link', `<input readonly value="${esc(u)}">`)}${fld('For Apple Calendar', `<input readonly value="${esc(u.replace(/^https?/, 'webcal'))}">`)}<div class="go">${btn('Copy web link', 'subCopy:https', 'solid')}${btn('Copy Apple link', 'subCopy:webcal', 'line')}${btn('Make a new key', 'subNew', 'line')}</div><p class="foot">Anyone with the link can read the planner. Making a new key stops the old link.</p>` }); };
DO.subCopy = k => { const u = `${location.origin}/api/planner/export.ics?token=${DB.set.token}`; copy(k === 'webcal' ? u.replace(/^https?/, 'webcal') : u, 'Link copied'); };
DO.subNew = () => sure('Make a new key?', 'Calendars that use the old link will stop updating.', 'Make new key', async () => { try { const r = await api('/planner/settings/rotate-export-token', { method: 'POST' }); DB.set.token = str(r.outbound_ics_token); if (DB.set.raw) DB.set.raw.outbound_ics_token = r.outbound_ics_token; toast('New key made'); DO.subLink(); } catch (e) { toast(e.message); } });

/* ---- panchayats ---- */
ON.vPlace = (v, el) => { const ids = el.dataset.id.split(' '); if (!v) return; const on = taskVisits().open.find(o => o.ts.some(t => ids.includes(t.id)))?.on || today(); edit(v === 'none' ? 'Not counted as a visit' : `Marked at ${by('gps', v).name}`, () => { ids.forEach(k => { DB.placed[k] = v; }); if (v !== 'none' && !DB.visits.some(x => x.gp === v && x.on === on)) DB.visits.push({ id: uid(), gp: v, on, type: 'exact', notes: brief(ids.map(k => byId(k)?.no).filter(Boolean).join(', '), 200) }); }); taskVisits().open.length ? DO.vOpen() : shut($('#dlg')); };
ON.gpCsv = async (_, el) => {
  const f = el.files[0]; if (!f) return; const Q = parseCSV(await f.text()), h = (Q.shift() || []).map(c => c.trim().toLowerCase().replace(/\s+/g, '_')), at = k => h.indexOf(k), need = ['district', 'block', 'gram_panchayat'].filter(k => at(k) < 0); if (need.length) return toast(`Column missing: ${need.join(', ')}`);
  const tidy = s => String(s || '').replace(/\s+/g, ' ').trim(), key = g => [g.district, g.block, g.name].map(s => tidy(s).toLowerCase()).join('|'), all = new Map([...DB.gps, ...(DB.gpsOther || [])].map(g => [key(g), g])), seen = new Set(), l = [];
  for (const r of Q) { const c = k => at(k) < 0 ? '' : tidy(r[at(k)]), g = { district: c('district'), block: c('block') || 'Unassigned', name: c('gram_panchayat') }; if (!g.name || seen.has(key(g))) continue; seen.add(key(g)); const own = c('sample_villages').split(/\s*[;,|]\s*/).filter(Boolean), lat = parseFloat(c('latitude')) || null, lng = parseFloat(c('longitude')) || null, was = all.get(key(g)); l.push({ ...(was || { id: uid() }), ...g, own, vill: own, lat, lng, lat0: lat, lng0: lng, shape: undefined }); }
  const ds = new Set(l.map(g => g.district)), d = [...ds][0]; if (!l.length) return toast('No panchayats were found in this file'); if (ds.size !== 1) return toast('The file must have exactly one district'); const now = [...all.values()].filter(g => g.district === d), lost = now.filter(g => !seen.has(key(g))), away = DB.visits.filter(v => lost.some(g => g.id === v.gp)).length;
  sure('Replace the panchayat list?', `${many(l.length, 'panchayat')} of ${d}: ${l.filter(g => !all.has(key(g))).length} new, ${lost.length} no longer in the list.${away ? ` ${many(away, 'visit')} of those will go too.` : ' All visits stay.'}`, 'Replace list', () => { shut($('#dlg')); Object.assign(UI.visit, { block: '', state: '', q: '', last: null, gp: '', view: null, many: false }); UI.visit.picked.clear(); pref.set('district', d); edit(`${many(l.length, 'panchayat')} loaded`, () => { const out = new Set(lost.map(g => g.id)); DB.visits = DB.visits.filter(v => !out.has(v.gp)); DB.gpsOther = [...all.values()].filter(g => g.district !== d); DB.gps = shapeUp(l); }); });
};

/* ---- begin ---- */
(async () => {
  document.body.classList.add('dash'); $('#menuBtn').insertAdjacentHTML('afterend', '<button type="button" class="design inTop" role="switch" aria-checked="true" data-do="oldDesign" data-tip="Switch off to go back to the old design"><span>New design</span><i></i></button>');
  setLook(pref.get('look', '')); S.view = pref.get('taskView', 'list'); UI.dept.view = pref.get('deptView2', 'sheet'); if (!token()) return location.replace('/login'); $('#view').innerHTML = '<div class="page"><p class="none">Opening your dashboard…</p></div>'; pill();
  try { takeState(await api('/workspace/state')); } catch (e) { if (e.status !== 401) $('#view').innerHTML = `<div class="page"><p class="err">The dashboard could not be opened. ${esc(e.message)}</p><div class="go"><button class="solid" onclick="location.reload()">Try again</button><button class="line" onclick="localStorage.design='old';location.assign('/')">Open the old design</button></div></div>`; return; }
  pref.set('design', 'new'); go(); document.fonts.ready.then(() => S.page === 'today' && Field.draw()); pill(); if (maySee('planner') && DB.set.ics) setTimeout(() => readCalendar(true), 2500);
})();
