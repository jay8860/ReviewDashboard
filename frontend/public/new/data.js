'use strict';
/* The same files run as the demo and, with HOST set to 'dashboard', inside the real dashboard (net.js). */
const DASH = window.HOST === 'dashboard';
/* Dates, task model, sample data, and the read-only link to the live dashboard. */
const DAY = 864e5;
const now0 = () => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); };
const TODAY = now0();
const plus = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const parseDay = s => { const m = /^(\d{4})-(\d\d)-(\d\d)/.exec(s || ''); return m ? new Date(+m[1], m[2] - 1, +m[3]) : null; };
const isoDay = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const between = (a, b) => Math.round((a - b) / DAY);
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEK = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const dm = d => `${d.getDate()} ${MON[d.getMonth()]}`;
const dmy = d => `${dm(d)} ${d.getFullYear()}`;
const wdm = d => `${WEEK[d.getDay()]} ${dm(d)}`;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const many = (n, one, more) => `${n} ${n === 1 ? one : more || one + 's'}`;

/* ---- questions we ask of a task ---- */
const isOpen = t => t.state === 'open' || t.state === 'check';
const left = t => between(t.due, TODAY);
const isLate = t => isOpen(t) && !t.noDue && left(t) < 0;
const lastNote = t => t.notes[t.notes.length - 1] || null;
const quietFor = t => between(TODAY, t.heard || t.given);
const has = (t, id) => t.who.some(w => w.id === id);
const dueWords = t => { if (t.noDue) return 'No deadline'; const n = left(t); return n < 0 ? many(-n, 'day') + ' late' : n === 0 ? 'Due today' : n === 1 ? 'Due tomorrow' : `${n} days left`; };
const brief = (s, n) => { s = s.replace(/\s+/g, ' ').trim(); if (s.length <= n) return s; const c = s.slice(0, n); return c.slice(0, Math.max(c.lastIndexOf(' '), n * .6)).replace(/[,;:.\-–]+$/, '') + '…'; };

/* The ask itself, without "On 27.11.2026, during the visit to …, instructions were issued to". The full text stays in the task. */
const gist = s => {
  s = s.replace(/\s+/g, ' ').trim(); const m = /^(.{0,240}?)\binstructions? (?:were|was|have been|has been) (?:issued|given) (?:to ensure that |to ensure |to the |to |for the |for |that )?/i.exec(s);
  if (!m || s.length - m[0].length < 25 || !/^(on \d|during |instructions? )/i.test(s)) return s; const g = /(?:Gram Panchayats?|GP|Janpad Panchayat)\s+([A-Z][\w]+(?: and [A-Z]\w+)?)/.exec(m[1]), at = g ? g[1] : /District Hospital/i.test(m[1]) ? 'District Hospital' : '', r = s.slice(m[0].length);
  return (at && !r.includes(at) ? at + ': ' : '') + r[0].toUpperCase() + r.slice(1);
};

/* What a task is about, in a few words. A long ask keeps its action, purpose and place, and drops the rest. */
const about = (text, max = 118) => {
  let s = gist(text).replace(/^(?:during|on)\b.{0,120}?\ba (?:demand|request) was made for (?:the )?/i, '').replace(/^[A-Z][\w.,() ]{2,60}? (?:is|was|has been|have been) (?:instructed|directed|asked) to /, '').replace(/^(?:[A-Z][\w.]+ ){1,4}will (?=[a-z])/, '').replace(/^((?:[A-Z][\w-]+: )?)(?:the )?(?:[A-Z]\w+ (?:and |& )?){1,4}(?:Department|Industries|Officer|Engineer) to /, '$1')
    .replace(/\s*\b(?:[A-Z][a-z]+ ){1,5}\(([A-Z]{2,6})\)/g, (m, a) => m.trim().split(/\s+/).slice(0, -1).map(w => w[0]).join('').endsWith(a) ? ' ' + a : m).replace(/\bfor (?:the )?(?:establishment|setting up|provision) of /gi, 'for ').replace(/^request for (?:providing |provision of )?/i, 'Request for ').replace(/administrative and financial approval/i, 'approval').replace(/([A-Z][a-z]{2,8} \d{1,2}), (?=20\d\d)/g, '$1 ').trim().replace(/[.।\s]+$/, '');
  s = s[0].toUpperCase() + s.slice(1); if (s.length <= max) return s;
  s = s.replace(/\s*\((?=[^)]{13,})[^)]*\)/g, ''); const one = /^(.{60,}?[a-z)])(?<!\b(?:Govt|Rs|No|Dr|St|Smt|Shri))\. (?=[A-Z])/.exec(s); if (one) s = one[1]; if (s.length <= max) return s; if (/^In\b/.test(s)) { const k = s.split(/, (?:due to which|because|as a result)\b/)[0]; return k.length <= max + 50 ? k : brief(s, max); }
  const W = [[/^(for|regarding)\b/i, 6], [/^(at|in|from|on) (the )?(Gram|GP|Govt|[A-Z][a-z]{3,})/, 4], [/^to\b/, 3], [/^(in (coordination|collaboration|accordance)|as per|as part|across|by|within|because|due|which|that|so that|including|utilizing|focusing|with|along)\b/i, 1], [/^,/, .5]];
  const parts = s.split(/\s+(?=(?:for|regarding|across|in|at|from|on|under|through|via|by|as per|as part of|along with|with|to|because|due to|into|which|that|so that|including|utilizing|focusing|within)\s)|(?=,\s)/i); let far = 1, side = false, n = parts[0].length; if (n > max) return brief(s, max);
  const P = parts.map((p, i) => { if (p[0] === ',') far *= .5; if (/^(including|which|because|due to)\b/i.test(p)) side = true; const b = i ? side ? 1 : (W.find(x => x[0].test(p)) || [0, 2])[1] : 99; return { p, i, b, w: b * far }; }), keep = new Set([0]), order = [...P].slice(1).sort((a, b) => b.w - a.w || a.i - b.i);
  for (let more = true; more;) { more = false; for (const x of order) if (!keep.has(x.i) && n + x.p.length + 1 <= max + (x.b === 6 ? 16 : 0) && (x.b === 4 || (x.b === 6 && (keep.has(x.i - 1) || !P.some(k => k.b === 6 && keep.has(k.i)))) || (x.w >= 1 ? keep.has(x.i - 1) : P.slice(1, x.i).every(k => keep.has(k.i))))) { keep.add(x.i); n += x.p.length + 1; more = true; break; } }
  const r = P.filter(x => keep.has(x.i)).map(x => x.p).join(' ').replace(/ ,/g, ',').replace(/(?:\s(?:constructed|produced|specified|used|located|prepared|undertaken|deposited|coming|in collaboration|in coordination)|, and submit it)$/, '').replace(/[,\s]+(?:and)?$/, '').replace(/^(\w+: )([a-z])/, (m, a, b) => a + b.toUpperCase()); return r.length < 60 ? brief(s, max) : r;
};
/* A shorter form, but never one that loses what the task is for. */
const aboutShort = (text, max) => { const l = about(text), s = about(text, max); return s.length < l.length && !s.endsWith('…') && l.startsWith(s) && /^,? ?(?:under|via|through|in (?:collaboration|coordination)|within|by|including|focusing|outside)\b/.test(l.slice(s.length).trim()) ? s : l; };

/* ---- people ---- */
const nice = s => String(s || '').trim().split(/\s+/).filter(w => !/^(dpm|dhmt)$/i.test(w)).map(w => /^(dr\.?)$/i.test(w) ? 'Dr' : /^ceos$/i.test(w) ? 'CEOs' : /^(bpm|pr|sdm)$/i.test(w) ? w.toUpperCase() : w.length < 2 ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1).toLowerCase()).join(' ');
const firstName = n => { const w = n.split(' '); if (w[0] === 'All') return n; if (w[0] === 'Dr') return w.slice(0, 2).join(' '); return (w.find(x => x.length > 2) || w[0]); };
const initials = n => { const w = n.replace(/^Dr /, '').split(' '); return (w[0][0] + (w[1] ? w[1][0] : (w[0][1] || ''))).toUpperCase(); };
const person = (id, name, des, phone) => { const n = nice(name); return { id: String(id), name: n, first: firstName(n), ini: initials(n), des: String(des || '').replace(/\s+/g, ' ').trim().replace(/VB-?\s?GRAM\s?-?G/gi, 'VB-G RAM G').replace(/\b(DHAMTARI|KURUD|MAGARLOD|NAGRI|TOURISM|MISHRA)\b/g, k => k[0] + k.slice(1).toLowerCase()).replace(/\bCeos\b/g, 'CEOs').replace(/\bCeo\b/g, 'CEO'), phone: phone || '' }; };
const BLOCKS = ['Dhamtari', 'Kurud', 'Magarlod', 'Nagri'];
const blockOf = w => /\b(JP|JANPAD|PO VB|BPM|SDM|RES|NRLM|NLRM|CMO)/i.test(w.des) ? BLOCKS.find(b => new RegExp(b, 'i').test(w.des)) : undefined;

/* ---- live: the Review Dashboard connector. Only its read tool is used. ---- */
const fromLive = r => {
  const st = r.status === 'Completed' ? 'done' : r.status === 'Closed' ? 'dropped' : r.status === 'Provisional Complete' ? 'check' : 'open';
  const given = parseDay(r.allocated_date) || parseDay(r.created_at) || TODAY;
  return {
    id: String(r.id), no: r.task_number || '', text: String(r.description || '').trim() || 'No description',
    given, due: parseDay(r.deadline_date) || plus(TODAY, 30), noDue: !parseDay(r.deadline_date), state: st,
    prio: r.priority || 'Normal', high: r.priority === 'High' || r.priority === 'Critical', ongoing: !!r.ongoing, today: !!r.is_today,
    tg: r.time_given || '', agency: r.assigned_agency || '', remarks: r.remarks || '', source: r.source || '', dept: r.department_id ? String(r.department_id) : '', files: [],
    reason: r.closure_reason && r.closure_reason !== 'Task is ongoing' ? r.closure_reason : '',
    end: parseDay(r.completion_date), heard: parseDay(r.last_comment_date) || parseDay(r.comments_updated_at),
    who: (r.assignees || []).map(a => person(a.id, a.name, a.designation, a.whatsapp_number)),
    notes: (r.comments || []).filter(c => c.text).map(c => ({ d: parseDay(c.date), t: String(c.text).trim() }))
  };
};
const Live = {
  mcp: null,
  async ready() { try { this.mcp = window.claude && window.claude.use ? await window.claude.use('mcp') : null; } catch { this.mcp = null; } return !!this.mcp; },
  read(r) {
    let p = r && r.payload;
    if (typeof p === 'string') { try { p = JSON.parse(p); } catch { p = null; } }
    if (p && p.tasks) return p;
    const c = (r && r.content) || (r && r.result && r.result.content) || [];
    for (const b of c) if (b.type === 'text') { try { const j = JSON.parse(b.text); if (j.tasks) return j; } catch { /* not this block */ } }
    throw Object.assign(new Error('The dashboard sent back something that is not a task list.'), { code: 'bad_reply' });
  },
  async pull(status, fresh) {
    let limit = 50, off = 0; const out = [];
    for (; ;) {
      let page;
      try { page = this.read(await this.mcp.callTool('Review Dashboard', 'list_tasks', { status, limit, offset: off }, fresh ? { cache: false } : undefined)); }
      catch (e) {
        if (limit > 10 && e && (e.code === 'response_too_large' || (e.code === 'tool_error' && /too large/i.test(e.message)))) { limit = limit > 20 ? 20 : 10; continue; }
        throw e;
      }
      out.push(...page.tasks); off += page.tasks.length;
      if (!page.tasks.length || off >= page.total) return out.map(fromLive);
    }
  }
};

/* ---- sample: invented officers, villages and tasks, always placed around today ---- */
const SAMPLE_STAFF = [['Meera Kanwar', 'CEO JP Dhamtari'], ['Arvind Netam', 'CEO JP Kurud'], ['Sunita Dhruw', 'CEO JP Magarlod'], ['Rakesh Thakur', 'CEO JP Nagri'],
  ['Prakash Sonwani', 'APO VB-G RAM G'], ['Kavita Deshmukh', 'DDP'], ['Nitin Baghel', 'DPM Livelihood'], ['Shalini Pandey', 'DEO Education'],
  ['Dr Vivek Rao', 'CMHO'], ['Harish Yadu', 'DC SBM'], ['Anita Kosle', 'DD Horticulture'], ['Manoj Tamrakar', 'DPM Financial Inclusion'],
  ['Farah Khan', 'DPO WCD'], ['Devendra Patel', 'EE PHE'], ['Rohan Sahu', 'AD Skills'], ['Leela Markam', 'DD Veterinary']].map((p, i) => person('s' + i, p[0], p[1], ''));
function sampleTasks() {
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647, pick = a => a[Math.floor(rnd() * a.length)];
  const P = SAMPLE_STAFF;
  const GP = ['Amlipara', 'Sonpairi', 'Keshla', 'Bhalukona', 'Tendubhatha', 'Mohrenga', 'Jamgaon', 'Kosamdih', 'Parsabod', 'Dumarpali', 'Semardih', 'Karhibhadar'];
  const Q = [
    ['Gram Panchayat {g}: level the ground and build a multi-sports court at the middle school.', [4, 0]],
    ['Prepare and send the estimate for the bus stand at {g}.', [4, 1]],
    ['ग्राम पंचायत {g} में स्व-सहायता समूह के लिए मशरूम उत्पादन केंद्र शुरू कराएं और साप्ताहिक प्रगति भेजें।', [6, 2]],
    ['Send the proposal for a CC road to the muktidham at {g}.', [2]],
    ['Repair the approach road to the district hospital before the monsoon plan is closed.', []],
    ['Complete door-to-door digital life certificates for all pensioners through the secretaries.', [5, 0]],
    ['Get the income and expenditure statement of every tourism samiti before the 5th of the month.', [4]],
    ['Raise Aadhaar e-KYC of SHG members from 53% to 100%, block by block.', [11, 6]],
    ['Start the Deedi ki Rasoi unit at the CHC and select the cluster federation that will run it.', [8, 6]],
    ['स्वच्छ भारत मिशन अंतर्गत अप्रारंभ व्यक्तिगत शौचालयों का कार्य शीघ्र प्रारंभ कराकर पूर्ण कराएं।', [9, 3]],
    ['Make the plastic waste management unit at {g} functional and share the weekly quantity processed.', [9]],
    ['Sanction drip irrigation under PMKSY for the identified farmers of {g}.', [10, 4]],
    ['Conduct the monthly review of class 10 and 12 board preparation.', [7]],
    ['Dilapidated higher secondary building at {g}: send the proposal for a new one.', [7, 1]],
    ['Install the solar pump and restore water supply at the {g} anganwadi.', [13, 12]],
    ['Identify litigation-free vacant land for EV charging points in all four blocks.', [5]],
    ['Complete FDVRC planning, purchase and training on the handloom line.', [6, 1]],
    ['Vaccinate the goats distributed under the women goat-rearing project at {g}.', [15, 2]],
    ['List the block’s rice and handicraft products on the online marketplace.', [11]],
    ['Ensure every college and ITI student finishes one free online AI course.', [14]],
    ['Prepare the one-month cleanliness plan, one major tourism site each week.', [9]],
    ['Sanction 870 cattle sheds and report the block-wise count every Friday.', [4, 15]],
    ['Organise the exposure visit of newly elected panchayat members.', [5, 3]],
    ['Submit the utilisation certificate and papers for the third instalment.', [6]],
    ['Clear the online bank applications pending for more than 30 days.', [11, 0]],
    ['Fix the broken roof sheets of the multi-utility centre at {g} and start the second line.', [0]],
    ['Take haemoglobin camps to all residential schools and share the list of girls below 8 g.', [8, 12]],
    ['Prepare the aloe vera farm estimate for the forest produce centre.', [4, 10]]
  ];
  const N = ['Estimate received from the engineer. File put up for approval.', 'Review taken today. Officer has asked for one more week.', 'Letter issued to all four Janpad Panchayats. Two replies received.', 'Work order issued. Material has reached the site.', 'जनपद से जानकारी मांगी गई है। दो दिवस में प्रस्तुत होगी।', 'Bank branch visited. 14 of 31 cases cleared.', 'Site visit done with the sub engineer. Layout will be given on Monday.', 'Proposal returned with a query. Reply is being prepared.'];
  const pre = { 0: 'CEO', 1: 'CEO', 2: 'CEO', 3: 'CEO', 4: 'APO', 5: 'DDP', 6: 'DPM', 7: 'DEO', 8: 'CMH', 9: 'DCS', 10: 'DDH', 11: 'DPM', 12: 'WCD', 13: 'EEP', 14: 'ADS', 15: 'DDV' };
  const WHERE = [8, 8, 8, 8, 0, 8, 1, 4, 5, 2, 9, 1, 6, 3, 7, 10];
  const serial = {}, T = []; let id = 1, qi = 0;
  const make = (due, over = {}) => {
    const [q, w] = Q[qi++ % Q.length], who = [...w]; if (rnd() < .18 && who.length < 2) who.push(4);
    const p = who.length ? pre[who[0]] : 'TSK'; serial[p] = (serial[p] || 0) + 1;
    const given = plus(TODAY, Math.min(due - 7, -Math.floor(4 + rnd() * 80)));
    const k = Math.floor(rnd() * 4), notes = [], age = between(TODAY, given);
    for (let i = k; i > 0; i--) notes.push({ d: plus(TODAY, -Math.max(1, Math.floor(age * i / (k + 1) * (.6 + rnd() * .5)))), t: pick(N) });
    notes.sort((a, b) => a.d - b.d);
    T.push({ id: 'x' + id++, no: `${p}-${String(serial[p]).padStart(3, '0')}`, text: q.replace('{g}', pick(GP)), given, due: plus(TODAY, due), state: 'open', prio: 'Normal', high: false, ongoing: rnd() < .08, today: false, tg: '', agency: '', remarks: '', source: 'manual', dept: String(1 + (who.length ? WHERE[who[0]] : 0)), files: [], reason: '', end: null, heard: notes.length ? notes[notes.length - 1].d : null, who: who.map(i => P[i]), notes, ...over });
    const t = T[T.length - 1]; if (over.high === undefined && rnd() < .15) t.high = true; if (t.high) t.prio = rnd() < .2 ? 'Critical' : 'High'; t.tg = many(Math.max(1, between(t.due, t.given)), 'day'); t.agency = t.who[0] ? t.who[0].des : '';
  };
  [-47, -44, -21, -21, -21, -19, ...Array(14).fill(-16), -12, -9, -6, -4, -4].forEach(d => make(d));
  make(0); make(0, { high: true }); make(0); make(2, { state: 'check' }); make(5, { state: 'check' });
  [...Array(12).fill(3), 4, 7, 7, 8, 9, 9, 11, 13, 15, 16, ...Array(12).fill(18), 20, 20, 30, 30, 32, 32, 32, 32, 70, 93].forEach(d => make(d));
  for (let i = 0; i < 196; i++) {
    const g = -Math.floor(12 + Math.pow(rnd(), .8) * 150), took = Math.floor(Math.min(-g * (.35 + rnd() * .65), 3 + Math.pow(rnd(), 1.4) * 110)), dropped = rnd() < .08;
    make(g + 7 + Math.floor(rnd() * 25), { given: plus(TODAY, g), state: dropped ? 'dropped' : 'done', end: plus(TODAY, g + took), high: false, ongoing: false, reason: dropped ? pick(['Not feasible as per rules', 'Already resolved', 'Dropped, not relevant', 'Policy constraint']) : '' });
  }
  open6(T); return T;
}
const open6 = T => T.filter(t => isOpen(t)).filter((t, i) => i % 13 === 4 || (t.high && left(t) === 0)).forEach(t => { t.today = true; });
