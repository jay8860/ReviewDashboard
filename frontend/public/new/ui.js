'use strict';
/* Shared pieces for every page: fields, dialogs, messages, documents, Claude, and file saving. */
const DO = {}, ON = {}, FORM = {}, UI = { dept: { view: 'time', edit: false }, visit: { tab: 'map', block: '', state: '', q: '', names: null, gp: '', view: null, many: false, picked: new Set(), last: null, sug: null, date: '', stops: 4 }, todo: { q: '', show: 'open', link: '', sort: 'manual', picked: new Set() }, plan: { monday: null, day: null }, people: { q: '', dept: '' }, as: '' };
const pref = { get(k, d) { try { return localStorage[k] ?? d; } catch { return d; } }, set(k, v) { try { localStorage[k] = v; } catch { /* fine */ } } };
const opt = (v, l, cur) => `<option value="${esc(v)}"${String(v) === String(cur ?? '') ? ' selected' : ''}>${esc(l)}</option>`;
const fld = (label, html, cls = '') => `<label class="f ${cls}"><span>${label}</span>${html}</label>`;
const inp = (name, val = '', x = '') => `<input name="${name}" value="${esc(val)}" autocomplete="off" ${x}>`;
const area = (name, val = '', rows = 3, x = '') => `<textarea name="${name}" rows="${rows}" ${x}>${esc(val)}</textarea>`;
const sel = (name, html, x = '') => `<select name="${name}" ${x}>${html}</select>`;
const deptOpts = (cur, none = 'No department') => opt('', none, cur) + depts().sort((a, b) => a.name.localeCompare(b.name)).map(d => opt(d.id, d.name, cur)).join('');
const staffOpts = (cur, none = 'No officer') => opt('', none, cur) + people().map(p => opt(p.id, `${p.name}, ${p.des}`, cur)).join('');
const lenOpts = (cur, l = [30, 60, 90, 120, 150, 180, 240]) => (l.includes(+cur) ? l : [...l, +cur].sort((a, b) => a - b)).map(n => opt(n, n < 60 ? `${n} min` : n % 60 ? `${Math.floor(n / 60)} h ${n % 60} min` : many(n / 60, 'hour'), cur)).join('');
const swatches = (name, cur) => `<span class="sw" role="radiogroup" aria-label="Colour">${COLORS.map(c => `<label class="c-${c}"><input type="radio" name="${name}" value="${c}" ${c === cur ? 'checked' : ''} aria-label="${c}"><i></i></label>`).join('')}</span>`;
const btn = (label, todo, cls = 'mini', x = '') => `<button type="button" class="${cls}" data-do="${esc(todo)}" ${x}>${label}</button>`;
const ic = (name, label, todo, x = '') => `<button type="button" class="ic" data-do="${esc(todo)}" aria-label="${esc(label)}" data-tip="${esc(label)}" ${x}>${icon(name)}</button>`;
const mapLink = q => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
const link = (href, label, cls = 'mini') => `<a class="${cls}" href="${esc(href)}" target="_blank" rel="noopener">${label}</a>`;
const values = f => Object.fromEntries([...new FormData(f)].map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]));
const lines = s => String(s || '').split('\n').map(l => l.trim()).filter(Boolean);
const dragSort = {};

/* ---- dialogs ---- */
let BX = null;
function box(o) { BX = o; drawBox(); show($('#dlg')); const f = $('#dlg [autofocus]'); if (f && matchMedia('(hover:hover)').matches) f.focus(); $('#dlg').scrollTop = 0; }
function drawBox() { if (!BX) return; const el = $('#dlg'); el.className = 'box ' + (BX.cls || ''); el.setAttribute('aria-label', BX.title); el.innerHTML = `<div class="bar"><h1>${esc(BX.title)}</h1><button type="button" data-shut aria-label="Close">${icon('close')}</button></div>${BX.html()}`; BX.after?.(el); }
const form = (name, body, ok, more = '') => `<form data-form="${name}">${body}<div class="go"><button class="solid">${ok}</button>${more}</div></form>`;
let SURE = null;
function sure(title, text, yes, fn) { SURE = fn; $('#yes').innerHTML = `<h1>${esc(title)}</h1><p>${esc(text)}</p><div class="go"><button class="solid red" data-do="sure">${esc(yes)}</button><button class="line" data-shut>Keep it</button></div>`; show($('#yes')); }
DO.sure = () => { shut($('#yes')); const f = SURE; SURE = null; f && f(); };

/* In the dashboard this sends what changed to the server. In the demo nothing leaves the page. */
let keepSafe = () => {};
/* ---- find an officer by name or post: used wherever somebody is chosen ---- */
let pfQuiet = false;
const finder = (label, not = [], what = '', dept = '') => `<span class="pf" data-what="${esc(what)}" data-not="${esc(not.join(','))}"${dept ? ` data-dept="${esc(dept)}"` : ''}><input type="search" data-on="pf" autocomplete="off" role="combobox" aria-expanded="false" placeholder="${esc(label)}" aria-label="${esc(label)}"><ul role="listbox" hidden></ul></span>`;
const pfOff = keep => $$('.pf ul:not([hidden])').forEach(u => { if (u.parentNode === keep) return; u.hidden = true; $('input', u.parentNode).setAttribute('aria-expanded', 'false'); });
function pfDraw(p) {
  const w = $('input', p).value.toLowerCase().split(/\s+/).filter(Boolean), not = p.dataset.not.split(','), near = p.dataset.dept && typeof deptPeople === 'function' ? deptPeople(p.dataset.dept) : [], at = new Map(near.map((o, i) => [o.id, i])), u = $('ul', p); pfOff(p);
  const l = people().filter(o => !not.includes(o.id) && w.every(k => (o.name + ' ' + o.des).toLowerCase().includes(k))).sort((x, y) => (at.has(x.id) ? at.get(x.id) : 1e4) - (at.has(y.id) ? at.get(y.id) : 1e4)), n = l.filter(o => at.has(o.id)).length;
  u.innerHTML = l.map((o, i) => `${n && i === 0 ? '<li class="pfg">On this department’s agenda</li>' : ''}${n && i === n ? '<li class="pfg">Everyone else</li>' : ''}<li><button type="button" role="option" tabindex="-1" data-do="pfPick:${esc(o.id)}" aria-selected="${!i && !!w.length}"><b>${esc(o.name)}</b><small>${esc(o.des)}</small></button></li>`).join('') || '<li class="none">No officer matches.</li>'; u.hidden = false; u.scrollTop = 0; $('input', p).setAttribute('aria-expanded', 'true');
}
ON.pf = (_, el) => el.isConnected && pfDraw(el.closest('.pf'));
DO.pfPick = (id, el) => { const p = el.closest('.pf'), c = p.closest('.choose'); if (!c) return swapTo(p.dataset.what, id); const k = rechoose(c, [...chosen(c), id]); pfQuiet = true; $('.pf input', k)?.focus({ preventScroll: true }); pfQuiet = false; };
document.addEventListener('focusin', e => { const p = e.target.closest('.pf'); if (e.target.matches('.pf input') && !pfQuiet) pfDraw(p); else pfOff(p); });
document.addEventListener('pointerdown', e => { const p = e.target.closest('.pf'); pfOff(p); if (e.target.matches('.pf input') && $('ul', p).hidden) pfDraw(p); });
document.addEventListener('keydown', e => {
  if (!e.target.matches('.pf input')) return; const p = e.target.closest('.pf'), l = $$('[role=option]', p), at = l.findIndex(b => b.getAttribute('aria-selected') === 'true'), d = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  if (d) { e.preventDefault(); if ($('ul', p).hidden) return pfDraw(p); const n = (at + d + l.length) % l.length; l.forEach((b, i) => b.setAttribute('aria-selected', i === n)); l[n]?.scrollIntoView({ block: 'nearest' }); }
  if (e.key === 'Enter') { e.preventDefault(); if (!$('ul', p).hidden) l[at]?.click(); } if (e.key === 'Escape' && !$('ul', p).hidden) { e.preventDefault(); e.stopPropagation(); pfOff(); }
});
/* ---- a list of chosen officers kept in a hidden field ---- */
const chooser = (name, ids, max = 99, label = 'Add an officer: name or post', dept = '') => `<span class="tags choose" data-name="${name}" data-max="${max}" data-label="${label}" data-dept="${esc(dept)}"><input type="hidden" name="${name}" value="${esc(ids.join(','))}">${ids.map(id => { const p = staff(id); return p ? `<button type="button" data-do="unpick:${esc(id)}" aria-label="Remove ${esc(p.name)}">${esc(p.name)}${icon('close')}</button>` : ''; }).join('')}${ids.length < max ? finder(label, ids, '', dept) : ''}</span>`;
const chosen = el => $('input[type=hidden]', el).value.split(',').filter(Boolean);
const rechoose = (el, ids) => { const n = document.createElement('div'); n.innerHTML = chooser(el.dataset.name, ids, +el.dataset.max, el.dataset.label, el.dataset.dept || ''); const k = n.firstChild; el.replaceWith(k); k.dispatchEvent(new Event('change', { bubbles: true })); return k; };
DO.unpick = (id, el) => { const c = el.closest('.choose'); rechoose(c, chosen(c).filter(k => k !== id)); };

/* ---- WhatsApp: one link for each person, nothing is sent from here ---- */
const waNo = v => { let d = String(v || '').replace(/\D/g, ''); if (d.startsWith('00')) d = d.slice(2); if (d.startsWith('0') && d.length > 10) d = d.replace(/^0+/, ''); return d.length === 10 ? '91' + d : d; };
const waUrl = (phone, text) => `https://api.whatsapp.com/send/?${waNo(phone) ? 'phone=' + waNo(phone) + '&' : ''}text=${encodeURIComponent(String(text || '').trim())}&type=${waNo(phone) ? 'phone_number' : 'custom_url'}&app_absent=0`;
const isAll = w => /^all ceos?$/i.test((w.des || '').trim()) || /^all ceos?$/i.test((w.name || '').trim());
const reach = list => { const out = []; list.forEach(w => (isAll(w) ? people().filter(p => !isAll(p) && /\bCEO\b/i.test(p.des) && BLOCKS.some(b => p.des.includes(b))) : [w]).forEach(p => { if (p && !out.some(o => o.id === p.id)) out.push(p); })); return out; };
const matchPeople = text => String(text || '').split(/[,;\n]/).map(s => s.trim().toLowerCase()).filter(s => s.length > 2).map(s => people().find(p => p.name.toLowerCase() === s || p.des.toLowerCase() === s || s.includes(p.name.toLowerCase()))).filter(Boolean);
/* With several people in one message, each gets the text with only their own name. */
const NAME = '[Name]', FULL = '[Name and post]', forOne = (s, p) => p ? s.replaceAll(NAME, p.first || firstName(p.name)).replaceAll(FULL, `${p.name}${p.des ? ` (${p.des})` : ''}`) : s.replaceAll(FULL, 'the officers').replace(/\[Name\][,:]?\s*(\p{L}?)/gu, (m, a) => a.toUpperCase());
let SB = null;
const stenos = () => people().filter(p => /steno|secretary/i.test(`${p.name} ${p.des}`));
function sendBox(o) { SB = { sent: new Set(), extra: '', each: {}, seen: {}, text: '', ...o, to: reach([...(o.to || []), ...(o.steno ? stenos() : [])]) }; drawSend(); show($('#msg')); $$('#msg textarea').forEach(grow); }
/* A box with "own" writes a separate text for each person; the others send one text to all. */
const ownText = p => { const k = p ? p.id : 'any'; return SB.each[k] ??= SB.own(p, SB.seen[k] ||= []); }, lead1 = () => SB.to.length === 1 ? SB.to[0] : null, rowsFor = (s, w = 58) => Math.min(14, Math.max(4, 1 + s.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / w)), 0)));
DO.sayAgain = () => { SB.each = {}; drawSend(); };
DO.copyOne = id => copy(SB.each[id], 'Message copied');
document.addEventListener('input', e => { const k = e.target.dataset?.each; if (!k) return; SB.each[k] = e.target.value; const p = SB.to.find(o => o.id === k) || { phone: SB.extra }; $(`#sendTo [data-went="${CSS.escape(k)}"]`).href = waUrl(p.phone, e.target.value); });
ON.steno = (_, el) => { const ids = stenos().map(p => p.id); SB.to = el.checked ? reach([...SB.to, ...stenos()]) : SB.to.filter(p => !ids.includes(p.id)); drawSend(); };
function drawSend() {
  const b = SB, many1 = b.own && b.to.length > 1; if (b.own) b.text = many1 ? '' : ownText(lead1()); else if (b.to.length === 1 && !b.extra) b.text = forOne(b.text, b.to[0]);
  $('#msg').innerHTML = `<div class="bar"><h1>${esc(b.title)}</h1><button data-shut aria-label="Close">${icon('close')}</button></div>${b.sub ? `<p class="sub">${esc(b.sub)}</p>` : ''}${b.top || ''}
  ${b.seg ? `<div class="seg">${b.seg()}</div>` : ''}${many1 ? '' : `<textarea id="msgT" rows="${rowsFor(b.text)}" aria-label="Message">${esc(b.text)}</textarea>`}${b.own && !b.fixed?.() ? `<div class="again">${btn(many1 ? 'Say them another way' : 'Say it another way', 'sayAgain')}${many1 ? '<small>Everyone gets a different wording, with only their own name.</small>' : ''}</div>` : ''}<p class="foot each" ${!b.own && /\[Name/.test(b.text) ? '' : 'hidden'}>Each person gets it with only their own name in place of [Name].</p><ul class="to" id="sendTo"></ul>
  ${b.steno ? (l => `<label class="ck">${l.length ? `<input type="checkbox" data-on="steno" ${l.every(p => b.to.some(k => k.id === p.id)) ? 'checked' : ''}>Send a copy to the steno` : '<input type="checkbox" disabled>Send a copy to the steno (none in the officer list)'}</label>`)(stenos()) : ''}
  <div class="two add"><select data-on="sendAdd" aria-label="Add a person">${opt('', 'Add a person', '')}${people().filter(p => !b.to.some(k => k.id === p.id)).map(p => opt(p.id, `${p.name}, ${p.des}`, '')).join('')}</select><input id="sendNo" inputmode="tel" placeholder="Or type a number" value="${esc(b.extra)}" aria-label="Another WhatsApp number"></div>
  <div class="go">${b.ok ? `<button class="solid" data-do="sendOk">${esc(b.ok)}</button>` : ''}${many1 ? '' : '<button class="line" id="copyM">Copy message</button>'}</div><p class="foot">WhatsApp opens with the text ready. Nothing goes until you press send there.</p>`; sendLinks();
  grow($('#msgT')); if ($('#msgT')) $('#msgT').oninput = e => { b.text = e.target.value; if (b.own) b.each[lead1()?.id || 'any'] = b.text; $('#msg .each').hidden = b.own || !/\[Name/.test(b.text); sendLinks(); }; $('#sendNo').oninput = e => { b.extra = e.target.value; sendLinks(); };
}
/* as tall as its text, within reason */
const grow = t => { if (!t || !t.scrollHeight) return; t.style.height = 'auto'; t.style.height = Math.min(380, Math.max(96, t.scrollHeight + 4)) + 'px'; };
function sendLinks() {
  const b = SB, main = b.to.length > 1 ? null : lead1()?.id || 'any', key = p => p.id === 'extra' && !b.to.length ? 'any' : p.id, textOf = p => { if (!b.own) return forOne(b.text, /^(extra|any)$/.test(p.id) ? null : p); const k = key(p); return b.each[k] ??= b.own(/^(extra|any)$/.test(k) ? null : p, b.seen[k] ||= []); };
  const row = (p, k) => { const t = textOf(p), own = b.own && key(p) !== main; return `<li class="${own ? 'own' : ''}"><span><b>${esc(p.name)}</b><small>${esc(p.des || '')}${p.des && !p.phone ? ', ' : ''}${p.phone ? '' : 'no number saved'}</small></span>${k ? `<button class="ic" data-do="sendOff:${esc(p.id)}" aria-label="Remove ${esc(p.name)}">${icon('close')}</button>` : ''}${own ? btn('Copy', 'copyOne:' + p.id) : ''}<a class="solid${b.sent.has(p.id) ? ' went' : ''}" data-went="${esc(p.id)}" target="_blank" rel="noopener" href="${esc(waUrl(p.phone, t))}">${b.sent.has(p.id) ? 'Opened' : 'Open in WhatsApp'}</a>${own ? `<textarea data-each="${esc(p.id)}" rows="${Math.max(3, rowsFor(t) - 1)}" aria-label="Message for ${esc(p.name)}">${esc(t)}</textarea>` : ''}</li>`; };
  $('#sendTo').innerHTML = b.to.map(p => row(p, true)).join('') + (waNo(b.extra).length > 9 ? row({ id: 'extra', name: b.extra, phone: b.extra }, false) : '') + (!b.to.length && waNo(b.extra).length < 10 ? row({ id: 'any', name: 'Choose in WhatsApp', des: '', phone: ' ' }, false) : ''); $$('#sendTo textarea').forEach(grow);
}
ON.sendAdd = v => { const p = staff(v); if (p) { const a = !SB.own && SB.to.length === 1 && SB.to[0]; if (a && SB.text.startsWith(a.first + ',')) SB.text = NAME + SB.text.slice(a.first.length); if (a) SB.text = SB.text.replace(`'${a.name}${a.des ? ` (${a.des})` : ''}'`, `'${FULL}'`); SB.to = reach([...SB.to, p]); drawSend(); } };
DO.sendOff = id => { SB.to = SB.to.filter(p => p.id !== id); drawSend(); };
DO.sendOk = () => { shut($('#msg')); SB.onOk?.(SB); };
const agendaText = (d, m) => `Meeting Agenda - ${d ? d.name : 'Department'}\nDate: ${longDay(m.date)}${m.time ? `\nTime: ${clock(m.time)}` : ''}${m.venue ? `\nVenue: ${m.venue}` : ''}${m.with ? `\nAttendees: ${m.with}` : ''}\n\nAgenda Points:\n${m.snap.length ? m.snap.slice(0, 40).map((a, i) => `${i + 1}. ${a.title || 'Agenda Item'}${a.details ? `\n   - ${a.details}` : ''}`).join('\n') + (m.snap.length > 40 ? `\nand ${m.snap.length - 40} more points of the review sheet` : '') : 'No agenda points attached.'}${m.notes ? `\n\nNotes:\n${m.notes}` : ''}\n\nPlease ensure your presence and come prepared.`;

/* ---- plain Markdown to safe HTML ---- */
function md(src) {
  const inl = s => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|[\s(])[*_]([^*_\s][^*_]*)[*_](?=[\s).,;:]|$)/g, '$1<i>$2</i>').replace(/\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  const L = String(src || '').replace(/\r/g, '').split('\n'), out = []; let i = 0; const cells = l => l.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
  while (i < L.length) {
    const l = L[i]; let m;
    if (!l.trim()) { i++; continue; }
    if ((m = /^(#{1,6})\s+(.*)/.exec(l))) { out.push(`<h${Math.min(4, m[1].length + 1)}>${inl(m[2])}</h${Math.min(4, m[1].length + 1)}>`); i++; }
    else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) { out.push('<hr>'); i++; }
    else if (/\|/.test(l) && /^\s*\|?\s*:?-{2,}/.test(L[i + 1] || '')) { const h = cells(l), r = []; i += 2; while (i < L.length && /\|/.test(L[i])) r.push(cells(L[i++])); out.push(`<div class="scroll"><table class="plain"><thead><tr>${h.map(c => `<th>${inl(c)}</th>`).join('')}</tr></thead><tbody>${r.map(x => `<tr>${h.map((_, k) => `<td>${inl(x[k] || '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`); }
    else if ((m = /^\s*([-*•]|\d+[.)])\s+/.exec(l))) { const ol = /\d/.test(m[1]), it = []; while (i < L.length && (m = /^\s*([-*•]|\d+[.)])\s+(.*)/.exec(L[i])) && /\d/.test(m[1]) === ol) { it.push(m[2]); i++; } out.push(`<${ol ? 'ol' : 'ul'}>${it.map(x => `<li>${inl(x)}</li>`).join('')}</${ol ? 'ol' : 'ul'}>`); }
    else { const p = []; while (i < L.length && L[i].trim() && !/^(#{1,6}\s|\s*([-*•]|\d+[.)])\s)/.test(L[i])) p.push(L[i++].replace(/^>\s?/, '')); if (!p.length) p.push(L[i++]); out.push(`<p>${p.map(inl).join('<br>')}</p>`); }
  }
  return out.join('');
}

/* ---- libraries, loaded only when needed ---- */
const LIB = { XLSX: 'xlsx@0.18.5/dist/xlsx.full.min.js', JSZip: 'jszip@3.10.1/dist/jszip.min.js', pdfjsLib: 'pdfjs-dist@3.11.174/build/pdf.min.js' };
const lib = name => window[name] ? Promise.resolve(window[name]) : new Promise((ok, no) => { const s = document.createElement('script'); s.src = DASH ? 'lib/' + LIB[name].split('/').pop() : 'https://cdn.jsdelivr.net/npm/' + LIB[name]; s.onload = () => window[name] ? ok(window[name]) : no(new Error('The file reader did not load.')); s.onerror = () => no(new Error('The file reader could not be loaded. Check the internet connection.')); document.head.append(s); });
const extOf = n => (/\.[^.]+$/.exec(n) || [''])[0].toLowerCase(), sizeWords = n => n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
async function readDoc(file) {
  const e = extOf(file.name), max = 90000; let t = '';
  if (['.txt', '.md', '.csv', '.json', '.log'].includes(e)) t = await file.text();
  else if (e === '.xlsx' || e === '.xls') { const X = await lib('XLSX'), w = X.read(await file.arrayBuffer()); t = w.SheetNames.map(n => `Sheet: ${n}\n${X.utils.sheet_to_csv(w.Sheets[n])}`).join('\n\n'); }
  else if (e === '.docx' || e === '.pptx') { const Z = await (await lib('JSZip')).loadAsync(file), n = Object.keys(Z.files).filter(k => e === '.docx' ? k === 'word/document.xml' : /^ppt\/slides\/slide\d+\.xml$/.test(k)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })); for (const k of n) t += (await Z.file(k).async('string')).replace(/<\/(w:p|a:p|w:tr)>/g, '\n').replace(/<\/w:tc>/g, ' | ').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>') + '\n'; }
  else if (e === '.pdf') { const P = await lib('pdfjsLib'); P.GlobalWorkerOptions.workerSrc = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js'; const d = await P.getDocument({ data: await file.arrayBuffer() }).promise; for (let i = 1; i <= d.numPages && t.length < max; i++) { let y = null; for (const k of (await (await d.getPage(i)).getTextContent()).items) { if (y !== null && Math.abs(k.transform[5] - y) > 3) t += '\n'; t += k.str; y = k.transform[5]; } t += '\n\n'; } }
  else throw new Error('Use a PDF, Word, PowerPoint, Excel, CSV or text file.');
  t = t.trim(); return { text: t.slice(0, max), cut: t.length > max };
}

/* ---- Claude does here what Gemini does in the current dashboard ---- */
const READER = DASH ? 'Gemini' : 'Claude';
const cap = async n => { try { return window.claude && window.claude.use ? await window.claude.use(n) : null; } catch { return null; } };
const aiWords = e => ({ not_granted: 'You did not allow this page to ask Claude.', rate_limited: 'Too many requests just now. Try again in a minute.' }[e && e.code] || (e && e.message) || 'Claude did not answer.');
async function ask(prompt, onText) { const s = await cap('sample'); if (!s) throw new Error('Analysis is not available in this view of the page.'); const r = await s(prompt, onText ? { onText } : undefined); return r.text + (r.truncated ? '\n\n(The answer was cut here. Use a narrower question.)' : ''); }
async function askJSON(prompt) { const s = await cap('sample'); if (!s) throw new Error('Suggestions are not available in this view of the page.'); return s.json(prompt); }

/* ---- saving files ---- */
async function saveExcel(name, rows, sheet = 'Sheet1') { try { const X = await lib('XLSX'), w = X.utils.book_new(), s = X.utils.json_to_sheet(rows); s['!cols'] = Object.keys(rows[0] || {}).map(k => ({ wch: Math.min(60, Math.max(k.length + 2, ...rows.slice(0, 60).map(r => String(r[k] ?? '').length + 1))) })); X.utils.book_append_sheet(w, s, sheet); save(name, new Blob([X.write(w, { type: 'array', bookType: 'xlsx' })], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })); } catch (e) { toast(e.message); } }
const csvText = rows => '\ufeff' + rows.map(r => r.map(v => { v = String(v ?? ''); if (/^[=+\-@]/.test(v) && isNaN(v)) v = "'" + v; return `"${v.replace(/"/g, '""')}"`; }).join(',')).join('\r\n');
function parseCSV(s) { const out = []; let r = [], c = '', q = false; s = s.replace(/^\ufeff/, ''); for (let i = 0; i < s.length; i++) { const k = s[i]; if (q) { if (k === '"') { if (s[i + 1] === '"') { c += '"'; i++; } else q = false; } else c += k; } else if (k === '"') q = true; else if (k === ',') { r.push(c); c = ''; } else if (k === '\n' || k === '\r') { if (k === '\r' && s[i + 1] === '\n') i++; r.push(c); out.push(r); r = []; c = ''; } else c += k; } if (c || r.length) { r.push(c); out.push(r); } return out.filter(x => x.some(v => v.trim())); }
/* A PDF whose pages are drawn by the browser, so Hindi joins correctly. */
async function savePdf(name, title, heads, widths, rows) {
  await document.fonts.ready; const W = 1684, H = 1190, m = 56, fs = 19, lh = 25, pages = [], font = (w, s) => `${w} ${s}px "Anek Latin Variable","Anek Devanagari Variable",sans-serif`; let c, x, y;
  const tot = widths.reduce((a, b) => a + b, 0), w = widths.map(k => k / tot * (W - 2 * m)), wrap = (s, max) => { const o = []; for (const para of String(s ?? '').split('\n')) { let l = ''; for (const k of para.split(/\s+/)) { if (l && x.measureText(l + ' ' + k).width > max) { o.push(l); l = k; } else l = l ? l + ' ' + k : k; } o.push(l); } return o; };
  const page = () => { c = document.createElement('canvas'); c.width = W; c.height = H; x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, W, H); x.fillStyle = '#0C4A5F'; x.fillRect(0, 0, W, 74); x.fillStyle = '#fff'; x.font = font(700, 34); x.fillText(title, m, 49); x.textAlign = 'right'; x.font = font(500, 21); x.fillText(`${dmy(TODAY)}, page ${pages.length + 1}`, W - m, 47); x.textAlign = 'left'; y = 112; x.fillStyle = '#52646B'; x.font = font(600, 18); let px = m; heads.forEach((h, i) => { x.fillText(h, px, y); px += w[i]; }); y += 14; pages.push(c); };
  page(); for (const r of rows) { x.font = font(450, fs); const cell = r.map((v, i) => wrap(v, w[i] - 16).slice(0, 14)), h = Math.max(...cell.map(k => k.length)) * lh + 14; if (y + h > H - 40) { page(); x.font = font(450, fs); } x.strokeStyle = '#D3DDDB'; x.beginPath(); x.moveTo(m, y); x.lineTo(W - m, y); x.stroke(); x.fillStyle = '#12232A'; let px = m; cell.forEach((ls, i) => { ls.forEach((l, k) => x.fillText(l, px, y + 24 + k * lh)); px += w[i]; }); y += h; }
  const enc = new TextEncoder(), parts = [], off = []; let pos = 0; const put = b => { const u = typeof b === 'string' ? enc.encode(b) : b; parts.push(u); pos += u.length; }, obj = (n, b) => { off[n] = pos; put(`${n} 0 obj\n`); b(); put('\nendobj\n'); };
  put('%PDF-1.4\n'); obj(1, () => put('<</Type/Catalog/Pages 2 0 R>>')); obj(2, () => put(`<</Type/Pages/Count ${pages.length}/Kids[${pages.map((_, i) => `${3 + i * 3} 0 R`).join(' ')}]>>`));
  for (let i = 0; i < pages.length; i++) { const jpg = Uint8Array.from(atob(pages[i].toDataURL('image/jpeg', .86).split(',')[1]), c => c.charCodeAt(0)), k = 3 + i * 3, s = 'q 842 0 0 595 0 0 cm /I Do Q'; obj(k, () => put(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 842 595]/Resources<</XObject<</I ${k + 1} 0 R>>>>/Contents ${k + 2} 0 R>>`)); obj(k + 1, () => { put(`<</Type/XObject/Subtype/Image/Width ${W}/Height ${H}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode/Length ${jpg.length}>>stream\n`); put(jpg); put('\nendstream'); }); obj(k + 2, () => put(`<</Length ${s.length}>>stream\n${s}\nendstream`)); }
  const at = pos, n = off.length; put(`xref\n0 ${n}\n0000000000 65535 f \n${off.slice(1).map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer<</Size ${n}/Root 1 0 R>>\nstartxref\n${at}\n%%EOF`); save(name, new Blob(parts, { type: 'application/pdf' }));
}

/* ---- rows that can be turned into tasks, used by notes, documents and meetings ---- */
const Pads = {};
const padRow = (o = {}) => ({ on: true, text: '', agency: '', who: '', prio: 'Normal', due: '', tg: '', remarks: '', high: false, today: false, proof: '', sure: null, dup: '', ...o });
const sameAs = (text, d) => { const n = s => s.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\s+/g, ' ').trim(), k = n(text); if (!k) return ''; for (const t of S.tasks) { if (!isOpen(t) || (d && t.dept && t.dept !== d)) continue; const q = n(t.text); if (q === k) return `Same as ${t.no}`; if (k.length >= 24 && (q.includes(k) || k.includes(q))) return `Overlaps with ${t.no}`; } return ''; };
function padHtml(key) {
  const p = Pads[key]; if (!p) return ''; const n = p.rows.filter(r => r.on && r.text.trim().length > 5).length;
  return `<div class="padrows" data-pad="${esc(key)}">${p.rows.map((r, i) => `<div class="prow"><input type="checkbox" data-pf="on" data-i="${i}" ${r.on ? 'checked' : ''} aria-label="Use this row"><textarea rows="2" data-pf="text" data-i="${i}" aria-label="Task">${esc(r.text)}</textarea><select data-pf="who" data-i="${i}" aria-label="Officer">${staffOpts(r.who, r.agency || 'Officer')}</select><input type="date" data-pf="due" data-i="${i}" value="${esc(r.due)}" aria-label="Deadline"><select data-pf="prio" data-i="${i}" aria-label="Priority">${PRIO.map(k => opt(k, k, r.prio)).join('')}</select><button type="button" class="ic" data-do="padDrop:${esc(key)}:${i}" aria-label="Remove row">${icon('close')}</button>
  <details><summary>${r.dup ? `<em>${esc(r.dup)}</em>` : 'More'}${r.sure != null ? ` <small>${Math.round(r.sure * 100)}% sure</small>` : ''}</summary><div class="two">${fld('Agency, if no officer', `<input data-pf="agency" data-i="${i}" value="${esc(r.agency)}">`)}${fld('Time given', `<input data-pf="tg" data-i="${i}" value="${esc(r.tg)}" placeholder="7 days">`)}</div>${fld('Remarks', `<input data-pf="remarks" data-i="${i}" value="${esc(r.remarks)}">`)}<label class="ck"><input type="checkbox" data-pf="today" data-i="${i}" ${r.today ? 'checked' : ''}>Mark for today</label>${r.proof ? `<p class="foot">From the text: “${esc(r.proof)}”</p>` : ''}</details></div>`).join('')}
  <div class="go">${btn(`Create ${many(n, 'task')}`, 'padMake:' + key, 'solid', n ? '' : 'disabled')}${btn('Add a row', 'padAdd:' + key, 'line')}${btn('Clear', 'padClear:' + key, 'line')}</div></div>`;
}
const drawPad = key => { const el = $(`[data-padbox="${CSS.escape(key)}"]`); if (el) el.innerHTML = padHtml(key); };
DO.padAdd = k => { (Pads[k] ||= { rows: [] }).rows.push(padRow({ dept: Pads[k].dept })); drawPad(k); };
DO.padDrop = a => { const i = a.lastIndexOf(':'), k = a.slice(0, i); Pads[k].rows.splice(+a.slice(i + 1), 1); if (!Pads[k].rows.length) delete Pads[k]; drawPad(k); };
DO.padClear = k => { delete Pads[k]; drawPad(k); };
DO.padMake = k => { const p = Pads[k], l = p.rows.filter(r => r.on && r.text.trim().length > 5); if (l.length) edit(`${many(l.length, 'task')} created`, () => { l.forEach(r => addTask({ text: r.text, who: r.who ? [r.who] : [], agency: r.agency, prio: r.prio, due: r.due || (/^\d+/.test(r.tg) ? day(parseInt(r.tg, 10)) : ''), tg: r.tg, remarks: r.remarks, today: r.today, dept: p.dept, note: r.proof, source: 'ai_suggestion' })); p.rows = p.rows.filter(r => !l.includes(r)); if (!p.rows.length) delete Pads[k]; }); };
const bullets = s => lines(s).map(l => l.replace(/^(?:[-*•]|\d+[.)])\s*/, '').replace(/^\[[xX ]\]\s*/, '').trim()).filter(Boolean);
/* Notes that turn into tasks. The text is kept in this browser. */
const notePad = (key, dep, hint, extra = '') => `<div class="notepad"><textarea id="np-${esc(key)}" data-note="${esc(key)}" rows="5" placeholder="${esc(hint)}" aria-label="Notes for tasks">${esc(pref.get('note-' + key, ''))}</textarea><div class="go">${btn('Turn lines into tasks', `noteRows:${key}:${dep}`, 'line')}${extra}</div><div data-padbox="${esc(key)}">${padHtml(key)}</div></div>`;
DO.noteRows = a => { const [k, d] = a.split(':'), l = bullets($(`#np-${CSS.escape(k)}`).value); if (!l.length) return toast('Write one point on each line first'); Pads[k] = { dept: d || '', rows: [...(Pads[k]?.rows || []), ...l.map(text => padRow({ text, dup: sameAs(text, d) }))] }; drawPad(k); };
document.addEventListener('input', e => { const t = e.target; if (t.dataset.note) pref.set('note-' + t.dataset.note, t.value); });
const padSet = e => { const t = e.target; if (!t.dataset.pf) return; const k = t.closest('[data-pad]').dataset.pad, r = Pads[k].rows[+t.dataset.i]; r[t.dataset.pf] = t.type === 'checkbox' ? t.checked : t.value; const b = $('.go .solid', t.closest('[data-pad]')), n = Pads[k].rows.filter(x => x.on && x.text.trim().length > 5).length; b.textContent = `Create ${many(n, 'task')}`; b.disabled = !n; };
document.addEventListener('input', padSet); document.addEventListener('change', padSet);
async function suggestTasks(key, dep, source, text) {
  const d = dept(dep), staffList = people().map(p => p.des).filter(Boolean).join('; ');
  const j = await askJSON(`You are an administrative task planner for district governance reviews.\n\nGenerate a practical task list from the input text below.\nDepartment: ${d ? d.name : 'Unknown'}\nSource: ${source}\nToday's date: ${today()}\nOfficers (use one of these exactly for assigned_agency, or null): ${staffList}\n\nReturn ONLY a JSON object: {"suggestions":[{"description":"specific and action-oriented","assigned_agency":"string or null","priority":"Critical|High|Normal|Low","deadline_date":"YYYY-MM-DD or null","time_given":"string or null","remarks":"short rationale","source_snippet":"short evidence line from input","confidence":0.0}]}\n\nRules:\n- 6 to 20 suggestions, immediate execution first.\n- Avoid duplicates and vague items.\n- If the date is uncertain, use null deadline_date and suggest time_given (like "15 days").\n\nInput text:\n${text.slice(0, 22000)}`);
  const l = (j && Array.isArray(j.suggestions) ? j.suggestions : Array.isArray(j) ? j : []).filter(s => s && s.description).slice(0, 25);
  if (!l.length) throw new Error('No tasks were found in this text.');
  Pads[key] = { dept: dep, rows: l.map(s => { const w = people().find(p => p.des && p.des.toLowerCase() === String(s.assigned_agency || '').toLowerCase()); return padRow({ text: String(s.description), agency: w ? '' : str(s.assigned_agency), who: w ? w.id : '', prio: PRIO.includes(s.priority) ? s.priority : 'Normal', due: /^\d{4}-\d\d-\d\d$/.test(s.deadline_date || '') ? s.deadline_date : '', tg: str(s.time_given), remarks: str(s.remarks), proof: str(s.source_snippet), sure: typeof s.confidence === 'number' ? Math.min(1, Math.max(0, s.confidence)) : null, dup: sameAs(String(s.description), dep) }); }) };
}
