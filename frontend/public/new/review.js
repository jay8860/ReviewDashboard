'use strict';
/* Review meeting: choose officers, decide task by task with the keyboard, get the minutes. */
const R = { on: false, stage: 'set', who: new Set(), scope: 'late', q: [], i: 0, log: new Map(), said: new Map(), why: false };
const inScope = t => isOpen(t) && (R.scope === 'all' || left(t) < 0 || t.state === 'check' || (R.scope === 'week' && left(t) <= 7));
function startReview(ids) {
  const O = officers(); R.stage = 'set'; R.log.clear(); R.said.clear(); R.i = 0; R.scope = 'late'; R.why = false;
  R.who = new Set(ids || O.filter(o => o.late).slice(0, 8).map(o => o.id)); drawReview(); show($('#review'));
}
function queue() {
  const seen = new Set(), q = [];
  for (const o of officers()) if (R.who.has(o.id)) for (const t of o.open.filter(inScope).sort((a, b) => a.due - b.due)) if (!seen.has(t.id)) { seen.add(t.id); q.push({ o, id: t.id }); }
  return q;
}
const VERB = { told: 'Update noted', done: 'Completed', check: 'Provisionally complete, to be verified', keep: 'No change', drop: 'Closed without doing' };
const said = d => d.k === 'move' ? `New deadline ${dmy(d.to)}` : d.k === 'drop' ? `Closed without doing: ${d.why.toLowerCase()}` : VERB[d.k];
/* What the officer says is written on the task at once, under today's date. */
const typedUpdate = () => $('#rNote')?.value.trim() || '', saidOn = id => R.said.get(id) || [];
function saveUpdate() {
  const c = R.q[R.i], v = typedUpdate(); if (!c || !v) return false; const t = byId(c.id), n = { d: TODAY, t: v }; t.notes = [...t.notes, n]; t.heard = TODAY; t.mine = true; R.said.set(c.id, [...saidOn(c.id), n]); $('#rNote').value = ''; keepSafe(); return true;
}
function dropUpdate(i) { const c = R.q[R.i], n = saidOn(c.id)[i], t = byId(c.id); t.notes = t.notes.filter(k => k !== n); R.said.set(c.id, saidOn(c.id).filter(k => k !== n)); keepSafe(); drawReview(); }
/* Deciding again takes back the earlier decision and its line, never the updates. */
const takeBack = (t, d) => { Object.assign(t, d.was); t.notes = t.notes.filter(k => k !== d.line); };
function decide(k, x) {
  const c = R.q[R.i]; if (!c || R.stage !== 'run') return; saveUpdate(); const t = byId(c.id), old = R.log.get(c.id); if (old) takeBack(t, old);
  const d = { k, was: { state: t.state, end: t.end, due: t.due, noDue: t.noDue, reason: t.reason, ongoing: t.ongoing }, o: c.o, line: null }; let line = 'Review taken. ';
  if (k === 'done') { t.state = 'done'; t.end = TODAY; t.ongoing = false; line += 'Marked complete.'; }
  if (k === 'check') { t.state = 'check'; line += 'Provisionally complete, to be verified.'; }
  if (k === 'move') { d.to = later(t, x); t.due = d.to; t.noDue = false; line += `Deadline moved by ${x} days to ${dmy(d.to)}.`; }
  if (k === 'drop') { t.state = 'dropped'; t.end = TODAY; t.reason = x; t.ongoing = false; d.why = x; line += `Closed without doing. ${x}.`; }
  if (k !== 'keep') { d.line = { d: TODAY, t: line }; t.notes = [...t.notes, d.line]; t.heard = TODAY; } t.mine = true;
  R.log.set(c.id, d); R.why = false; R.i++; if (R.i >= R.q.length) R.stage = 'end'; keepSafe(); drawReview();
}
const saidWords = id => saidOn(id).map(n => n.t).join(' ');
function minutes() {
  const g = new Map(); R.q.forEach(c => { const d = R.log.get(c.id); if (d || saidOn(c.id).length) (g.get(c.o.id) || g.set(c.o.id, { o: c.o, a: [] }).get(c.o.id)).a.push({ t: byId(c.id), d: { ...(d || { k: 'told' }), note: saidWords(c.id) } }); }); return [...g.values()];
}
const minutesText = () => `Review meeting, ${dmy(TODAY)}\n\n` + minutes().map(m => `${m.o.name}, ${m.o.des}\n` + m.a.map((x, i) => `${i + 1}. ${x.t.no} ${about(x.t.text)}\n   ${said(x.d)}${x.d.note ? `\n   Update: ${x.d.note}` : ''}`).join('\n')).join('\n\n');
function drawReview() {
  queueMicrotask(() => { if ($('#review').open && !$('#msg').open && !$('#review').contains(document.activeElement)) $('#review').focus({ preventScroll: true }); });
  const el = $('#review'), O = officers().filter(o => o.open.length);
  if (R.stage === 'set') {
    const n = queue().length;
    el.className = 'review set'; el.innerHTML = `<div class="rtop"><b>Review meeting</b><span class="grow"></span><button class="line" data-rshut>Close</button></div>
    <div class="pickers"><section><h1>Who is in the room?</h1><div class="quick"><button data-rwho="late">Officers with late tasks</button><button data-rwho="jp">Janpad CEOs</button><button data-rwho="all">Everyone</button><button data-rwho="none">No one</button></div>
    <div class="room">${O.map(o => `<label class="${R.who.has(o.id) ? 'on' : ''}"><input type="checkbox" data-ro="${esc(o.id)}" ${R.who.has(o.id) ? 'checked' : ''}><span><b>${esc(o.name)}</b><small>${esc(o.des)}</small></span><span class="n"><b>${o.late}</b> late, ${o.ahead} ahead</span></label>`).join('')}</div></section>
    <section class="side"><h2>Which tasks?</h2>${[['late', 'Late, and waiting for sign-off'], ['week', 'Also due in the next 7 days'], ['all', 'Every open task']].map(([k, l]) => `<label class="opt"><input type="radio" name="sc" value="${k}" ${R.scope === k ? 'checked' : ''}>${l}</label>`).join('')}
    <p class="count"><b>${n}</b>${n === 1 ? 'task' : 'tasks'} to go through</p><button class="solid huge" id="rGo" ${n ? '' : 'disabled'}>Begin with ${n ? esc(queue()[0].o.first) : '…'}</button><p class="foot">Type what each officer says and it is saved on the task. Decide with one key. The minutes write themselves.</p></section></div>`;
    return;
  }
  if (R.stage === 'end') {
    const g = minutes(), all = g.flatMap(m => m.a.map(x => x.d)), c = k => k === 'said' ? all.filter(d => d.note).length : all.filter(d => d.k === k).length;
    el.className = 'review end'; el.innerHTML = `<div class="rtop"><b>Review meeting</b><span class="grow"></span>${R.i ? '<button class="line" data-rback>Back to tasks</button>' : ''}<button class="line" data-rshut>Close</button></div>
    <div class="mins"><section class="sum"><h1>${many(all.length, 'task')} reviewed</h1><ul>${[['done', 'completed'], ['check', 'provisionally complete'], ['move', 'given a new deadline'], ['drop', 'closed without doing'], ['keep', 'left as they were'], ['said', 'with an update written']].filter(x => c(x[0])).map(x => `<li><b>${c(x[0])}</b>${x[1]}</li>`).join('')}</ul><div class="go"><button class="solid" id="rCopy">Copy the minutes</button><button class="line" id="rUndo">Undo every decision</button></div></section>
    <section class="paper"><h2>Minutes, ${dmy(TODAY)}</h2>${g.map(m => `<div class="who"><h3>${esc(m.o.name)}<small>${esc(m.o.des)}</small><button class="mini" data-rmsg="${esc(m.o.id)}">${icon('chat')}Send ${esc(m.o.first)} this part</button></h3><ol>${m.a.map(x => `<li><p>${esc(brief(gist(x.t.text), 170))}</p><b class="k-${x.d.k}">${esc(said(x.d))}</b>${x.d.note ? `<span>${esc(x.d.note)}</span>` : ''}</li>`).join('')}</ol></div>`).join('') || '<p>Nothing was decided or written.</p>'}</section></div>`;
    return;
  }
  const cur = R.q[R.i], t = byId(cur.id), n = left(t), mine = R.q.filter(q => q.o.id === cur.o.id), k = mine.findIndex(q => q.id === cur.id), d = R.log.get(cur.id);
  const crew = []; R.q.forEach(q => { let c = crew.find(z => z.o.id === q.o.id); if (!c) crew.push(c = { o: q.o, n: 0, done: 0, at: R.q.indexOf(q) }); c.n++; if (R.log.has(q.id)) c.done++; });
  el.className = `review run ${t.state === 'check' ? 'check' : n < 0 ? 'late' : 'ahead'}`;
  el.innerHTML = `<div class="rtop"><b>${esc(cur.o.name)}</b><span>${esc(cur.o.des)}</span><span class="grow"></span><span>${R.i + 1} of ${R.q.length}</span><button class="line" data-rend>Finish</button></div>
  <div class="track">${crew.map(c => `<button data-rat="${c.at}" class="${c.o.id === cur.o.id ? 'on' : ''}" style="flex-grow:${c.n}" aria-label="${esc(c.o.name)}, ${c.done} of ${c.n} decided"><i style="width:${c.done / c.n * 100}%"></i><span>${esc(c.o.first)}</span></button>`).join('')}</div>
  <div class="stage"><p class="num"><b>${Math.abs(n)}</b>${t.state === 'check' ? `${n < 0 ? 'days late' : 'days left'}, provisionally complete` : n === 0 ? 'days left, due today' : n < 0 ? (n === -1 ? 'day late' : 'days late') : n === 1 ? 'day left' : 'days left'}</p>
  <div class="talk"><p class="q${t.text.length > 170 ? ' long' : ''}">${esc(brief(t.text, 420))}</p><p class="m">${esc(t.no)}, task ${k + 1} of ${mine.length} for ${esc(cur.o.first)}. Given ${dm(t.given)}, due ${dm(t.due)}.${t.who.length > 1 ? ` Shared with ${esc(t.who.filter(w => w.id !== cur.o.id).map(w => w.name).join(', '))}.` : ''}${t.high ? ' High priority.' : ''}</p>
  <div class="heard">${t.notes.filter(x => x !== d?.line).slice(-3).reverse().map(x => { const u = saidOn(t.id).indexOf(x); return `<div class="${u < 0 ? '' : 'new'}"><time>${x.d ? (between(TODAY, x.d) ? dm(x.d) : 'Today') : 'No date'}</time><p>${esc(brief(x.t, 260))}${u < 0 ? '' : ` <button data-rcut="${u}">Remove</button>`}</p></div>`; }).join('') || '<div><time>Updates</time><p>Nothing has been written on this task yet.</p></div>'}</div></div></div>
  <div class="deck">${R.why ? `<p>Why is it being closed?</p><div class="keys">${REASONS.map((r, i) => `<button data-rwhy="${r}"><kbd>${i + 1}</kbd>${r}</button>`).join('')}<button data-rwhy=""><kbd>Esc</kbd>Go back</button></div>` : `<div class="tellU"><textarea id="rNote" rows="1" placeholder="What does ${esc(cur.o.first)} say? It is saved on this task under today’s date" aria-label="Update from ${esc(cur.o.first)}"></textarea><button data-rsave>Save update<kbd>Enter</kbd></button></div><div class="keys"><button class="${d?.k === 'done' ? 'was' : ''}" data-rd="done"><kbd>1</kbd>Complete</button><button class="${d?.k === 'check' ? 'was' : ''}" data-rd="check"><kbd>2</kbd>Provisional</button><button data-rd="7"><kbd>3</kbd>+7 days</button><button data-rd="15"><kbd>4</kbd>+15 days</button><button class="${d?.k === 'drop' ? 'was' : ''}" data-rd="drop"><kbd>5</kbd>Close, not done</button><button class="${d?.k === 'keep' ? 'was' : ''}" data-rd="keep"><kbd>Space</kbd>No change</button><span class="nav"><button data-rgo="-1" aria-label="Previous task" ${R.i ? '' : 'disabled'}>${icon('left')}</button><button data-rgo="1" aria-label="Next task" ${R.i < R.q.length - 1 ? '' : 'disabled'}>${icon('right')}</button></span></div>`}</div>`;
}
const press = v => { if (v === 'drop') { R.why = true; drawReview(); } else if (+v) decide('move', +v); else decide(v); };
$('#review').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return; const s = b.dataset;
  if (!('rcut' in s) && !('rwhy' in s) && !s.rd) saveUpdate();
  if ('rshut' in s) { shut($('#review')); refresh(); }
  else if ('rsave' in s) { drawReview(); $('#rNote').focus(); }
  else if ('rcut' in s) dropUpdate(+s.rcut);
  else if (s.rwho) { const O = officers().filter(o => o.open.length); R.who = new Set((s.rwho === 'late' ? O.filter(o => o.late) : s.rwho === 'jp' ? O.filter(o => /CEO JP/i.test(o.des)) : s.rwho === 'all' ? O : []).map(o => o.id)); drawReview(); }
  else if (b.id === 'rGo') { R.q = queue(); R.i = 0; R.stage = 'run'; drawReview(); }
  else if (s.rd) press(s.rd);
  else if ('rwhy' in s) s.rwhy ? decide('drop', s.rwhy) : (R.why = false, drawReview());
  else if (s.rgo) { R.i += +s.rgo; drawReview(); }
  else if (s.rat) { R.i = +s.rat; R.why = false; drawReview(); }
  else if ('rend' in s) { R.stage = 'end'; drawReview(); }
  else if ('rback' in s) { R.stage = 'run'; R.i = Math.min(R.i, R.q.length - 1); drawReview(); }
  else if (b.id === 'rCopy') copy(minutesText(), 'Minutes copied');
  else if (b.id === 'rUndo') { R.log.forEach((d, id) => takeBack(byId(id), d)); R.log.clear(); keepSafe(); R.i = 0; R.stage = 'run'; drawReview(); }
  else if (s.rmsg) { const m = minutes().find(x => x.o.id === s.rmsg); talk({ title: `Message ${m.o.first}`, sub: m.o.des, to: [m.o] }, (p, g, seen) => sayTo(p, g, 'decided', { list: m.a.map((x, i) => `${i + 1}. ${aboutShort(x.t.text, 90)}\n   ${said(x.d)}${x.d.note ? `\n   Update: ${x.d.note}` : ''}`).join('\n') }, seen)); }
});
$('#review').addEventListener('change', e => { const s = e.target.dataset; if (s.ro) { e.target.checked ? R.who.add(s.ro) : R.who.delete(s.ro); const y = $('#review').scrollTop; drawReview(); $('#review').scrollTop = y; $(`[data-ro="${CSS.escape(s.ro)}"]`)?.focus(); } if (e.target.name === 'sc') { R.scope = e.target.value; drawReview(); } });
document.addEventListener('keydown', e => {
  if (!$('#review').open || R.stage !== 'run' || $('#msg').open) return; const typing = e.target.id === 'rNote';
  if (e.key === 'Escape') { e.preventDefault(); if (typing) e.target.blur(); else if (R.why) { R.why = false; drawReview(); } else { R.stage = 'end'; drawReview(); } return; }
  if (typing) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (saveUpdate()) drawReview(); else e.target.blur(); } return; }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (R.why) { if (REASONS[+e.key - 1]) { e.preventDefault(); decide('drop', REASONS[+e.key - 1]); } return; }
  const k = { 1: 'done', 2: 'check', 3: '7', 4: '15', 5: 'drop', ' ': 'keep' }[e.key];
  if (k) { e.preventDefault(); press(k); }
  else if (e.key === 'ArrowRight' && R.i < R.q.length - 1) { saveUpdate(); R.i++; drawReview(); }
  else if (e.key === 'ArrowLeft' && R.i) { saveUpdate(); R.i--; drawReview(); }
  else if (/^[a-zA-Z]$/.test(e.key) && 'nu'.includes(e.key.toLowerCase())) { e.preventDefault(); $('#rNote').focus(); }
});
$('#review').addEventListener('cancel', e => { if (R.stage === 'run') e.preventDefault(); else refresh(); });
