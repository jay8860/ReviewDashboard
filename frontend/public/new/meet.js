'use strict';
/* The department review in the meeting hall: one point at a time, only the points that need talking about.
   Each direction is saved at once as a task. At the end the minutes are already written. */
const PB = { dept: '', stage: 'set', scope: 'need', part: '', q: [], i: 0, given: [], fix: false };
const friday = () => { const n = (5 - TODAY.getDay() + 7) % 7; return day(n < 2 ? n + 7 : n); };
const beforeNext = () => { const n = nextReview(PB.dept); return n && n > today() ? n : day(14); };
const QUICK = [
  ['Finish it by the next review', () => 'Finish this before the next review.', beforeNext],
  ['Block-wise list by Friday', () => 'Give the block-wise list by Friday.', friday],
  ['Visit the weakest block', a => { const l = inBlocks(a.ach).map(b => [b, pair(a, b)]).filter(([, p]) => p.t).sort((x, y) => x[1].a / x[1].t - y[1].a / y[1].t); return `Visit ${l[0] ? l[0][0] : 'the weakest block'} and give a report.`; }, () => day(7)],
  ['Explain the delay', () => 'Explain the reason for the delay in writing.', () => day(3)],
  ['Joint meeting this week', () => 'Hold a joint meeting of the officers concerned this week.', () => day(6)]
];
const pbPool = () => openAgenda(PB.dept).filter(a => !PB.part || a.part === PB.part);
const openDir = a => ['late', 'open', 'check'].includes(dirOf(a)?.k) || ptTasks(a).some(isLate), needs = a => openDir(a) || ['bad', 'slow'].includes(stands(a));
/* Late directions first, then other open ones, then what is behind, then what nobody filled. */
const pbRank = a => lateDir(a) ? 0 : openDir(a) ? 1 : { bad: 2, slow: 3, blank: 4, free: 5, ok: 6 }[stands(a)];
const pbQueue = () => { const l = pbPool(), no = new Map(l.map((a, i) => [a.id, i])), f = { need: needs, blank: a => needs(a) || stands(a) === 'blank', all: () => true }[PB.scope]; return l.filter(f).sort((a, b) => (PB.scope === 'all' ? 0 : pbRank(a) - pbRank(b)) || no.get(a.id) - no.get(b.id)).map(a => a.id); };
const pbIds = one => { PB.dept = one(PB.dept); PB.q = PB.q.map(one); PB.given = PB.given.map(one); if (SH.dept) SH.dept = one(SH.dept); if (SH.open) SH.open = one(SH.open); };
DO.pbp = id => { Object.assign(PB, { dept: id, stage: 'set', part: SH.dept === id ? SH.part : '', q: [], i: 0, given: [], fix: false }); const l = pbPool(); PB.scope = l.some(needs) ? 'need' : l.some(a => stands(a) === 'blank') ? 'blank' : 'all'; pbDraw(); show($('#pbp')); };
const pbNow = () => by('agenda', PB.q[PB.i]);

function pbDraw() {
  const el = $('#pbp'), d = dept(PB.dept); if (!d) return; const top = (words, more) => `<div class="ptop"><b>${esc(d.name)}</b><span>${words}</span>${more}</div>`; el.dataset.stage = PB.stage;
  if (PB.stage === 'set') {
    const l = pbPool(), P = parts(d.id), n = k => { const s = PB.scope; PB.scope = k; const r = pbQueue().length; PB.scope = s; return r; }, L = [['need', 'What is behind, and directions still open'], ['blank', 'Also the points nobody has filled'], ['all', 'Every point, in the order of the sheet']].map(([k, w]) => [k, w, n(k)]);
    el.innerHTML = `${top('Department review', '<button data-shut>Close</button>')}<div class="psum"><h1>What do you want to go through?</h1>${P.length > 1 ? fld('Part of the department', `<select id="pPart">${opt('', 'Every part', PB.part)}${P.map(p => opt(p, p, PB.part)).join('')}</select>`) : ''}<div class="opts">${L.map(([k, w, c]) => `<label class="opt"><input type="radio" name="pscope" value="${k}" ${PB.scope === k ? 'checked' : ''} ${c ? '' : 'disabled'}><span>${w}</span><b class="n">${c}</b></label>`).join('')}</div>${mix(count(l), 'smix tall')}<p class="foot">${many(l.length, 'point')} in the sheet. The rest are not read out.</p><div class="go"><button class="solid" data-p="go" ${pbQueue().length ? '' : 'disabled'}>Begin</button></div></div>`; return;
  }
  if (PB.stage === 'end') {
    const G = PB.given.map(id => by('agenda', id)).filter(a => a && a.dir), who = new Map(); G.forEach(a => (a.dirTask && byId(a.dirTask)?.who || []).forEach(w => (who.get(w.id) || who.set(w.id, { w, l: [] }).get(w.id)).l.push(a)));
    el.innerHTML = `${top('End of the review', '<button data-p="back1">Back to the points</button><button data-shut>Close</button>')}<div class="psum"><h1>${G.length ? `${many(G.length, 'direction')} given` : 'No direction given'}</h1><p>${G.length ? 'Each is already a task with its officer and date, and comes up first in the next review. ' : ''}Saving the review marks today’s meeting as held, writes the minutes, and keeps today’s figures so that the next review shows what has changed.</p><div class="go"><button class="solid" data-p="save">Save the review</button>${G.length ? '<button class="line" data-p="copy">Copy message for the group</button>' : ''}</div>${G.length ? `<ol class="plist">${G.map(a => `<li><b>${esc(a.dir)}</b><small>${esc(a.title)}. ${esc(a.dirTo || 'No officer')}, by ${dm(D(a.dirDue))}</small></li>`).join('')}</ol>` : ''}${who.size ? `<h2>Send each officer their part</h2><ul class="plines">${[...who.values()].map(x => `<li><span><b>${esc(x.w.name)}</b><small>${esc(x.w.des)}, ${many(x.l.length, 'direction')}</small></span><button class="mini" data-p="say" data-id="${esc(x.w.id)}">${icon('chat')}Message</button></li>`).join('')}</ul>` : ''}</div>`; return;
  }
  const a = pbNow(); if (!a) { PB.stage = 'end'; return pbDraw(); } const s = stands(a), p = pair(a), num = a.kind === 'number', dr = dirOf(a), mine = PB.given.includes(a.id), no = openAgenda(d.id).findIndex(x => x.id === a.id) + 1, was = total(a.pAch, a), aim = total(a.tgt, a), nw = mine ? D(a.dirDue) : null;
  el.innerHTML = `${top(`Point ${PB.i + 1} of ${PB.q.length}`, '<button data-p="end">End review</button>')}<div class="ptrack">${PB.q.map((id, i) => `<button data-p="at" data-id="${i}" class="${i < PB.i ? 'was' : ''}${PB.given.includes(id) ? ' gave' : ''}" ${i === PB.i ? 'aria-current="step"' : ''} aria-label="Point ${i + 1}"><i></i></button>`).join('')}</div>
  <div class="pstage"><div class="huge">${num ? p.a === null ? `<b class="t-blank">?</b>Nobody has filled this${aim !== null ? `. Target ${fig(aim, a)}` : ''}` : `<b class="t-${s} n">${fig(p.a, a)}</b>${aim !== null ? `${a.rule === 'limit' ? 'against a limit of' : 'against a target of'} ${fig(aim, a)}` : 'no target yet'}${a.unit && a.unit !== '%' ? ` ${esc(a.unit)}` : ''}` : `<b class="wordy t-${s}">${STEP[a.step]}</b>`}</div>
  <div class="ptalk"><small>${[SECS[secAt(a)]?.[1], a.part && esc(a.part), `point ${no} in the sheet`].filter(Boolean).join(', ')}</small><h1${a.title.length > 90 ? ' class="long"' : ''}>${esc(a.title)}</h1><p>${esc(a.posts || 'Officer not named')}${a.note ? `. Target: ${esc(a.note)}` : ''}</p>${PB.fix ? `<div class="pfix">${cells(a, 'ach')}<label>Remark<input data-fg="${esc(a.id)}" data-ft="rem" data-k="words" value="${esc(a.rem)}"></label>${btn('Done', 'pbFix')}</div>` : `${blockBars(a) || (num && p.t && p.a !== null ? `${bar1(a, p, s)}<p class="t-${s}">${STAND[s]}, ${share(a, p)}</p>` : '')}`}
  <div class="pfacts">${still(a) ? '<p class="t-bad"><b>No change since the last review.</b></p>' : was !== null && num ? `<p>Last review: ${fig(was, a)}.</p>` : ''}${a.dir ? `<p><b>${mine ? 'Direction given now' : 'Last direction'}:</b> ${esc(a.dir)} <span class="d-${dr.k}">${mine && nw ? `By ${dm(nw)}` : dr.words}</span>${mine ? ' <button class="mini" data-p="undo">Take back</button>' : ''}</p>` : ''}${(L => L.length ? `<div class="ptks"><b>Tasks on this point</b><ul class="tkls">${L.map(t => tkLine(t, a, false)).join('')}</ul></div>` : '')(ptTasks(a).filter(t => t.id !== a.dirTask && isOpen(t)))}${a.rem ? `<p><b>Department says:</b> ${esc(a.rem).replace(/\n/g, '<br>')}</p>` : ''}${(d.cols || []).filter(c => a.ext?.[c.n]).map(c => `<p><b>${esc(c.n)}:</b> ${esc(a.ext[c.n])}</p>`).join('')}${PB.fix ? '' : `<button class="mini" data-p="fix">${num ? 'Correct the figure' : 'Change the step'}</button>`}</div></div></div>
  <form class="pdeck" id="pForm"><div class="seg">${QUICK.map((q, i) => `<button type="button" data-p="quick" data-id="${i}">${q[0]}</button>`).join('')}</div><div class="pline"><input id="pDir" name="text" autocomplete="off" placeholder="${mine ? 'Another direction instead' : 'Direction, if any'}" aria-label="Direction">${chooser('who', postsToStaff(a).map(x => x.id), 3, 'Officer', a.dept)}<input id="pDue" name="due" type="date" min="${today()}" value="${beforeNext()}" aria-label="By when" required><button type="button" class="line" data-p="prev" ${PB.i ? '' : 'disabled'}>Back</button><button class="solid">Next</button></div></form>`;
  if (matchMedia('(hover:hover)').matches && !PB.fix) $('#pDir').focus({ preventScroll: true }); el.scrollTop = 0;
}
DO.pbFix = () => { PB.fix = false; pbDraw(); };
/* Saves what is typed. A second direction on the same point in the same meeting changes the first one, it does not add a task. */
function pbTake() {
  const a = pbNow(), f = $('#pForm'); if (!a || !f) return; const v = values(f), text = v.text; if (!text) return; const who = v.who.split(',').filter(Boolean), due = D(v.due) ? v.due : day(7);
  if (PB.given.includes(a.id) && a.dirTask && byId(a.dirTask)) { const t = byId(a.dirTask); Object.assign(t, { text: `${a.title}: ${text}`, due: D(due), who: who.map(staff).filter(Boolean).map(({ id, name, first, ini, des, phone }) => ({ id, name, first, ini, des, phone })), mine: true }); Object.assign(a, { dir: text, dirDue: due, dirTo: t.who.map(w => w.des).join(', ') }); }
  else { PB.old ||= {}; PB.old[a.id] = { dir: a.dir, dirTo: a.dirTo, dirDue: a.dirDue, dirOn: a.dirOn, dirTask: a.dirTask }; giveDirection(a, text, who, due); PB.given.push(a.id); } keepSafe();
}
const pbMove = n => { pbTake(); PB.fix = false; PB.i += n; if (PB.i >= PB.q.length) PB.stage = 'end'; pbDraw(); };
function pbMinutes() {
  const l = PB.q.slice(0, PB.stage === 'end' ? PB.q.length : PB.i + 1).map(id => by('agenda', id)).filter(Boolean), c = count(pbPool()), pos = a => a.kind === 'number' ? (p => p.a === null ? 'not filled' : `${fig(p.a, a)}${p.t !== null ? ` of ${fig(p.t, a)}, ${STAND[stands(a)].toLowerCase()}` : ''}`)(pair(a)) : STEP[a.step].toLowerCase();
  return `Department review of ${dept(PB.dept).name}${PB.part ? `, ${PB.part}` : ''}, ${dmy(TODAY)}.\n${STANDS.filter(k => c[k]).map(k => `${c[k]} ${STAND[k].toLowerCase()}`).join(', ')}.\n\nPoints discussed:\n${l.map((a, i) => `${i + 1}. ${a.title}: ${pos(a)}.${a.rem ? ` ${a.rem.replace(/\n/g, '; ')}` : ''}${PB.given.includes(a.id) ? ` Direction: ${a.dir}` : ''}`).join('\n')}`;
}
function pbSave() {
  const id = PB.dept, note = pbMinutes(), G = PB.given.map(k => by('agenda', k)).filter(a => a && a.dir), pool = pbPool().map(a => a.id); let mid = ''; shut($('#pbp'));
  edit('Review saved, with its minutes', () => {
    const d = dept(id), m = deptMeets(id).find(k => k.date === today() && k.status !== 'Cancelled') || addMeet({ dept: id, date: today(), time: toTime(Math.floor(new Date().getHours() * 60 / 30) * 30), with: d.head }); mid = m.id;
    const add = G.map(a => [`${a.title}: ${a.dir}`, a.dirTo, dmy(D(a.dirDue)), 'Open', '']); m.status = 'Done'; m.snap = snapAgenda(id); m.notes = m.notes && !m.notes.includes(note) ? `${m.notes}\n\n${note}` : note; if (m.rows.length && m.cols.join() !== ACTION_COLS.join()) m.notes += `\n\nDirections:\n${add.map(r => `${r[0]} (${r[1]}, ${r[2]})`).join('\n')}`; else { m.cols = [...ACTION_COLS]; m.rows = [...m.rows, ...add]; } syncEvent(m);
    DB.agenda.forEach(a => { if (pool.includes(a.id)) Object.assign(a, { pAch: a.ach ? { ...a.ach } : null, pStep: a.step, pOn: today() }); });
  });
  if (S.page !== 'dept' || S.arg !== id) location.hash = 'dept-' + id;
}
const pbLines = l => l.map((a, i) => `${i + 1}. ${a.title}: ${a.dir} (${[a.dirTo, `${dm(D(a.dirDue))}`].filter(Boolean).join(', ')})`).join('\n');
const GROUPSAY = { mix: (d, l) => `${d} review, ${dm(TODAY)}. Ye kaam tay kiye gaye hain:\n\n${l}`, hi: (d, l) => `${d} की समीक्षा, ${dayFor(TODAY, 'hi')}। ये निर्देश दिए गए हैं:\n\n${l}`, en: (d, l) => `${d} review, ${dm(TODAY)}. These directions have been given:\n\n${l}` };
const PDO = {
  go() { PB.q = pbQueue(); PB.i = 0; PB.stage = 'run'; pbDraw(); }, end() { pbTake(); PB.stage = 'end'; pbDraw(); }, back1() { if (!PB.q.length) PB.q = pbQueue(); PB.i = Math.min(PB.i, PB.q.length - 1); PB.stage = 'run'; pbDraw(); }, at(i) { pbTake(); PB.fix = false; PB.i = +i; pbDraw(); }, prev() { pbMove(-1); }, save: pbSave,
  fix() { pbTake(); PB.fix = true; pbDraw(); $('#pbp .pfix input, #pbp .pfix select')?.focus(); },
  quick(i) { const [, text, due] = QUICK[+i]; $('#pDir').value = text(pbNow()); $('#pDue').value = due(); if (matchMedia('(hover:hover)').matches) $('#pDir').focus(); },
  undo() { const a = pbNow(), t = byId(a.dirTask); S.tasks = S.tasks.filter(k => k !== t); Object.assign(a, PB.old[a.id]); PB.given = PB.given.filter(k => k !== a.id); keepSafe(); pbDraw(); },
  copy() { const g = pref.get('lang', 'mix'); copy((GROUPSAY[g] || GROUPSAY.mix)(dept(PB.dept).name, pbLines(PB.given.map(id => by('agenda', id)).filter(a => a && a.dir))), 'Message copied'); },
  say(id) { const o = staff(id), l = PB.given.map(k => by('agenda', k)).filter(a => a && byId(a.dirTask)?.who.some(w => w.id === id)); talk({ title: `Message ${o.first || firstName(o.name)}`, sub: o.des, to: [o] }, (p, g, seen) => sayTo(p, g, 'decided', { list: l.map((a, i) => `${i + 1}. ${a.title}: ${a.dir} (${dm(D(a.dirDue))})`).join('\n') }, seen)); }
};
$('#pbp').addEventListener('click', e => { const b = e.target.closest('[data-p]'); if (b && !b.disabled) PDO[b.dataset.p](b.dataset.id); });
$('#pbp').addEventListener('submit', e => { if (e.target.id === 'pForm') { e.preventDefault(); pbMove(1); } });
$('#pbp').addEventListener('change', e => { if (e.target.name === 'pscope') { PB.scope = e.target.value; pbDraw(); } if (e.target.id === 'pPart') { PB.part = e.target.value; if (!pbQueue().length) PB.scope = 'all'; pbDraw(); } });
$('#pbp').addEventListener('cancel', e => { e.preventDefault(); if (PB.stage === 'run') PDO.end(); else { shut($('#pbp')); refresh(); } });
$('#pbp').addEventListener('close', () => S.page === 'dept' && repaint());
document.addEventListener('keydown', e => { if (!$('#pbp').open || PB.stage !== 'run' || $('#msg').open || e.metaKey || e.ctrlKey || e.altKey) return; const typing = e.target.matches('input,textarea,select'); if (typing && e.target.dataset.fg && e.key === 'Enter') { e.preventDefault(); e.target.blur(); DO.pbFix(); return; } if (typing && !(e.target.id === 'pDir' && !e.target.value)) return; if (e.key === 'ArrowRight') { e.preventDefault(); pbMove(1); } if (e.key === 'ArrowLeft' && PB.i) { e.preventDefault(); pbMove(-1); } });
