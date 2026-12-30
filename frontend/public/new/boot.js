'use strict';
/* Routing, events, the find palette, and choosing sample, live or backup data. */
const PAGES = { today: [todayPage, () => { Field.mount(); drawToday(); }], tasks: [tasksPage, drawTasks], planner: [plannerPage, plannerSplit], departments: [deptsPage], visits: [visitsPage, mapReady], todos: [todosPage, fitBare], officers: [officersPage], trends: [trendsPage, drawBacklog], access: [accessPage], dept: [deptPage], meeting: [meetingPage], doc: [docPage], session: [sessionPage] };
const HOME = { dept: 'departments', meeting: 'departments', doc: 'departments', session: 'departments' }, OWN = ['today', 'planner', 'visits'];
function splitOnly() {
  if (S.page === 'planner') return plannerSplit(); let v = null;
  if (S.page === 'visits' && UI.visit.tab !== 'plan') v = innerWidth > 900 ? $('.land .tell')?.offsetWidth : 0; const l = open().filter(isLate).length, a = open().length - l;
  document.documentElement.style.setProperty('--split', (v ?? Math.round(innerWidth * Math.min(.8, Math.max(.12, l / (l + a || 1))))) + 'px');
}
function render() {
  document.body.dataset.page = S.page; if (!maySee(S.page)) { $('#view').innerHTML = `<div class="page"><p class="none">${UI.as || !DASH ? `${esc(viewer().name)} cannot open this page. ${btn('Stop seeing as this user', 'as:')}` : 'Your sign-in does not include this page. An admin can add it under “Who can see what”.'}</p></div>`; nav(); source(); return; }
  nav(); $('#view').innerHTML = PAGES[S.page][0](); PAGES[S.page][1]?.(); if (S.page !== 'today') splitOnly(); source();
}
function nav() { const l = tabs(), n = $('#nav'), more = n.querySelector('.only'); l.forEach((k, i) => { const a = n.querySelector(`a[href="#${k}"]`); a.classList.toggle('xs', i > 3); n.insertBefore(a, more); }); $('.brand').href = '#' + l[0]; $$('#nav a').forEach(a => { const k = a.hash.slice(1); a.toggleAttribute('aria-current', k === (HOME[S.page] || S.page)); a.hidden = !maySee(k); }); $('#newBtn').hidden = !maySee('tasks'); $('#revBtn').hidden = !maySee('tasks'); }
/* Draw the same page again without losing the place, open sections, typed text or the cursor. */
function repaint() {
  const v = $('#view'), act0 = document.activeElement, id = v.contains(act0) ? act0.id : '', at = id && act0.selectionStart, keepV = $$('[data-keep][id]', v).map(e => [e.id, e.value, e.defaultValue]), op = $$('details[id]', v).map(d => [d.id, d.open]), y = scrollY, sx = $('.week .grid')?.scrollLeft;
  render(); keepV.forEach(([k, val, was]) => { const e = document.getElementById(k); if (e && val !== was) { e.value = val; if (k === 'jot') e.rows = Math.min(10, val.split('\n').length); } }); op.forEach(([k, o]) => { const d = document.getElementById(k); if (d) d.open = o; }); scrollTo(0, y); if (sx) $('.week .grid').scrollLeft = sx;
  if (id) { const e = document.getElementById(id); if (e) { e.focus({ preventScroll: true }); try { if (at != null) e.setSelectionRange(at, at); } catch { /* not a text field */ } } }
}
function refresh() {
  if (S.page === 'today') { Field.draw(); drawToday(); } else if (S.page === 'tasks') { drawTasks(); splitOnly(); } else repaint();
  if ($('#sheet').open) drawSheet(); source();
}
function go() {
  const m = /^([a-z]+)(?:-([\w]+))?$/.exec(location.hash.slice(1)) || []; $$('dialog[open]').forEach(d => d.id !== 'review' && shut(d)); S.page = PAGES[m[1]] ? m[1] : tabs()[0]; S.arg = m[2] || ''; S.picked.clear(); S.edit.clear(); UI.grid = UI.agenda = null; tipOff(); if (!maySee(S.page) && !m[1]) { location.hash = tabs()[0]; return; } if (!maySee(S.page) && S.page === 'today') { location.hash = tabs()[0]; return; } render(); scrollTo(0, 0);
}
const TASKPAGE = ['today', 'tasks', 'officers', 'trends'];
function source() {
  const b = $('#srcBtn'), k = TASKPAGE.includes(S.page) ? S.src : S.page === 'access' || (S.page === 'visits' && UI.visit.tab !== 'plan') ? (S.page === 'visits' ? S.src : 'sample') : DB.src; b.className = 'src ' + (S.busy ? 'busy' : k === 'sample' ? 'sample' : 'live'); $('span', b).textContent = S.busy ? 'Connecting' : k === 'live' ? 'Live, read-only' : k === 'backup' ? `Backup, ${DB.saved ? dm(D(DB.saved) || TODAY) : 'file'}` : 'Sample data';
}

/* ---------- live, sample or backup ---------- */
const staffFromTasks = () => { if (DB.src === 'backup') return; const m = new Map(); S.tasks.forEach(t => t.who.forEach(w => m.set(w.id, { ...w, dept: DB.staff.find(p => p.id === w.id)?.dept || '' }))); if (m.size) DB.staff = [...m.values()]; };
const merge = (fresh, states) => { const own = new Map(S.tasks.filter(t => t.mine).map(t => [t.id, t])), dead = S.gone || new Set(); return [...S.tasks.filter(t => t.mine || !states.includes(t.state)), ...fresh.filter(t => !own.has(t.id) && !dead.has(t.id))]; };
let lastLive = 0;
async function goLive(fresh, quiet) {
  S.err = ''; if (!quiet) { S.busy = true; source(); }
  if (!await Live.ready()) { S.busy = false; S.err = 'The Review Dashboard connector is not available in this view, so your live tasks cannot be shown here.'; source(); return false; }
  try {
    const op = await Live.pull('Pending,Overdue,Provisional Complete', fresh); lastLive = Date.now(); S.busy = false;
    if (S.src === 'live') { S.tasks = merge(op, ['open', 'check']); staffFromTasks(); if (!quiet || TASKPAGE.includes(S.page) || S.page === 'visits') refresh(); if (!quiet) toast('Live tasks refreshed'); }
    else { S.tasks = op; S.gone = null; S.full = false; S.src = 'live'; try { [DB.placed, DB.notVisit] = JSON.parse(pref.get('placed', '[{},[]]')); } catch { /* start clean */ } S.who = S.pile = null; S.more = {}; Field.first = true; staffFromTasks(); render(); toast(`Showing your ${op.length} open tasks, live`); try { localStorage.live = '1'; } catch { /* fine */ } }
    if (quiet) return true; const rest = await Live.pull('Completed,Closed', fresh); if (S.src !== 'live') return true; S.tasks = merge(rest.filter(t => !S.tasks.some(k => k.id === t.id && !k.mine && isOpen(k))), ['done', 'dropped']); S.full = true; staffFromTasks(); S.page === 'today' ? drawToday() : refresh(); return true;
  } catch (e) {
    S.busy = false; if (S.src === 'live') S.full = true; if (quiet) return false;
    S.err = { needs_reauth: 'The Review Dashboard connector needs you to sign in again in Claude settings.', server_not_connected: 'The Review Dashboard connector is not connected for this account.', response_too_large: 'The dashboard sent more than this page can take at once.' }[e && e.code] || 'The live tasks could not be loaded' + (e && e.message ? ': ' + brief(String(e.message), 160) : '.');
    source(); toast('Live tasks could not be loaded'); return false;
  }
}
/* Open tasks are read again every two minutes while the page is in view. Your changes here stay. */
const again = () => { if (!document.hidden && S.src === 'live' && Date.now() - lastLive > 12e4 && !S.edit.size && !$$('dialog[open]').length && !document.activeElement?.matches('input,textarea,select')) goLive(true, true); };
document.addEventListener('visibilitychange', again); setInterval(again, 3e4);
function useSample() { Object.keys(DB).forEach(k => delete DB[k]); Object.assign(DB, sampleStore()); S.tasks = sampleTasks(); S.gone = null; S.full = true; S.src = 'sample'; S.busy = false; S.who = S.pile = null; S.more = {}; S.f = { ...S.f, who: '', block: '', dept: '', also: '' }; Object.assign(UI, { as: '', sug: null }); render(); }
const NAMES = { departments: 'Departments', employees: 'Officers', agenda_points: 'Agenda points', department_meetings: 'Department meetings', dept_data_grids: 'Department figures', tasks: 'Tasks', todo_items: 'To-do items', review_programs: 'Review programmes', review_sessions: 'Review sessions', action_points: 'Action points', checklist_templates: 'Checklists', checklist_responses: 'Checklist ticks', planner_events: 'Planner events', planner_settings: 'Planner settings', field_visit_drafts: 'Proposed visits', field_visit_planning_notes: 'Visit notepad', document_attachments: 'Documents' };
function openBackup(j, name) { const { db, tasks } = fromBackup(j); Object.keys(DB).forEach(k => delete DB[k]); Object.assign(DB, db, { name }); S.tasks = tasks; S.gone = null; S.src = 'backup'; S.full = true; S.busy = false; S.err = ''; S.who = S.pile = null; S.more = {}; S.f = { ...S.f, who: '', block: '', dept: '', also: '' }; UI.visit.sug = null; UI.as = ''; Field.first = true; render(); }
ON.backupIn = async (_, el) => { const f = el.files[0]; if (!f) return; try { const j = JSON.parse(await f.text()); openBackup(j, f.name); if ($('#bkeep')?.checked) keep.put({ name: f.name, j }); srcBox(); } catch (e) { S.err = e instanceof SyntaxError ? 'This file is not a backup. Choose the .json file saved by the Backup button.' : e.message; srcBox(); } };
function srcBox() {
  const mix = { sample: 'invented', live: 'your live tasks, read-only', backup: 'from your backup file' }, bad = DB.src === 'backup' && DB.report.some(r => r[1] !== r[2]);
  $('#src').innerHTML = `<div class="bar"><h1>Where this data comes from</h1><button data-shut aria-label="Close">${icon('close')}</button></div>
  <dl class="facts"><dt>Tasks</dt><dd>${S.src === 'sample' ? 'Invented officers, villages and tasks' : mix[S.src][0].toUpperCase() + mix[S.src].slice(1)}</dd><dt>Everything else</dt><dd>${DB.src === 'backup' ? `From ${esc(DB.name)}${DB.saved ? ', saved ' + dmy(D(DB.saved) || TODAY) : ''}` : `Invented departments, meetings, planner, visit plans and to-dos${S.src === 'live' ? '. Visits on the map are read from your tasks' : ''}`}</dd></dl>
  <p>Changes you make here stay on this screen and are gone when you reload. Your real dashboard is never touched.</p>${S.err ? `<p class="err">${esc(S.err)}</p>` : ''}
  <div class="go"><button class="solid" id="srcLive">${S.src === 'live' ? 'Load live tasks again' : 'Show my live tasks'}</button>${S.src !== 'sample' || DB.src !== 'sample' ? '<button class="line" id="srcSample">Show sample data</button>' : ''}</div>
  <h2>See all your own departments, meetings and planner here</h2><p>Press Backup on the Overview page of your dashboard, then open that file here. It is read on this device only and is not uploaded.</p><div class="go"><label class="line file">Open a backup file<input type="file" accept=".json,application/json" data-on="backupIn"></label><label class="ck"><input type="checkbox" id="bkeep">Remember it in this browser</label></div>
  ${DB.src === 'backup' ? `<h2>${bad ? 'Some rows did not load' : 'Every row in the file is loaded'}</h2><table class="plain rep"><thead><tr><th>Part</th><th>In the file</th><th>Here</th></tr></thead><tbody>${DB.report.map(([k, a, b]) => `<tr class="${a !== b ? 'lateT' : ''}"><td>${NAMES[k] || esc(k)}</td><td>${a}</td><td>${b}</td></tr>`).join('')}</tbody></table>${DB.missing.length ? `<p class="err">Not shown: ${DB.missing.map(([k, n]) => `${esc(k)} (${n})`).join(', ')}</p>` : ''}<p class="foot">The backup leaves out the visits you marked, files attached to tasks, the text of documents, and users. Visits on the map are read from your tasks instead; users are invented here.</p>${DB.kept ? btn('Forget the remembered file', 'forget', 'line') : ''}` : ''}`; show($('#src'));
}
DO.forget = () => { keep.clear(); DB.kept = false; toast('The file is forgotten'); srcBox(); };

/* ---------- find ---------- */
let fi = 0, fl = [];
function findBox() { fi = 0; $('#find').innerHTML = `<label>${icon('find')}<input id="fq" autocomplete="off" placeholder="Task, officer, department, panchayat, or what you want to do" aria-label="Find"></label><ul id="fr" role="listbox"></ul>`; findRun(''); show($('#find')); $('#fq').focus(); $('#fq').oninput = e => { fi = 0; findRun(e.target.value); }; }
function findRun(q) {
  const w = q.toLowerCase().split(/\s+/).filter(Boolean), hit = s => w.every(k => s.toLowerCase().includes(k)), O = officers(), to = h => () => { location.hash = h; };
  const A = [['tasks', 'Start a review meeting', () => startReview()], ['tasks', 'Give a new task', newBox], ['planner', 'Add an event', () => DO.event(`new:${today()}`)], ['planner', 'Day message', () => DO.dayMsg(today())], ['tasks', 'Late tasks', () => jump('late')], ['tasks', 'Tasks marked for today', () => jump('today')], ['tasks', 'Tasks with no update in 7 days', () => { jump('open'); S.f.also = 'quiet'; if (S.page === 'tasks') drawTasks(); }], ['officers', 'Officer ranking', to('officers')], ['officers', 'Picture for WhatsApp', drawPic], ['planner', 'Planner', to('planner')], ['departments', 'Departments', to('departments')], ['visits', 'Field visits', to('visits')], ['todos', 'To do', to('todos')], ['trends', 'Trends', to('trends')], ['access', 'Who can see what', to('access')], ['today', 'Save a backup', () => DO.backup()]].filter(a => maySee(a[0]) && hit(a[1])).map(a => ({ h: `<b>${a[1]}</b>`, go: a[2] }));
  const kind = (k, name, sub, h) => ({ h: `<b>${esc(name)}</b><span>${esc(sub)}</span><small>${k}</small>`, go: to(h) });
  const P = w.length && maySee('tasks') ? O.filter(o => hit(o.name + ' ' + o.des)).slice(0, 4).map(o => ({ h: `<span class="av">${esc(o.ini)}</span><b>${esc(o.name)}</b><span>${esc(o.des)}</span><small>${o.late} late, ${o.ahead} ahead</small>`, go: () => { S.who = o.id; S.pile = null; if (!maySee('today')) { S.f = { ...S.f, show: 'open', who: o.id }; S.page === 'tasks' ? render() : location.hash = 'tasks'; } else S.page === 'today' ? refresh() : location.hash = 'today'; } })) : [];
  const X = w.length ? [...(maySee('departments') ? depts().filter(d => hit(d.name + ' ' + d.short + ' ' + d.head)).slice(0, 3).map(d => kind('Department', d.name, d.head, 'dept-' + d.id)) : []), ...(maySee('departments') ? DB.docs.filter(d => hit(d.name)).slice(0, 2).map(d => kind('Document', d.name, dept(d.dept)?.name || '', 'doc-' + d.id)) : []), ...(maySee('visits') ? DB.gps.filter(g => hit(g.name + ' ' + g.hi + ' ' + g.block)).slice(0, 3).map(g => ({ h: `<b>${esc(g.name)}</b><span>${esc(g.block)}</span><small>Panchayat</small>`, go: () => DO.gpGo(g.id) })) : []), ...(maySee('todos') ? DB.todos.filter(t => t.status === 'Open' && hit(t.title)).slice(0, 2).map(t => ({ h: `<b>${esc(brief(t.title, 70))}</b><small>To do</small>`, go: () => { Object.assign(UI.todo, { q: t.title, show: 'open', link: '' }); S.page === 'todos' ? render() : location.hash = 'todos'; } })) : []), ...(maySee('planner') ? DB.events.filter(e => hit(e.title) && e.date >= today()).slice(0, 2).map(e => ({ h: `<b>${esc(e.title)}</b><span>${wdm(D(e.date))}</span><small>Planner</small>`, go: () => { UI.plan.monday = monday(D(e.date)); UI.plan.day = e.date; S.page === 'planner' ? render() : location.hash = 'planner'; } })) : [])] : [];
  const T = w.length && maySee('tasks') ? S.tasks.filter(t => hit(t.no + ' ' + t.text + ' ' + t.agency + ' ' + t.who.map(p => p.name + ' ' + p.des).join(' '))).sort((a, b) => isOpen(b) - isOpen(a) || a.due - b.due).slice(0, 7).map(t => ({ h: `<em class="${t.state === 'done' ? 'done' : t.state === 'dropped' ? 'shut' : isLate(t) ? 'late' : 'ahead'}">${isOpen(t) ? dueWords(t) : t.state === 'done' ? 'Completed' : 'Closed'}</em><span class="tx">${esc(brief(gist(t.text), 110))}</span>`, go: () => openTask(t.id) })) : [];
  fl = [...P, ...X, ...T, ...(w.length ? A.slice(0, 4) : A)]; fi = Math.min(fi, Math.max(0, fl.length - 1));
  $('#fr').innerHTML = fl.map((x, i) => `<li role="option" aria-selected="${i === fi}" data-fi="${i}">${x.h}</li>`).join('') || '<li class="none">Nothing matches</li>';
}
const jump = k => { S.f = { ...S.f, show: k, q: '', who: '', block: '', dept: '', also: '' }; S.limit = 50; S.page === 'tasks' ? render() : location.hash = 'tasks'; };
const findGo = i => { const x = fl[i]; if (!x) return; shut($('#find')); x.go(); };
$('#find').addEventListener('keydown', e => { const d = { ArrowDown: 1, ArrowUp: -1 }[e.key]; if (d) { e.preventDefault(); fi = (fi + d + fl.length) % fl.length; $$('#fr li').forEach((l, i) => { l.setAttribute('aria-selected', i === fi); if (i === fi) l.scrollIntoView({ block: 'nearest' }); }); } if (e.key === 'Enter') { e.preventDefault(); findGo(fi); } });

/* ---------- one listener for every button ---------- */
document.addEventListener('click', e => {
  $$('details.dots[open],details.why[open]').forEach(d => { if (!d.contains(e.target)) d.open = false; });
  if (e.target.matches('dialog.sheet,dialog.box,dialog.palette')) { shut(e.target); return; }
  const b = e.target.closest('button,a,[data-fi],[data-do]'); if (!b || b.disabled) return; const s = b.dataset;
  if (Date.now() - (Field.quiet || 0) < 250 && b.matches('.ev,.slot')) return; if (s.tip) tipOff();
  if (s.went) { SB.sent.add(s.went); setTimeout(sendLinks, 60); return; }
  if (s.do !== undefined) { const i = s.do.indexOf(':'), k = i < 0 ? s.do : s.do.slice(0, i); b.closest('details.dots')?.removeAttribute('open'); if (DO[k]) DO[k](i < 0 ? '' : s.do.slice(i + 1), b, e); }
  else if (b.matches('.piles .t')) { if (Date.now() - (Field.quiet || 0) > 250) { tipOff(); S.order = [...open()].sort((x, y) => x.due - y.due).map(t => t.id); openTask(s.id); } }
  else if (s.open) { S.order = $$('[data-open]', b.closest('main') || document).map(k => k.dataset.open).filter((k, i, a) => a.indexOf(k) === i); openTask(s.open); }
  else if (s.done) doneOne(s.done);
  else if (s.week) moveOne(s.week, later(byId(s.week), 7));
  else if (s.msg) { const t = byId(s.msg), w = t.who.find(k => k.id === s.to); compose(w ? [w] : t.who, [t]); }
  else if (s.msgwho) { const o = officers().find(k => k.id === s.msgwho), l = o.open.filter(isLate); compose([o], (l.length ? l : o.open).sort((x, y) => x.due - y.due)); }
  else if (s.pile) { S.pile = S.pile === s.pile ? null : s.pile; Field.light(); drawToday(); }
  else if (s.who) { S.who = S.who === s.who ? null : s.who; Field.words(); Field.light(); drawToday(); }
  else if (b.id === 'clear') { S.who = S.pile = null; Field.words(); Field.light(); drawToday(); }
  else if (s.more) { S.more[s.more] = true; drawToday(); }
  else if (s.show) { S.f.show = s.show; S.limit = 50; S.picked.clear(); drawTasks(); }
  else if (b.id === 'moreT') { S.limit += 50; drawTasks(); }
  else if (b.id === 'wipe') { S.f = { ...S.f, q: '', who: '', block: '', dept: '', also: '' }; render(); }
  else if (s.bulk) bulk(s.bulk);
  else if (s.block) { S.f = { ...S.f, show: 'open', block: s.block, who: '', q: '', dept: '', also: '' }; location.hash = 'tasks'; }
  else if (s.gowho) { S.f = { ...S.f, show: 'open', who: s.gowho, block: '', q: '', dept: '', also: '' }; location.hash = 'tasks'; }
  else if (b.id === 'share') document.fonts.ready.then(drawPic);
  else if (b.id === 'savePic') save(`officer-ranking-${isoDay(TODAY)}.png`, picBlob);
  else if (b.id === 'copyPic') { try { navigator.clipboard.write([new ClipboardItem({ 'image/png': picBlob })]).then(() => toast('Picture copied'), () => toast('Copy was blocked. Press and hold the picture instead.')); } catch { toast('Copy was blocked. Press and hold the picture instead.'); } }
  else if (s.step) { const n = S.order[S.order.indexOf(sheetId) + +s.step]; if (n && byId(n)) { sheetId = n; noteEd = -1; swapId = ''; $('#noteIn').value = ''; drawSheet(); $('#sheet').scrollTop = 0; } }
  else if (s.mv) moveOne(sheetId, later(byId(sheetId), +s.mv));
  else if (s.end) { const t = byId(sheetId), was = t.state; change([sheetId], act[s.end], `${t.no} ${{ done: 'marked complete', check: 'marked provisionally complete', reopen: was === 'check' ? 'is not complete yet' : 'opened again' }[s.end]}`); }
  else if (s.why) change([sheetId], t => act.drop(t, s.why), `${byId(sheetId).no} closed without doing`);
  else if (s.lang) setLang(s.lang);
  else if (b.id === 'copyM') copy(SB.own ? $('#msgT').value : forOne($('#msgT').value, null), 'Message copied');
  else if (s.fi) findGo(+s.fi);
  else if ('shut' in s) shut(b.closest('dialog'));
  else if (b.id === 'findBtn') findBox();
  else if (b.id === 'newBtn') newBox();
  else if (b.id === 'revBtn') startReview();
  else if (b.id === 'srcBtn') srcBox();
  else if (b.id === 'srcLive') { shut($('#src')); goLive(true).then(ok => ok || srcBox()); }
  else if (b.id === 'srcSample') { shut($('#src')); try { localStorage.removeItem('live'); } catch { /* fine */ } useSample(); }
  if (b.matches('a[href^="#"]') && b.closest('dialog')) shut(b.closest('dialog'));
});
let qt; document.addEventListener('input', e => { const t = e.target; if (t.id === 'q') { clearTimeout(qt); qt = setTimeout(() => { S.f.q = t.value; S.limit = 50; drawTasks(); }, 120); } if (t.type === 'search' && t.dataset.on) { clearTimeout(qt); qt = setTimeout(() => ON[t.dataset.on](t.value, t), 140); } });
document.addEventListener('change', e => {
  const t = e.target; if (t.dataset.on && t.type !== 'search' && ON[t.dataset.on]) return void ON[t.dataset.on](t.value, t);
  if (t.dataset.pick) { t.checked ? S.picked.add(t.dataset.pick) : S.picked.delete(t.dataset.pick); const y = scrollY, id = t.dataset.pick; drawTasks(); scrollTo(0, y); $(`[data-pick="${CSS.escape(id)}"]`)?.focus({ preventScroll: true }); }
  const F = { fWho: 'who', fBlock: 'block', fDept: 'dept', fAlso: 'also', fSort: 'sort' }[t.id]; if (F) { S.f[F] = t.value; if (F === 'sort') S.f.dir = 1; S.limit = 50; drawTasks(); }
  if (t.id === 'dueIn') { const d = parseDay(t.value); if (d) moveOne(sheetId, d); }
});
document.addEventListener('submit', e => { const f = e.target; if (f.id === 'noteF') { e.preventDefault(); const v = $('#noteIn').value.trim(); if (v) { $('#noteIn').value = ''; change([sheetId], t => note(t, v), 'Update added'); } } else if (f.dataset.form) { e.preventDefault(); FORM[f.dataset.form](values(f), f, e.submitter); } });
document.addEventListener('keydown', e => {
  if ((e.key === 'k' && (e.metaKey || e.ctrlKey)) || (e.key === '/' && !e.target.matches('input,textarea,select'))) { if ($$('dialog[open]').length) return; e.preventDefault(); findBox(); return; }
  if (e.key === 'Enter' && !e.shiftKey && e.target.matches('#jot,#agNew') && !e.target.value.includes('\n')) { e.preventDefault(); e.target.form.requestSubmit(); return; }
  if (e.key === 'Enter' && e.target.matches('.bare')) { e.preventDefault(); e.target.blur(); return; }
  if (e.target.matches('input,textarea,select') || e.metaKey || e.ctrlKey || e.altKey) return;
  if ($('#sheet').open && $$('dialog[open]').length === 1) { if (e.key === 'ArrowRight') $('[data-step="1"]')?.click(); if (e.key === 'ArrowLeft') $('[data-step="-1"]')?.click(); return; }
  if ($$('dialog[open]').length) return;
  if (e.key === 'r' && maySee('tasks')) startReview(); if (e.key === 'n' && maySee('tasks')) { e.preventDefault(); newBox(); }
  if (e.key === 'Escape' && (S.who || S.pile)) { S.who = S.pile = null; refresh(); }
  if (S.page === 'planner' && e.key === 'ArrowRight') DO.week(1); if (S.page === 'planner' && e.key === 'ArrowLeft') DO.week(-1);
});
addEventListener('hashchange', go);
let rz, lastW = innerWidth; new ResizeObserver(() => { if (innerWidth === lastW && Field.W === innerWidth) return; clearTimeout(rz); rz = setTimeout(() => { lastW = Field.W = innerWidth; if (S.page === 'today') Field.draw(); else { splitOnly(); drawBacklog(); mapFit(true); } }, 80); }).observe(document.documentElement);

async function start(d) {
  if (d && d.f) S.f = { ...S.f, ...d.f }; if (d && d.draft) draft = d.draft; setLook(pref.get('look', '')); S.view = pref.get('taskView', 'list'); UI.dept.view = pref.get('deptView2', 'sheet');
  Object.assign(DB, sampleStore()); S.tasks = sampleTasks(); go(); document.fonts.ready.then(() => S.page === 'today' && Field.draw());
  const k = await keep.get(); if (k && k.j) { try { openBackup(k.j, k.name); DB.kept = true; toast(`Showing your backup, ${k.name}`); return; } catch { keep.clear(); } }
  goLive();
}
if (!DASH) { window.claude?.hot?.snapshot(() => ({ f: S.f, draft }));
window.claude?.hot?.ready ? window.claude.hot.ready(start) : start(window.claude?.hot?.data ?? {}); }
