/* Cap Diagonale — app hors ligne. Source de vérité : le dossier data/ du repo GitHub.
   Les modifications sont appliquées tout de suite sur l'appareil (IndexedDB), mises en file
   d'attente, puis envoyées dans le repo dès qu'il y a du réseau (un commit par fichier). */
'use strict';
{
/* ================= utilitaires ================= */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pad = n => String(n).padStart(2, '0');
const isoD = d => `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
const parseD = s => { const [y,m,d] = s.split('-').map(Number); return new Date(y, m-1, d); };
const addD = (s, n) => { const d = parseD(s); d.setDate(d.getDate()+n); return isoD(d); };
const diffD = (a, b) => Math.round((parseD(b) - parseD(a)) / 864e5);
const MOIS = ['janv.','févr.','mars','avr.','mai','juin','juil.','août','sept.','oct.','nov.','déc.'];
const JOURS = ['dim.','lun.','mar.','mer.','jeu.','ven.','sam.'];
const fmtD = s => { const d = parseD(s); return `${d.getDate()} ${MOIS[d.getMonth()]}`; };
const fmtDL = s => { const d = parseD(s); return `${JOURS[d.getDay()]} ${d.getDate()} ${MOIS[d.getMonth()]}`; };
const fr = (n, dec=0) => n == null || isNaN(n) ? '–' : Number(n).toLocaleString('fr-FR', {minimumFractionDigits:dec, maximumFractionDigits:dec});
const hm = min => { min = Math.round(min || 0); return min >= 60 ? `${Math.floor(min/60)} h ${pad(min%60)}` : `${min} min`; };
const slug = s => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g,'').replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,60) || ('p' + Date.now());
const clone = o => o === undefined ? undefined : JSON.parse(JSON.stringify(o));
const toast = (m, ms=2800) => { const t = $('#toast'); t.textContent = m; t.style.display = 'block'; clearTimeout(toast.h); toast.h = setTimeout(() => t.style.display = 'none', ms); };
const today = () => isoD(new Date());
const RUN = new Set(['running','trail_running','treadmill_running']);
const TYPE_FR = {running:'Course à pied', trail_running:'Trail', treadmill_running:'Tapis', indoor_cardio:'Hyrox / salle', tennis:'Tennis', cycling:'Vélo', hiking:'Randonnée', walking:'Marche', strength:'Renfo', swimming:'Natation'};
const KIND_FR = {ef:'Endurance', q:'Qualité', long:'Sortie longue', dplus:'D+', repos:'Repos', race:'Course'};
const DAY_ST = {fait:'Fait', adapte:'Adapté', saute:'Sauté'};
const TR_ST = {a_explorer:'À explorer', validee:'Validée', courue:'Courue', ecartee:'Écartée'};
const PJ_ST = {en_cours:'En cours', a_lancer:'À lancer', en_pause:'En pause', termine:'Terminé'};
const b64enc = s => { const b = new TextEncoder().encode(s); let bin = ''; for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode.apply(null, b.subarray(i, i+0x8000)); return btoa(bin); };
const b64dec = s => { const bin = atob(s.replace(/\s/g,'')); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return new TextDecoder().decode(u); };

/* ================= stockage local (IndexedDB) ================= */
const idb = (() => {
  let dbp = null;
  const open = () => dbp || (dbp = new Promise((res, rej) => { const r = indexedDB.open('cap-diagonale', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }));
  const tx = (mode, fn) => open().then(db => new Promise((res, rej) => { const t = db.transaction('kv', mode); const st = t.objectStore('kv'); const out = fn(st); t.oncomplete = () => res(out && out.result); t.onerror = () => rej(t.error); }));
  return { get: k => tx('readonly', s => s.get(k)), set: (k, v) => tx('readwrite', s => s.put(v, k)), del: k => tx('readwrite', s => s.delete(k)) };
})();

/* ================= modèle ================= */
let CFG = {mode:'', owner:'', repo:'', branch:'main', token:'', anthropicKey:'', model:'claude-sonnet-5-5'};
let FILES = {};      // chemin -> {sha, base}   (état connu du repo)
let QUEUE = [];      // [{id, path, op, msg}]  (modifications pas encore envoyées)
let S = null;        // données dérivées pour l'affichage
const UI = {week:null, trGroup:'Tous', trSt:'tous', trQ:'', actType:'run', actN:40};
const SYNC = {state:'off', msg:'', last:null, busy:false};

const CHG = 'data/muscu/charges.json';   // journal des charges (onglet Renfo)
const NEW_FILE = path => /^data\/suivi\/\d{4}-\d{2}\.json$/.test(path) ? {mois: path.slice(11,18), jours:{}, semaines:{}} : /^data\/coach\/discussions\//.test(path) ? {messages:[]} : path === CHG ? {saisies:[], reglages:{}} : {};

function step(o, key, create) {
  if (key && typeof key === 'object') {
    let x = o.find(e => e && e[key.k] === key.v);
    if (!x && create) { x = {[key.k]: key.v}; o.push(x); }
    return x;
  }
  if (o[key] == null && create) o[key] = {};
  return o[key];
}
function applyOp(root, op) {
  let o = root;
  for (let i = 0; i < op.p.length - 1; i++) { o = step(o, op.p[i], true); if (o == null) return; }
  const last = op.p[op.p.length - 1];
  if (last && typeof last === 'object') {
    const idx = o.findIndex(x => x && x[last.k] === last.v);
    if (op.m) { if (idx < 0) o.push({[last.k]: last.v, ...op.m}); else Object.assign(o[idx], op.m); }
    else if (op.v === undefined) { if (idx >= 0) o.splice(idx, 1); }
    else if (idx < 0) o.push(op.v); else o[idx] = op.v;
  } else if (op.m) { o[last] = Object.assign(o[last] && typeof o[last] === 'object' ? o[last] : {}, op.m); }
  else if (op.v === undefined) delete o[last];
  else o[last] = op.v;
}
function effective(path) {
  const f = FILES[path];
  const ops = QUEUE.filter(q => q.path === path);
  if (!f && !ops.length) return undefined;
  const o = clone(f ? f.base : NEW_FILE(path));
  for (const q of ops) applyOp(o, q.op);
  return o;
}
const paths = re => [...new Set([...Object.keys(FILES), ...QUEUE.map(q => q.path)])].filter(p => re.test(p)).sort();

function derive() {
  const F = p => effective(p);
  const weeks = paths(/^data\/plan\/semaines\/\d{4}-\d{2}-\d{2}\.json$/).map(F).filter(Boolean);
  if (!weeks.length) { S = null; return; }
  const suivi = {jours:{}, semaines:{}};
  for (const p of paths(/^data\/suivi\/\d{4}-\d{2}\.json$/)) { const s = F(p); Object.assign(suivi.jours, s.jours || {}); Object.assign(suivi.semaines, s.semaines || {}); }
  const acts = [];
  for (const p of paths(/^data\/activites\/\d{4}-\d{2}\.json$/)) for (const a of (F(p).activites || [])) acts.push({id:a.id, date:a.debut.slice(0,10), start:a.debut, type:a.type, name:a.nom, km:a.km || 0, min:a.min || 0, dplus:a.dplus || 0, hr:a.fc});
  acts.sort((a, b) => a.start < b.start ? 1 : -1);
  S = {
    weeks, suivi, acts,
    plan: F('data/plan/plan.json') || {},
    athlete: F('data/athlete.json') || {},
    traces: (F('data/traces/index.json') || {}).traces || [],
    geo: F('data/_genere/traces_geo.json') || {},
    infos: F('data/traces/infos.json') || {intro:{}, a_savoir:{}},
    cal: (F('data/courses/calendrier.json') || {}).courses || [],
    res: (F('data/courses/resultats.json') || {}).resultats || [],
    loc: (F('data/courses/locales.json') || {}).courses || [],
    refs: F('data/_genere/references.json') || {},
    projets: (F('data/projets.json') || {}).projets || [],
    themes: (F('data/coach/themes.json') || {}).themes || [],
    disc: paths(/^data\/coach\/discussions\/[^/]+\.json$/).map(F).filter(d => d && d.id).sort((a, b) => (a.maj || '') < (b.maj || '') ? 1 : -1),
    sante: Object.assign({}, ...paths(/^data\/sante\/\d{4}-\d{2}\.json$/).map(p => F(p).jours || {})),
    muscu: F('data/muscu/exercices.json') || {},
    charges: F(CHG) || {},
  };
}

async function saveLocal() { await idb.set('files', FILES); await idb.set('queue', QUEUE); }
async function edit(path, ops, msg) {
  if (CFG.mode === 'local') { toast('Mode local en lecture seule : connecte ton repo GitHub dans Réglages pour enregistrer.', 4000); return; }
  for (const op of [].concat(ops)) QUEUE.push({id: Date.now() + Math.random(), path, op, msg});
  derive(); render(); updateSync();
  await saveLocal();
  clearTimeout(edit.t); edit.t = setTimeout(sync, 1500);
}

/* ================= GitHub ================= */
async function gh(path, opt = {}) {
  const r = await fetch('https://api.github.com' + path, {...opt, headers: {Accept:'application/vnd.github+json', Authorization:'Bearer ' + CFG.token, 'X-GitHub-Api-Version':'2022-11-28', ...(opt.headers || {})}});
  if (!r.ok) { const e = new Error(`GitHub ${r.status}`); e.status = r.status; try { e.detail = (await r.json()).message; } catch (_) {} throw e; }
  if (opt.blob) return r.blob();
  return r.status === 204 ? null : r.json();
}
const R = () => `/repos/${encodeURIComponent(CFG.owner)}/${encodeURIComponent(CFG.repo)}`;

async function pull() {
  if (CFG.mode === 'local') {
    const list = await (await fetch('../data/_genere/manifest.json', {cache:'no-store'})).json();
    for (const p of list) { const r = await fetch('../' + p, {cache:'no-store'}); if (r.ok) FILES[p] = {sha:'local', base: await r.json()}; }
    return;
  }
  const tree = await gh(`${R()}/git/trees/${encodeURIComponent(CFG.branch)}?recursive=1`);
  const want = tree.tree.filter(b => b.type === 'blob' && b.path.startsWith('data/') && b.path.endsWith('.json') && b.path !== 'data/_genere/manifest.json');
  const seen = new Set();
  let n = 0;
  for (const b of want) {
    seen.add(b.path);
    if (FILES[b.path] && FILES[b.path].sha === b.sha) continue;
    const blob = await gh(`${R()}/git/blobs/${b.sha}`);
    try { FILES[b.path] = {sha: b.sha, base: JSON.parse(b64dec(blob.content))}; n++; } catch (e) { console.warn('JSON illisible', b.path, e); }
    if (n % 20 === 0) { SYNC.msg = `Téléchargement… ${n}`; updateSync(); }
  }
  for (const p of Object.keys(FILES)) if (!seen.has(p)) delete FILES[p];
}
async function fetchOne(path) {
  try {
    const c = await gh(`${R()}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(CFG.branch)}`);
    FILES[path] = {sha: c.sha, base: JSON.parse(b64dec(c.content))};
  } catch (e) { if (e.status === 404) delete FILES[path]; else throw e; }
}
async function pushPath(path) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const ops = QUEUE.filter(q => q.path === path);
    if (!ops.length) return;
    const content = effective(path);
    const msgs = [...new Set(ops.map(o => o.msg).filter(Boolean))];
    const scope = path.split('/')[1].replace('.json','');
    const message = `chore(${scope}): ${msgs[0] || 'mise à jour depuis l\'app'}${msgs.length > 1 ? ` (+${msgs.length-1})` : ''}\n\n${msgs.map(m => '- ' + m).join('\n')}\n\nDepuis l'app Cap Diagonale.`;
    const body = {message, content: b64enc(JSON.stringify(content, null, 1) + '\n'), branch: CFG.branch};
    if (FILES[path] && FILES[path].sha) body.sha = FILES[path].sha;
    try {
      const r = await gh(`${R()}/contents/${path.split('/').map(encodeURIComponent).join('/')}`, {method:'PUT', body: JSON.stringify(body)});
      FILES[path] = {sha: r.content.sha, base: content};
      const ids = new Set(ops.map(o => o.id));
      QUEUE = QUEUE.filter(q => !ids.has(q.id));
      return;
    } catch (e) {
      if ((e.status === 409 || e.status === 422) && attempt === 0) { await fetchOne(path); continue; }
      throw e;
    }
  }
}
async function sync(opts = {}) {
  if (SYNC.busy) return;
  if (!CFG.mode) return;
  if (CFG.mode === 'github' && (!navigator.onLine || !CFG.token)) { updateSync(); return; }
  SYNC.busy = true; SYNC.state = 'busy'; SYNC.msg = 'Synchronisation…'; updateSync();
  try {
    if (opts.full) FILES = {};
    await pull();
    if (CFG.mode === 'github') for (const p of [...new Set(QUEUE.map(q => q.path))]) await pushPath(p);
    SYNC.last = new Date(); SYNC.msg = ''; await idb.set('lastSync', SYNC.last.toISOString());
    await saveLocal();
  } catch (e) {
    SYNC.msg = e.status === 401 ? 'Jeton GitHub refusé' : e.status === 404 ? 'Repo introuvable (nom ou droits du jeton)' : e.status === 403 ? 'Accès refusé ou quota GitHub atteint' : (navigator.onLine ? 'Erreur : ' + (e.detail || e.message) : 'Hors ligne');
    SYNC.state = 'err';
  }
  SYNC.busy = false; derive(); render(); updateSync();
}
function updateSync() {
  const b = $('#syncBtn'); if (!b) return;
  const n = QUEUE.length;
  let cls = 'ok', txt = 'À jour';
  if (SYNC.busy) { cls = 'pend'; txt = SYNC.msg || 'Synchronisation…'; }
  else if (SYNC.state === 'err' && SYNC.msg) { cls = navigator.onLine ? 'err' : 'off'; txt = SYNC.msg + (n ? ` · ${n} en attente` : ''); }
  else if (!navigator.onLine) { cls = 'off'; txt = n ? `Hors ligne · ${n} en attente` : 'Hors ligne'; }
  else if (CFG.mode === 'local') { cls = 'off'; txt = 'Mode local (lecture)'; }
  else if (n) { cls = 'pend'; txt = `${n} modif${n > 1 ? 's' : ''} à envoyer`; }
  b.className = 'sync ' + cls; b.querySelector('span').textContent = txt;
  b.title = SYNC.last ? 'Dernière synchro : ' + SYNC.last.toLocaleString('fr-FR') : 'Synchroniser avec GitHub';
}
window.addEventListener('online', () => sync());
window.addEventListener('offline', updateSync);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && SYNC.last && Date.now() - SYNC.last > 5 * 60e3) sync(); });

async function downloadGpx(path) {
  try {
    let blob;
    if (CFG.mode === 'local') blob = await (await fetch('../' + path)).blob();
    else blob = await gh(`${R()}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(CFG.branch)}`, {headers:{Accept:'application/vnd.github.raw'}, blob:true});
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = path.split('/').pop(); document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  } catch (e) { toast(navigator.onLine ? 'GPX introuvable : ' + e.message : 'Le GPX se télécharge avec du réseau'); }
}

/* ================= dérivés métier ================= */
const weekOf = date => S.weeks.find(w => date >= w.mon && date < addD(w.mon, 7));
const curWeek = () => weekOf(today()) || (today() < S.weeks[0].mon ? S.weeks[0] : S.weeks[S.weeks.length-1]);
const dayStatus = date => S.suivi.jours[date] || {};
const actsOn = date => S.acts.filter(a => a.date === date);
const weekDone = mon => { const end = addD(mon, 7); let km = 0, dp = 0, min = 0, x = 0; for (const a of S.acts) { if (a.date < mon || a.date >= end) continue; if (RUN.has(a.type)) { km += a.km; dp += a.dplus; min += a.min; } else x += a.min; } return {km, dp, min, x}; };
const weekPlanKm = w => w.days.reduce((s, d) => s + (Number(d.km) || 0), 0) || w.km || 0;
const races = () => S.cal.filter(c => c.date);
const raceDate = () => (S.athlete.objectif && S.athlete.objectif.date) || '2027-10-14';
const trStatus = t => t.statut || 'a_explorer';
const suiviPath = date => `data/suivi/${date.slice(0,7)}.json`;
const weekPath = mon => `data/plan/semaines/${mon}.json`;

/* ================= graphiques ================= */
function project(line, W, H, pd = 10) {
  let a = 1e9, b = -1e9, c = 1e9, e = -1e9;
  for (const [la, lo] of line) { a = Math.min(a, la); b = Math.max(b, la); c = Math.min(c, lo); e = Math.max(e, lo); }
  const k = Math.cos((a + b) / 2 * Math.PI / 180), w = (e - c) * k || 1e-4, h = (b - a) || 1e-4, s = Math.min((W - 2*pd) / w, (H - 2*pd) / h);
  const ox = (W - w*s) / 2, oy = (H - h*s) / 2;
  return ([la, lo]) => [ox + (lo - c) * k * s, H - oy - (la - a) * s];
}
function mapSvg(g, W, H, stroke = 2) {
  if (!g || !g.line) return `<text x="${W/2}" y="${H/2}" text-anchor="middle" fill="var(--mut)" font-size="13">Pas de GPX · voir le lien</text>`;
  const p = project(g.line, W, H);
  const d = g.line.map((pt, i) => (i ? 'L' : 'M') + p(pt).map(v => v.toFixed(1)).join(' ')).join('');
  const s = p(g.line[0]);
  return `<path d="${d}" fill="none" stroke="var(--lava)" stroke-width="${stroke}" stroke-linejoin="round" stroke-linecap="round"/><circle cx="${s[0].toFixed(1)}" cy="${s[1].toFixed(1)}" r="4.5" fill="var(--ocean)" stroke="var(--bg)" stroke-width="2"/>`;
}
function profSvg(prof, W, H) {
  if (!prof || prof.length < 2) return '';
  const X = Math.max(...prof.map(p => p[0])) || 1, ys = prof.map(p => p[1]), y0 = Math.min(...ys), y1 = Math.max(...ys), r = (y1 - y0) || 1;
  const pl = 48, pb = 18, fx = x => pl + x / X * (W - pl - 6), fy = y => 6 + (1 - (y - y0) / r) * (H - pb - 6);
  const d = prof.map((p, i) => (i ? 'L' : 'M') + fx(p[0]).toFixed(1) + ' ' + fy(p[1]).toFixed(1)).join('');
  return `<path d="${d}L${fx(X)} ${H-pb}L${pl} ${H-pb}Z" fill="var(--lavabg)"/><path d="${d}" fill="none" stroke="var(--lava)" stroke-width="2"/>
  <text x="${pl-4}" y="12" text-anchor="end" font-size="12" fill="var(--mut)">${Math.round(y1)} m</text><text x="${pl-4}" y="${H-pb}" text-anchor="end" font-size="12" fill="var(--mut)">${Math.round(y0)}</text>
  <text x="${W-6}" y="${H-3}" text-anchor="end" font-size="12" fill="var(--mut)">${fr(X,1)} km</text>`;
}
function drawInto(el, fn) {
  const s = el.querySelector('svg');
  el._fn2 = fn;
  el._fn = () => { const W = s.clientWidth, H = s.clientHeight; if (W && H) s.innerHTML = el._fn2(W, H); };
  el._fn();
  if (!el._ro) { el._ro = new ResizeObserver(() => el._fn()); el._ro.observe(s); }
}
function tipify(el, tip) {
  el.onmousemove = e => { const g = e.target.closest('[data-tip]'); if (!g) { tip.style.display = 'none'; return; } const r = el.getBoundingClientRect(); tip.textContent = g.dataset.tip; tip.style.left = Math.min(Math.max(e.clientX - r.left, 90), r.width - 90) + 'px'; tip.style.top = (e.clientY - r.top) + 'px'; tip.style.display = 'block'; };
  el.onmouseleave = () => tip.style.display = 'none';
}
const raceShort = t => t.replace(/\s*\(.*\)$/, '').replace(/^(Ultra-Trail du |Ultra (des |du )?)/, '').trim();

function renderHero() {
  const T = today(), w = curWeek(), done = weekDone(w.mon), RD = raceDate();
  const start = S.plan.debut || S.weeks[0].mon;
  const days = Math.max(0, Math.ceil((Date.UTC(...RD.split('-').map((v, i) => i === 1 ? v - 1 : +v), 18) - Date.now()) / 864e5));
  const prog = Math.min(1, Math.max(0, diffD(start, T) / diffD(start, RD)));
  $('#sub').textContent = `${w.bloc} · ${w.type.toLowerCase()} · ${fmtD(w.mon)} → ${fmtD(addD(w.mon, 6))}`;
  $('#count').innerHTML = `<div><span class="num lv">J-${days}</span><span class="l">départ de la Diagonale, ${esc(fmtD(RD))} 2027</span></div>
   <div><span class="num">${fr(done.km)} / ${fr(weekPlanKm(w))} km</span><span class="l">cette semaine, fait / prévu</span></div>
   <div><span class="num">${fr(done.dp)} / ${fr(w.dp)} m</span><span class="l">D+ fait / prévu</span></div>
   <div><span class="num">${Math.round(prog * 100)} %</span><span class="l">de la prépa parcourue</span></div>`;
  if (!document.body.classList.contains('home')) return;
  const diag = S.cal.find(c => /Diagonale/.test(c.nom));
  const g = diag && S.geo['course-' + diag.id];
  const prof = g && g.profile && g.profile.length > 1 ? g.profile : [[0,0],[1,1],[2,0]];
  const rs = races(), span = diffD(start, RD), el = $('#heroFig');
  drawInto(el, (W, H) => {
    const X = prof[prof.length-1][0], ys = prof.map(p => p[1]), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const top = 46, bot = H - 22, fx = f => 8 + f * (W - 16), fy = y => top + (1 - (y - y0) / ((y1 - y0) || 1)) * (bot - top);
    const pts = prof.map(p => [fx(p[0] / X), fy(p[1])]);
    const d = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join('');
    const px = fx(prog); let k = 0; while (k < pts.length - 1 && pts[k+1][0] < px) k++;
    const a = pts[k], b = pts[k+1] || a, py = a[1] + (b[1] - a[1]) * ((px - a[0]) / ((b[0] - a[0]) || 1));
    const dd = pts.slice(0, k+1).concat([[px, py]]).map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join('');
    const narrow = W < 620;
    let flags = '';
    rs.forEach((r, i) => {
      const f = diffD(start, r.date) / span, x = fx(f); let j = 0; while (j < pts.length - 1 && pts[j+1][0] < x) j++;
      const y = pts[j][1], past = r.date < T, lab = narrow ? String(i + 1) : raceShort(r.nom), ly = i % 2 ? 24 : 10;
      flags += `<g data-tip="${esc(r.nom)} · ${esc(fmtD(r.date))}"><line x1="${x}" y1="${ly+6}" x2="${x}" y2="${y}" stroke="${past ? '#ff8a5b' : '#6f7b85'}" stroke-dasharray="2 3"/><circle cx="${x}" cy="${y}" r="5" fill="${past ? '#ff8a5b' : '#1b2127'}" stroke="#f2f4f5" stroke-width="1.5"/><text x="${x}" y="${ly+2}" text-anchor="${f > .93 ? 'end' : 'middle'}" font-size="13" fill="#c9d1d7" font-weight="600">${esc(lab)}</text><rect x="${x-14}" y="0" width="28" height="${H}" fill="transparent"/></g>`;
    });
    return `<defs><linearGradient id="gl" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e8642e" stop-opacity=".55"/><stop offset="1" stop-color="#e8642e" stop-opacity="0"/></linearGradient></defs>
    <path d="${d}L${fx(1)} ${bot}L${fx(0)} ${bot}Z" fill="#262e35"/><path d="${d}" fill="none" stroke="#56636e" stroke-width="1.5"/>
    <path d="${dd}L${px} ${bot}L${fx(0)} ${bot}Z" fill="url(#gl)"/><path d="${dd}" fill="none" stroke="#ff8a5b" stroke-width="2.5"/>${flags}
    <line x1="${px}" y1="${py}" x2="${px}" y2="${bot}" stroke="#f2f4f5"/><circle class="pulse" cx="${px}" cy="${py}" r="9" fill="#ff8a5b" opacity=".35"/><circle cx="${px}" cy="${py}" r="5" fill="#f2f4f5"/>
    <text x="${Math.min(px + 10, W - 120)}" y="${bot+16}" font-size="13" fill="#f2f4f5">aujourd'hui · ${esc(fmtD(T))}</text>
    <text x="8" y="${bot+16}" font-size="13" fill="#a9b3bb">${px > 120 ? esc(fmtD(start)) : ''}</text>
    <text x="${W-8}" y="${bot+16}" text-anchor="end" font-size="13" fill="#a9b3bb">${px < W - 300 && g ? 'profil Diagonale · ' + fr(g.km) + ' km · ' + esc(fmtD(RD)) : ''}</text>`;
  });
  tipify(el, $('#heroTip'));
}

function seasonChart(id, metric) {
  return `<div class="legend"><span><i class="dot" style="background:var(--lava)"></i>Fait (Garmin)</span><span><i style="width:16px;height:2px;background:var(--ocean);display:inline-block"></i>Prévu au plan</span></div>
  <div class="fig chart" id="${id}" data-metric="${metric}"><svg role="img" aria-label="${metric === 'km' ? 'Kilomètres' : 'D+'} par semaine, prévu et fait"></svg><div class="tip"></div></div>`;
}
function drawSeason(el) {
  const metric = el.dataset.metric, W0 = S.weeks, T = today();
  drawInto(el, (W, H) => {
    const pl = 40, pr = 8, pt = 10, pb = 24, n = W0.length, bw = (W - pl - pr) / n;
    const rows = W0.map(w => { const dn = weekDone(w.mon); return {w, plan: metric === 'km' ? weekPlanKm(w) : (w.dp || 0), done: metric === 'km' ? dn.km : dn.dp, past: w.mon <= T}; });
    const mx = Math.max(...rows.map(r => Math.max(r.plan, r.done))) * 1.08 || 1, fy = v => pt + (1 - v / mx) * (H - pt - pb);
    const stp = metric === 'km' ? (mx > 150 ? 50 : 25) : (mx > 4000 ? 2000 : 500);
    let g = '', b = '', lab = '', lastM = -1;
    for (let v = 0; v <= mx; v += stp) g += `<line x1="${pl}" x2="${W-pr}" y1="${fy(v)}" y2="${fy(v)}" stroke="var(--line)"/><text x="${pl-6}" y="${fy(v)+4}" text-anchor="end" font-size="12" fill="var(--mut)">${fr(v)}</text>`;
    rows.forEach((r, i) => {
      const x = pl + i * bw, bwi = Math.max(1, bw - 2);
      if (r.past && r.done > 0) { const y = fy(r.done), h = H - pb - y; b += `<path d="M${x+1} ${H-pb}V${y + Math.min(4, h)}q0 -4 4 -4h${Math.max(0, bwi - 8)}q4 0 4 4V${H-pb}Z" fill="var(--lava)"/>`; }
      b += `<line x1="${x+1}" x2="${x+1+bwi}" y1="${fy(r.plan)}" y2="${fy(r.plan)}" stroke="var(--ocean)" stroke-width="2"/>`;
      const m = parseD(r.w.mon).getMonth();
      if (m !== lastM) { if (W > 520 || m % 2 === 0) lab += `<text x="${x}" y="${H-6}" font-size="12" fill="var(--mut)">${MOIS[m]}</text>`; lastM = m; }
      b += `<rect x="${x}" y="${pt}" width="${bw}" height="${H-pt-pb}" fill="transparent" data-week="${r.w.mon}" data-tip="Sem. du ${fmtD(r.w.mon)} · ${esc(r.w.type)} — prévu ${fr(r.plan)}${metric === 'km' ? ' km' : ' m'}${r.past ? ' · fait ' + fr(r.done) + (metric === 'km' ? ' km' : ' m') : ''}"/>`;
    });
    const tx = pl + diffD(W0[0].mon, T) / 7 * bw;
    return g + b + `<line x1="${tx}" x2="${tx}" y1="${pt}" y2="${H-pb}" stroke="var(--ink)" stroke-dasharray="3 3"/><text x="${tx+4}" y="${pt+10}" font-size="12" fill="var(--ink)">aujourd'hui</text>` + lab;
  });
  tipify(el, el.querySelector('.tip'));
  el.onclick = e => { const r = e.target.closest('[data-week]'); if (r) { UI.week = r.dataset.week; location.hash = 'planning'; } };
}

/* ================= santé ================= */
const VFC_FR = {BALANCED:'équilibrée', UNBALANCED:'déséquilibrée', LOW:'basse', POOR:'faible', NONE:'–'};
const lastSante = () => { const ks = Object.keys(S.sante).sort(); return ks.length ? [ks[ks.length-1], S.sante[ks[ks.length-1]]] : [null, null]; };
function santeCard() {
  const [d, v] = lastSante(); if (!v) return '';
  const avg = (k, n) => { const xs = Object.keys(S.sante).sort().slice(-n).map(x => S.sante[x][k]).filter(x => x != null); return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null; };
  const big = 'style="font-size:28px"', fc28 = avg('fc_repos', 28);
  return `<div class="card"><div class="row sp"><div class="mut small">Santé · nuit du ${esc(fmtD(addD(d, -1)))}</div><a href="#activites" class="small">Tendances</a></div>
   <div class="row" style="gap:20px;margin-top:6px">
    ${v.sommeil_h ? `<span><span class="num" ${big}>${hm(v.sommeil_h * 60)}</span> <span class="small mut">sommeil${v.sommeil_score ? ' · ' + v.sommeil_score + '/100' : ''}</span></span>` : ''}
    ${v.vfc ? `<span><span class="num" ${big}>${v.vfc}</span> <span class="small mut">VFC ms (7 j : ${v.vfc_7j || '–'}, ${esc(VFC_FR[v.vfc_statut] || v.vfc_statut || '')})</span></span>` : ''}
    ${v.fc_repos ? `<span><span class="num" ${big}>${v.fc_repos}</span> <span class="small mut">FC repos${fc28 ? ` (28 j : ${fr(fc28)})` : ''}</span></span>` : ''}
    ${v.readiness != null ? `<span><span class="num" ${big}>${v.readiness}</span> <span class="small mut">readiness</span></span>` : ''}</div>
   ${v.fc_repos && fc28 && v.fc_repos >= fc28 + 5 ? '<p class="small" style="color:var(--lava);margin:6px 0 0">FC de repos nettement au-dessus de ta moyenne : prudence sur l\'intensité.</p>' : ''}</div>`;
}
function santeTable() {
  const ks = Object.keys(S.sante).sort().reverse().slice(0, 21); if (!ks.length) return '';
  return `<h3 style="margin-top:26px">Santé, 3 dernières semaines</h3><div class="scroll"><table><thead><tr><th>Jour</th><th class="n">Sommeil</th><th class="n">Score</th><th class="n">VFC</th><th class="n">VFC 7 j</th><th class="n">FC repos</th><th class="n">Stress</th><th class="n">Body Battery</th><th class="n">Readiness</th></tr></thead><tbody>
   ${ks.map(k => { const v = S.sante[k]; return `<tr><td>${esc(fmtDL(k))}</td><td class="n">${v.sommeil_h ? hm(v.sommeil_h * 60) : ''}</td><td class="n">${v.sommeil_score ?? ''}</td><td class="n">${v.vfc ?? ''}</td><td class="n">${v.vfc_7j ?? ''}</td><td class="n">${v.fc_repos ?? ''}</td><td class="n">${v.stress ?? ''}</td><td class="n">${v.bb_max != null ? v.bb_min + '→' + v.bb_max : ''}</td><td class="n">${v.readiness ?? ''}</td></tr>`; }).join('')}</tbody></table></div>`;
}

/* ================= séances tapis : tableau minute par minute ================= */
// Jour du plan : tapis = {consigne, blocs:[{nom, min, pente, kmh, note}]}, une ligne par bloc (répétitions dépliées).
// L'app calcule les minutes cumulées, l'allure, la distance et le D+.
const numFR = v => { if (v == null || v === '') return null; const n = Number(String(v).replace(',', '.').replace(/\s/g, '')); return Number.isFinite(n) ? n : null; };
const allureTxt = kmh => { if (!kmh) return '–'; const s = Math.round(3600 / kmh); return `${Math.floor(s / 60)}'${pad(s % 60)}`; };
const minTxt = m => { const s = Math.round(m * 60); return s % 60 ? `${Math.floor(s / 60)}:${pad(s % 60)}` : String(s / 60); };
const dureeTxt = m => { const s = Math.round(m * 60); if (s < 60) return `${s} s`; const r = s % 60; return r ? `${Math.floor(s / 60)} min ${pad(r)}` : hm(s / 60); };
function tapisOf(d) {
  const t = d && d.tapis; if (!t) return null;
  const blocs = (Array.isArray(t) ? t : t.blocs || []).filter(b => b && numFR(b.min) > 0);
  return blocs.length ? {consigne: Array.isArray(t) ? '' : t.consigne || '', blocs} : null;
}
function tapisCalc(blocs) {
  const seen = {}, count = {};
  for (const b of blocs) count[b.nom || ''] = (count[b.nom || ''] || 0) + 1;
  let t = 0, km = 0, dp = 0;
  const rows = blocs.map(b => {
    const min = numFR(b.min) || 0, pente = numFR(b.pente) || 0, kmh = numFR(b.kmh), nom = b.nom || 'Bloc';
    seen[nom] = (seen[nom] || 0) + 1;
    const dist = kmh ? kmh * min / 60 : 0, r = {...b, min, pente, kmh, nom: count[b.nom || ''] > 1 && !/\d\s*$/.test(nom) ? `${nom} ${seen[nom]}` : nom, de: t, a: t + min, dist, dp: dist * pente * 10};
    t += min; km += dist; dp += r.dp; return r;
  });
  return {rows, min: t, km, dp};
}
function tapisHtml(T) {
  const c = tapisCalc(T.blocs), ps = c.rows.map(r => r.pente), useP = Math.max(...ps) > Math.min(...ps);
  const val = r => useP ? r.pente : r.kmh || 0, vs = c.rows.map(val), lo = Math.min(...vs), hi = Math.max(...vs);
  const W = 300, H = 34, bars = c.rows.map(r => { const h = hi > lo ? 8 + (val(r) - lo) / (hi - lo) * (H - 8) : H * .6, x = r.de / c.min * W, w = Math.max(r.min / c.min * W - 1, .6);
    return `<rect x="${x.toFixed(1)}" y="${(H - h).toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="1.5" fill="${r.kmh && r.kmh < 7.5 ? 'var(--lava)' : 'var(--ocean)'}"/>`; }).join('');
  const walk = c.rows.some(r => r.kmh && r.kmh < 7.5);
  return `<div class="tapis">
   <div class="row sp"><b>Tapis · ${hm(c.min)}</b><span class="small mut">${c.km ? fr(c.km, 1) + ' km' : ''}${c.dp >= 1 ? ` · ~${fr(c.dp)} m D+` : ''}</span></div>
   ${T.consigne ? `<div class="small" style="margin-top:2px">${esc(T.consigne)}</div>` : ''}
   <svg class="tprof" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">${bars}</svg>
   ${walk ? '<div class="small mut" style="margin:-2px 0 4px"><span class="dot" style="background:var(--ocean)"></span> course · <span class="dot" style="background:var(--lava)"></span> marche · hauteur = ' + (useP ? 'pente' : 'vitesse') + '</div>' : ''}
   <div class="scroll"><table class="tt"><thead><tr><th class="n">Min</th><th>Bloc</th><th class="n">Pente</th><th class="n">km/h</th><th class="n">Allure</th></tr></thead><tbody>
   ${c.rows.map(r => `<tr${r.kmh && r.kmh < 7.5 ? ' class="tw"' : r.pente > Math.min(...ps) ? ' class="tu"' : ''}><td class="n">${minTxt(r.de)}→${minTxt(r.a)}</td><td><b>${esc(r.nom)}</b><small>${dureeTxt(r.min)}${r.note ? ' · ' + esc(r.note) : ''}</small></td><td class="n">${fr(r.pente, r.pente % 1 ? 1 : 0)} %</td><td class="n">${r.kmh ? fr(r.kmh, 1) : '–'}</td><td class="n">${allureTxt(r.kmh)}</td></tr>`).join('')}
   </tbody><tfoot><tr><td class="n">${minTxt(c.min)}</td><td colspan="4">${hm(c.min)}${c.km ? ` · ${fr(c.km, 1)} km` : ''}${c.dp >= 1 ? ` · ~${fr(c.dp)} m D+` : ''}</td></tr></tfoot></table></div></div>`;
}

/* ================= monte-escalier : schéma des niveaux, mètres et étages ================= */
// Jour du plan : escalier = {titre, consigne, metres, blocs:[{nom, min | m, niveau, lest, note}]}, une ligne par bloc (répétitions dépliées) ;
// une liste de ces objets si le jour a plusieurs séances d'escalier (matin et soir).
// Un bloc se donne en minutes (min) ou en mètres (m) ; un bloc sans min ni m va jusqu'au total (metres).
// Si le total est atteint avant la fin des blocs, la séance s'arrête là (stop). niveau : nombre ou fourchette « 13-14 ».
// Vitesse verticale estimée (repères d'Amaury : niveau 12 ≈ 930 m/h, 13 ≈ 1 000 m/h, +70 m/h par niveau) ; 1 étage = 3,3 m.
const ETAGE_M = 3.3, etages = m => Math.round(m / ETAGE_M), escMh = n => 930 + 70 * (n - 12);
const nivNum = v => { if (typeof v === 'number') return v; const xs = String(v ?? '').match(/\d+(?:[.,]\d+)?/g); return xs ? xs.map(x => +x.replace(',', '.')).reduce((a, b) => a + b, 0) / xs.length : null; };
const nivTxt = v => String(v ?? '').replace(/\s*-\s*/, '–');
const mEt = m => `${fr(m)} m · ${fr(etages(m))} ét.`;
const half = t => Math.round(t * 2) / 2;
function escalierOf(d) { const e = d && d.escalier, L = (Array.isArray(e) ? e : e ? [e] : []).filter(x => x && Array.isArray(x.blocs) && x.blocs.length); return L.length ? L : null; }
function escalierCalc(E) {
  const total = numFR(E.metres) || 0, rows = [], isFill = x => numFR(x.min) == null && numFR(x.m) == null; let t = 0, m = 0, dropped = false;
  for (const [i, b] of E.blocs.entries()) {
    if (total && m >= total - 0.5) { dropped = E.blocs.slice(i).some(x => !isFill(x)); break; }
    const niv = nivNum(b.niveau) ?? 12, mh = escMh(niv);
    let min = numFR(b.min), dm = numFR(b.m), coupe = false;
    const fill = isFill(b);
    if (fill) dm = Math.max(total - m, 0);
    if (dm == null) dm = mh * min / 60;
    if (total && m + dm > total + 0.5) { dm = total - m; coupe = true; }
    if (dm <= 0 || (fill && dm < 5)) continue;
    min = dm / mh * 60;
    rows.push({...b, niv, mh, min, dm, de: t, a: t + min, m1: m + dm, lest: numFR(b.lest) || 0, coupe});
    t += min; m += dm;
  }
  const last = rows[rows.length - 1];
  if (last && total && Math.abs(m - total) < 5) { m = total; last.m1 = total; } // reliquat d'arrondi : on arrive au total
  return {rows, min: t, m, mAff: total ? m : Math.round(m / 10) * 10, total, stop: !!last && (last.coupe || dropped)};
}
let ESC_N = 0;
function escalierSvg(c) {
  const W = 320, H = 130, L = 20, R = 6, T = 28, B = 18, pw = W - L - R, ph = H - T - B, id = 'h' + (++ESC_N);
  const ns = c.rows.map(r => r.niv), lo = Math.floor(Math.min(...ns)) - 1, hi = Math.ceil(Math.max(...ns));
  const X = t => L + t / c.min * pw, Y = n => T + (hi - n) / (hi - lo) * ph, base = Y(lo);
  const grid = []; for (let n = lo + 1; n <= hi; n++) grid.push(`<line x1="${L}" x2="${W - R}" y1="${Y(n).toFixed(1)}" y2="${Y(n).toFixed(1)}" stroke="var(--line)" stroke-width=".6"/><text x="${L - 4}" y="${(Y(n) + 3).toFixed(1)}" text-anchor="end" font-size="8.5" fill="var(--mut)">${n}</text>`);
  let prev = null;
  const bars = c.rows.map(r => { const x = X(r.de), w = Math.max(X(r.a) - x - .8, .6), y = Y(r.niv), col = r.niv >= 13 ? 'var(--lava)' : 'var(--ocean)', lab = nivTxt(r.niveau ?? r.niv) + (r.lest ? ` · ${fr(r.lest)} kg` : '');
    const show = lab !== prev && w >= (r.lest ? 34 : 9); prev = lab;
    return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${(base - y).toFixed(1)}" rx="1.2" fill="${col}"/>${r.lest ? `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${(base - y).toFixed(1)}" fill="url(#${id})"/>` : ''}${show ? `<text x="${(x + w / 2).toFixed(1)}" y="${(y - 3).toFixed(1)}" text-anchor="middle" font-size="9" font-weight="600" fill="var(--ink)">${esc(lab)}</text>` : ''}`; }).join('');
  const st = c.min > 60 ? 15 : c.min > 30 ? 10 : 5, ticks = []; for (let t = 0; X(c.min) - X(t) >= 42; t += st) ticks.push(`<text x="${X(t).toFixed(1)}" y="${H - 5}" text-anchor="${t ? 'middle' : 'start'}" font-size="8.5" fill="var(--mut)">${t}</text>`);
  ticks.push(`<text x="${W - R}" y="${H - 5}" text-anchor="end" font-size="8.5" fill="var(--mut)">${fr(half(c.min), c.min % 1 && half(c.min) % 1 ? 1 : 0)} min</text>`);
  const end = `<line x1="${X(c.min).toFixed(1)}" x2="${X(c.min).toFixed(1)}" y1="14" y2="${base}" stroke="var(--ink)" stroke-width="1" stroke-dasharray="2 2"/><text x="${W - R}" y="10" text-anchor="end" font-size="9.5" font-weight="700" fill="var(--ink)">${c.stop ? 'stop à ' : c.total ? '' : '≈ '}${mEt(c.mAff)}</text>`;
  return `<svg class="escprof" viewBox="0 0 ${W} ${H}" role="img" aria-label="Schéma : niveau du monte-escalier en fonction du temps"><defs><pattern id="${id}" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="5" stroke="var(--bg)" stroke-width="2" opacity=".55"/></pattern></defs>${grid.join('')}<line x1="${L}" x2="${W - R}" y1="${base}" y2="${base}" stroke="var(--mut)" stroke-width=".8"/>${bars}${end}${ticks.join('')}</svg>`;
}
function escalierHtml(E, i, date) {
  const c = escalierCalc(E); if (!c.rows.length) return '';
  const lest = c.rows.some(r => r.lest);
  return `<div class="tapis esc">
   <div class="row sp"><b>${E.titre ? esc(E.titre) + ' · ' : ''}Monte-escalier · ≈ ${hm(c.min)}</b><span class="small"><b>${c.total ? '' : '≈ '}${fr(c.mAff)} m = ${fr(etages(c.mAff))} étages</b></span></div>
   ${E.consigne ? `<div class="small" style="margin-top:2px">${esc(E.consigne)}</div>` : ''}
   ${escalierSvg(c)}
   <div class="small mut" style="margin:-2px 0 4px"><span class="dot" style="background:var(--ocean)"></span> niveau ≤ 12 · <span class="dot" style="background:var(--lava)"></span> niveau ≥ 13${lest ? ' · rayé = lesté' : ''} · hauteur = niveau</div>
   <div class="scroll"><table class="tt"><thead><tr><th class="n">Min</th><th>Bloc</th><th class="n">Niv.</th><th class="n">Cumul</th></tr></thead><tbody>
   ${c.rows.map(r => `<tr${r.niv >= 13 ? ' class="tw"' : ''}><td class="n">${minTxt(half(r.de))}→${minTxt(half(r.a))}</td><td><b>${esc(r.nom || 'Bloc')}</b><small>${numFR(r.m) != null || r.coupe || (numFR(r.min) == null) ? `${mEt(r.dm)} · ≈ ${dureeTxt(half(r.min))}` : `${dureeTxt(r.min)} · ≈ ${mEt(r.dm)}`}${r.lest ? ` · <b>sac ${fr(r.lest)} kg</b>` : ''}${r.coupe ? ' · <b>stop</b>' : ''}${r.note ? ' · ' + esc(r.note) : ''}</small></td><td class="n">${esc(nivTxt(r.niveau ?? r.niv))}</td><td class="n nw">${fr(r.m1)} m<small>${fr(etages(r.m1))} ét.</small></td></tr>`).join('')}
   </tbody><tfoot><tr><td class="n">≈ ${minTxt(half(c.min))}</td><td colspan="3">${c.stop ? 'Stop à ' : c.total ? '' : '≈ '}${fr(c.mAff)} m = ${fr(etages(c.mAff))} étages${lest ? ` · dont ${fr(c.rows.filter(r => r.lest).reduce((s, r) => s + r.dm, 0))} m lestés` : ''}</td></tr></tfoot></table></div>
   <p class="small mut" style="margin:4px 2px 6px">Minutes et mètres estimés (niveau 12 ≈ 930 m/h, +70 m/h par niveau) ; 1 étage = 3,3 m. Sur la machine, fie-toi au compteur d'étages.</p></div>${date ? escStravaHtml(E, i, date) : ''}`;
}
// Strava d'une séance d'escalier : E.strava = {titre, description} facultatif ; sinon titre « Monte escalier »
// (convention d'Amaury) et description générée depuis les blocs, avec la ligne « D+ … m ».
function escStravaOf(E) {
  const s = E.strava || {}, c = escalierCalc(E), r = c.rows;
  let desc = s.description || '';
  if (!desc && r.length) {
    const L = [], m0 = r[0].min, niv = x => nivTxt(x.niveau ?? x.niv) + (x.lest ? ` (sac ${fr(x.lest)} kg)` : '');
    if (r.length >= 4 && r.slice(0, -1).every(x => Math.abs(x.min - m0) < 0.05)) L.push(`Niveaux, ${minQ(half(m0))} chacun : ${r.map(niv).join(' → ')}`);
    else { const parts = []; for (const x of r) { const q = parts[parts.length - 1]; if (q && niv(q) === niv(x)) q.min += x.min; else parts.push({...x}); } L.push(parts.map(x => `${minQ(half(x.min))} niv. ${niv(x)}`).join(' · ')); }
    L.push(`${c.total ? '' : '≈ '}${fr(etages(c.mAff))} étages · D+ ${fr(c.mAff)} m`);
    desc = L.join('\n');
  }
  return {titre: s.titre || 'Monte escalier', description: desc};
}
function escStravaHtml(E, i, date) {
  const s = escStravaOf(E);
  return `<div class="strava"><div class="row sp"><b>Pour Strava${E.titre ? ' · ' + esc(E.titre).toLowerCase() : ''} · escalier</b><span class="row"><button data-act="cpst" data-date="${date}" data-esc="${i}" data-v="t">Copier le titre</button><button data-act="cpst" data-date="${date}" data-esc="${i}" data-v="d"${s.description ? '' : ' disabled'}>Copier la description</button></span></div>
   <div style="margin-top:6px"><b>${esc(s.titre)}</b></div>${s.description ? `<pre class="small">${esc(s.description)}</pre>` : ''}</div>`;
}

/* ================= Strava : titre et description à copier ================= */
// Jour du plan : strava = {titre, description}, facultatif. Sans lui : titre = séance, description générée depuis le tableau tapis.
const minQ = m => { const s = Math.round(m * 60); return s % 60 ? `${Math.floor(s / 60)}'${pad(s % 60)}` : `${s / 60}'`; };
const numQ = n => fr(n, n % 1 ? 1 : 0);
const blocTxt = b => `${minQ(b.min)} ${b.kmh && b.kmh < 7.5 ? 'marche ' : ''}à ${numQ(b.pente)} % (${b.kmh ? numQ(b.kmh) + ' km/h' : '–'})`;
function motifTxt(bs) { // compresse les répétitions : « 3 × [a + b] », « 6 × a, récup b », ou paliers
  const eq = (a, b) => a.min === b.min && a.pente === b.pente && a.kmh === b.kmh, out = [];
  let i = 0;
  while (i < bs.length) {
    let best = null;
    for (let p = 1; p <= (bs.length - i) / 2; p++) {
      let k = 1;
      while (i + (k + 1) * p <= bs.length && bs.slice(i + k * p, i + (k + 1) * p).every((b, j) => eq(b, bs[i + j]))) k++;
      const tail = p === 2 && k >= 2 && i + k * p < bs.length && eq(bs[i + k * p], bs[i]) ? 1 : 0; // a, b, a, b, …, a
      if (k >= 2 && (!best || k * p + tail > best.len)) best = {p, k, tail, len: k * p + tail};
    }
    if (best) {
      const u = bs.slice(i, i + best.p);
      const cost = b => (b.kmh || 0) * (0.2 + 0.9 * b.pente / 100), rec = best.p > 1 && cost(u[1]) < cost(u[0]) * 0.85;
      out.push(best.tail ? `${best.k + 1} × ${blocTxt(u[0])}, ${rec ? 'récup' : 'en alternance avec'} ${blocTxt(u[1])}` : `${best.k} × ${best.p > 1 ? `[${u.map(blocTxt).join(' + ')}]` : blocTxt(u[0])}`);
      i += best.len;
    } else { out.push(blocTxt(bs[i])); i++; }
  }
  const b0 = bs[0], same = k => bs.every(b => b.min === b0.min && b[k] === b0[k]);
  if (out.length === bs.length && bs.length > 2 && same('pente')) return `${bs.length} paliers de ${minQ(b0.min)} à ${numQ(b0.pente)} % : ${bs.map(b => numQ(b.kmh)).join(' → ')} km/h`;
  if (out.length === bs.length && bs.length > 2 && same('kmh')) return `${bs.length} paliers de ${minQ(b0.min)} à ${numQ(b0.kmh)} km/h : ${bs.map(b => numQ(b.pente)).join(' → ')} %`;
  return out.join(', ');
}
function stravaOf(d) {
  const s = (d && d.strava) || {}, tp = tapisOf(d);
  if (!s.titre && !s.description && !tp) return null;
  let desc = s.description || '';
  if (!desc && tp) {
    const c = tapisCalc(tp.blocs), r = c.rows, L = [];
    let i = 0, j = r.length;
    while (i < j && /^(échauffement|activation)/i.test(r[i].nom)) i++;
    while (j > i && /^retour au calme/i.test(r[j - 1].nom)) j--;
    const part = (rs, lab) => { if (!rs.length) return;
      const u = v => [...new Set(v)].join(' puis ');
      L.push(`${minQ(rs.reduce((t, x) => t + x.min, 0))} ${lab} à ${u(rs.map(x => numQ(x.pente) + ' %'))} (${u(rs.map(x => numQ(x.kmh) + ' km/h'))})`); };
    part(r.slice(0, i), "d'échauffement");
    const c0 = (tp.consigne || '').split(/ : |\. |;/)[0].replace(/\.$/, '');
    if (j > i) L.push(motifTxt(r.slice(i, j)) + (c0 && c0.length <= 40 ? `, ${c0.replace(/^[A-ZÉ](?=[a-zé])/, x => x.toLowerCase())}` : ''));
    part(r.slice(j), 'de retour au calme');
    L.push(`≈ ${fr(c.km, 1)} km · ≈ ${fr(c.dp)} m D+ au tapis`);
    desc = L.join('\n');
  }
  return {titre: s.titre || d.title, description: desc};
}
function stravaHtml(d) {
  const s = stravaOf(d); if (!s) return '';
  return `<div class="strava"><div class="row sp"><b>Pour Strava${escalierOf(d) && tapisOf(d) ? ' · tapis' : ''}</b><span class="row"><button data-act="cpst" data-date="${d.date}" data-v="t">Copier le titre</button><button data-act="cpst" data-date="${d.date}" data-v="d"${s.description ? '' : ' disabled'}>Copier la description</button></span></div>
   <div style="margin-top:6px"><b>${esc(s.titre)}</b></div>${s.description ? `<pre class="small">${esc(s.description)}</pre>` : ''}</div>`;
}
const copier = (txt, ok) => (navigator.clipboard && window.isSecureContext ? navigator.clipboard.writeText(txt) : Promise.reject())
  .then(() => toast(ok), () => toast('Copie impossible ici : sélectionne le texte à la main'));

/* ================= Renfo du jour : liste lisible ================= */
// d.muscu = texte (exercices séparés par « · » ou « ; ») ou objet {titre?, intro?, exos[{nom, series?, charge?, note?}], strava?{titre, description}}.
function topSplit(s, seps) { // coupe hors parenthèses
  const out = []; let dep = 0, cur = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '(') dep++; else if (c === ')') dep = Math.max(0, dep - 1);
    const sp = !dep && seps.find(x => s.startsWith(x, i));
    if (sp) { out.push(cur); cur = ''; i += sp.length - 1; continue; }
    cur += c;
  }
  out.push(cur);
  return out.map(x => x.trim()).filter(Boolean);
}
function topIdx(s, re) { // 1re position hors parenthèses où re (ancrée par ^) correspond
  let dep = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '(') dep++; else if (c === ')') dep = Math.max(0, dep - 1);
    if (!dep && re.test(s.slice(i))) return i;
  }
  return -1;
}
const capF = s => s ? s[0].toUpperCase() + s.slice(1) : s;
function renfoItem(t) {
  t = t.replace(/[.;,]\s*$/, '').trim();
  let nom = t, reste = '', sous = null;
  const c = topIdx(t, /^ : /);
  if (c > 0) { nom = t.slice(0, c); reste = t.slice(c + 3); }
  else { const k = topIdx(t, /^\d+(?:[,.]\d+)?\s*×/); if (k > 0) { nom = t.slice(0, k); reste = t.slice(k); } }
  nom = nom.trim().replace(/,$/, '');
  const m = nom.match(/^([^(]*?)\s*\((.*)\)$/);   // « début de séance (a · b · c) » → sous-liste
  if (m && m[2].includes(' · ')) { nom = m[1]; sous = topSplit(m[2], [' · ']).map(capF); }
  let e = topIdx(reste, /^( \(|, )/);
  if (e > 0 && !/\d/.test(reste.slice(0, e))) e = -1;   // liste sans chiffres (« tractions, rowing ») : on garde tout
  const main = e > 0 ? reste.slice(0, e) : reste, extra = e > 0 ? reste.slice(e).replace(/^, /, '').trim() : '';
  return {nom: capF(nom), main: main.trim(), extra, sous};
}
function renfoParse(txt) {
  const seg = topSplit(String(txt || ''), [' · ', ' ; ']);
  let intro = '';
  if (seg.length) {
    const c = topIdx(seg[0], /^ : /), avant = c > 0 ? seg[0].slice(0, c) : '';
    if (c > 0 && (avant.length > 60 || /\. /.test(avant))) { intro = avant.trim(); seg[0] = seg[0].slice(c + 3); }
  }
  return {intro, items: seg.map(renfoItem).filter(x => x.nom)};
}
function renfoHtml(m) {
  if (!m) return '';
  if (typeof m === 'object') {
    const L = (m.exos || []).map(x => `<li><b>${esc(x.nom)}</b>${x.series || x.charge ? ' · ' + esc([x.series, x.charge].filter(Boolean).join(' · ')) : ''}${x.note ? `<br><span class="small mut">${esc(x.note)}</span>` : ''}</li>`);
    return `${m.intro ? `<p class="small mut" style="margin:4px 0">${esc(m.intro)}</p>` : ''}<ul class="renfo">${L.join('')}</ul>`;
  }
  const {intro, items} = renfoParse(m);
  return `${intro ? `<p class="small mut" style="margin:4px 0">${esc(intro)}</p>` : ''}<ul class="renfo">${items.map(x => `<li><b>${esc(x.nom)}</b>${x.main ? ' · ' + esc(x.main) : ''}${x.sous ? `<ul>${x.sous.map(y => `<li>${esc(y)}</li>`).join('')}</ul>` : ''}${x.extra ? `<br><span class="small mut">${esc(capF(x.extra))}</span>` : ''}</li>`).join('')}</ul>`;
}
function muscuStravaOf(d) {
  const m = d && d.muscu; if (!m) return null;
  if (typeof m === 'object') {
    const s = m.strava || {};
    const desc = s.description || (m.exos || []).filter(x => x.series || x.charge).map(x => [x.nom, x.series, x.charge].filter(Boolean).join(' ')).join('\n');
    return {titre: s.titre || m.titre || 'Muscu', description: desc};
  }
  const cut = t => { const i = topIdx(t, /^(, | \()/); return i > 0 ? t.slice(0, i) : t; };
  const L = renfoParse(m).items.map(x => `${x.nom} ${cut(x.main)}`.trim()).filter(l => /×/.test(l));
  if (L.filter(l => /kg/.test(l)).length < 2) return null;   // séances chargées seulement (pas l'isométrie ni les circuits)
  return {titre: /^\W*(le soir, )?(séance lourde|muscu a)/i.test(m) ? 'Muscu lourde' : 'Renfo', description: L.join('\n')};
}
function muscuStravaHtml(d) {
  const s = muscuStravaOf(d); if (!s) return '';
  return `<div class="strava"><div class="row sp"><b>Pour Strava · muscu</b><span class="row"><button data-act="cpst" data-date="${d.date}" data-mu="1" data-v="t">Copier le titre</button><button data-act="cpst" data-date="${d.date}" data-mu="1" data-v="d"${s.description ? '' : ' disabled'}>Copier la description</button></span></div>
   <div style="margin-top:6px"><b>${esc(s.titre)}</b></div>${s.description ? `<pre class="small">${esc(s.description)}</pre>` : ''}</div>`;
}

/* ================= vues ================= */
function dayHtml(d) {
  const st = dayStatus(d.date), T = today(), tp = tapisOf(d), es = escalierOf(d);
  const a = actsOn(d.date).filter(x => RUN.has(x.type) || x.type === 'cycling'), past = d.date <= T, pd = parseD(d.date);
  const chip = st.statut ? `<span class="chip ${st.statut}">${st.statut === 'fait' ? '✓ ' : ''}${DAY_ST[st.statut]}</span>` : '';
  const gar = a.map(x => `<span class="chip garmin" title="${esc(x.name)}">Garmin : ${fr(x.km,1)} km · ${hm(x.min)}${x.dplus > 20 ? ' · ' + fr(x.dplus) + ' m' : ''}</span>`).join(' ');
  return `<div class="day${d.date === T ? ' today' : ''}">
   <div class="d">${esc(d.day)}<small>${pd.getDate()} ${MOIS[pd.getMonth()]}</small></div>
   <div><div class="t">${esc(d.title)}${d.key ? ' <span class="chip">séance clé</span>' : ''}</div>
    <div class="k">${esc(KIND_FR[d.kind] || d.kind)}${d.km ? ` · ${fr(d.km)} km prévus` : ''}</div>
    <div class="row" style="margin-top:4px">${chip} ${gar}</div>
    ${st.note ? `<div class="small" style="margin-top:4px"><b>Note :</b> ${esc(st.note)}</div>` : ''}
   </div>
   ${d.detail || d.muscu || tp || es || d.strava ? `<details class="det"${(tp || es) && d.date === T ? ' open' : ''}><summary>Détail de la séance${tp ? ' · tableau tapis' : ''}${es ? ' · schéma escalier' : ''}${d.muscu ? ' · renfo' : ''}</summary>${tp ? tapisHtml(tp) : ''}${stravaHtml(d)}${es ? es.map((E, i) => escalierHtml(E, i, d.date)).join('') : ''}${d.detail ? `<p style="margin:6px 0">${esc(d.detail)}</p>` : ''}${d.muscu ? `<div style="margin:10px 0 6px"><b>Renfo</b>${renfoHtml(d.muscu)}${muscuStravaHtml(d)}<p style="margin:6px 0"><a href="#renfo">Séances types et charges</a></p></div>` : ''}</details>` : ''}
   <div class="acts">${d.kind !== 'repos' || a.length ? `<div class="seg" role="group" aria-label="Statut">${Object.keys(DAY_ST).map(s => `<button data-act="st" data-date="${d.date}" data-v="${s}" class="${st.statut === s ? 'on' : ''}">${DAY_ST[s]}</button>`).join('')}</div>` : ''}
    ${past && !st.statut && a.length && d.kind !== 'repos' ? '<span class="small mut">activité détectée</span>' : ''}
    <button data-act="editday" data-date="${d.date}" style="min-height:36px;font-size:14px">Modifier</button></div></div>`;
}

function vAccueil() {
  const T = today(), w = curWeek(), td = w.days.find(d => d.date === T);
  const next = races().find(r => r.date >= T), pj = S.projets.filter(p => p.statut === 'en_cours');
  const nb = s => S.traces.filter(t => trStatus(t) === s).length;
  const l28 = S.acts.filter(a => a.date > addD(T, -28) && RUN.has(a.type));
  const big = 'style="font-size:30px"';
  return `<div class="grid2"><div>
   <h2>${td ? esc(td.title) : 'Semaine en cours'}</h2>
   <p class="mut" style="margin:6px 0 0">${esc(w.them)}</p>
   <div class="days">${w.days.map(dayHtml).join('')}</div>
   <p class="note">Tes sorties Garmin s'affichent sur le bon jour ; « Fait » confirme la séance.</p>
  </div><div class="stack">
   ${santeCard()}
   ${next ? `<div class="card"><div class="mut small">Prochaine course</div><h3 style="margin:4px 0">${esc(next.nom)}</h3><div class="row"><span class="num" ${big}>J-${diffD(T, next.date)}</span><span class="mut">${esc(fmtDL(next.date))} · ${fr(next.km)} km${next.dplus ? ' · ' + fr(next.dplus) + ' m D+' : ''}</span></div><a href="#courses">Toutes les courses</a></div>` : ''}
   <div class="card"><div class="mut small">28 derniers jours (course à pied)</div><div class="row" style="gap:22px;margin-top:6px"><span class="num" ${big}>${fr(l28.reduce((s, a) => s + a.km, 0))} km</span><span class="num" ${big}>${fr(l28.reduce((s, a) => s + a.dplus, 0))} m D+</span><span><span class="num" ${big}>${l28.length}</span> <span class="mut">sorties</span></span></div><a href="#activites">Toutes les activités</a></div>
   <div class="card"><div class="mut small">Priorités de la semaine</div><ul class="prio">${(w.prio || []).slice(0, 3).map(p => `<li>${esc(p)}</li>`).join('')}</ul></div>
   <div class="card"><div class="row sp"><div class="mut small">Projets en cours</div><a href="#projets" class="small">Tout piloter</a></div>${pj.length ? pj.map(p => `<div style="margin-top:10px"><b>${esc(p.nom)}</b><div class="small mut">→ ${esc(p.prochaine || '')}</div></div>`).join('') : '<p class="mut small">Aucun projet en cours.</p>'}</div>
   <div class="card"><div class="mut small">Traces</div><div class="row" style="gap:18px;margin-top:6px"><span><span class="num" style="font-size:28px">${nb('a_explorer')}</span> à explorer</span><span><span class="num" style="font-size:28px">${nb('validee')}</span> validées</span><span><span class="num" style="font-size:28px">${nb('courue')}</span> courues</span></div><a href="#traces">Trier les traces</a></div>
  </div></div>`;
}

function vPlanning() {
  const w = S.weeks.find(x => x.mon === UI.week) || curWeek(); UI.week = w.mon;
  const i = S.weeks.indexOf(w), dn = weekDone(w.mon), sn = S.suivi.semaines[w.mon] || {};
  return `<div class="row sp"><h2>Semaine du ${esc(fmtD(w.mon))}</h2>
   <div class="row"><button data-act="wk" data-v="-1" ${i ? '' : 'disabled'} aria-label="Semaine précédente">←</button>
   <select id="wkSel" aria-label="Choisir une semaine" style="width:auto">${S.weeks.map(x => `<option value="${x.mon}" ${x.mon === w.mon ? 'selected' : ''}>${esc(fmtD(x.mon))} · ${esc(x.bloc)} · ${esc(x.type)}</option>`).join('')}</select>
   <button data-act="wk" data-v="1" ${i < S.weeks.length - 1 ? '' : 'disabled'} aria-label="Semaine suivante">→</button><button data-act="wk" data-v="0">Cette semaine</button></div></div>
   <div class="wk"><span><b>${esc(w.bloc)}</b> · ${esc(w.type)}</span><span>Prévu <b>${fr(weekPlanKm(w))} km</b> · ${fr(w.dp)} m D+ · ${fr(w.h, 1)} h</span><span>Fait <b>${fr(dn.km)} km</b> · ${fr(dn.dp)} m D+ · ${hm(dn.min)}</span><span>Week-end : ${esc(w.we)}</span></div>
   <p style="margin:0 0 6px">${esc(w.them)}</p>
   <details class="card" style="margin:12px 0"><summary><b>Renfo et priorités</b></summary>${renfoHtml(w.muscu)}<p><a href="#renfo">Séances types et charges</a></p><ul class="prio">${(w.prio || []).map(p => `<li>${esc(p)}</li>`).join('')}</ul></details>
   <div class="days">${w.days.map(dayHtml).join('')}</div>
   <label class="f" style="margin-top:16px">Note de la semaine (ressenti, tendon, sommeil…)<textarea id="wkNote" placeholder="Ex. test du matin 1/10, bonnes jambes samedi">${esc(sn.note || '')}</textarea></label>
   <div class="row" style="margin-top:6px"><button data-act="savewk" data-week="${w.mon}">Enregistrer la note</button></div>
   <h3 style="margin-top:30px">Toute la saison, km par semaine</h3>${seasonChart('chPlan', 'km')}
   <p class="note">Clique une semaine pour l'ouvrir.</p>`;
}

/* ================= renfo : fiches d'exercices illustrées ================= */
const safeSvg = s => /^\s*<svg[\s>]/i.test(s || '') ? String(s).replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '').replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '').replace(/(href)\s*=\s*("|')\s*javascript:[^"']*\2/gi, '') : '';
function vRenfo() {
  const M = S.muscu || {}, G = M.seances || [], ex = M.exercices || [];
  if (!G.length && !ex.length) return `<h2>Renfo</h2><div class="empty">Rien pour l'instant : ajoute tes séances dans data/muscu/exercices.json.</div>`;
  const fiche = new Set(ex.map(e => e.id));
  const row = (k, v) => v ? `<tr><th style="text-align:left;vertical-align:top;padding-right:12px">${k}</th><td>${esc(v)}</td></tr>` : '';
  const list = (t, L) => (L || []).length ? `<p class="small" style="margin:10px 0 0"><b>${t}</b></p><ul class="prio">${L.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '';
  const nom = i => i.exo && fiche.has(i.exo) ? `<a data-act="exo" data-v="${esc(i.exo)}" style="cursor:pointer">${esc(i.nom)}</a>` : esc(i.nom);
  const suiv = i => { if (!i.suivi) return ''; const L = chgOf(i.suivi), l = L[L.length - 1]; return `<button class="chgb" data-act="chg" data-v="${esc(i.suivi)}" aria-label="Noter la charge : ${esc(i.nom)}">${l ? `<b>${esc(chgTxt(l))}</b> <span class="mut">${esc(chgDate(l.date))}</span>` : '+ Noter'}</button>`; };
  const table = g => { const I = g.items || [], c = I.some(i => i.charge), t = I.some(i => i.suivi); return I.length ? `<div class="scroll"><table class="small"><thead><tr><th>Exercice</th><th>Séries</th>${c ? '<th>Charge repère</th>' : ''}${t ? '<th>Suivi</th>' : ''}</tr></thead><tbody>${I.map(i => `<tr><td>${nom(i)}</td><td>${esc(i.series || '')}</td>${c ? `<td>${esc(i.charge || '')}</td>` : ''}${t ? `<td>${suiv(i)}</td>` : ''}</tr>`).join('')}</tbody></table></div>` : ''; };
  const card = e => `<details class="card exo" id="exo-${esc(e.id)}"><summary><b>${esc(e.nom)}</b><br><span class="small mut">${esc(e.series || '')}</span></summary>
    ${e.schema ? `<div class="exofig">${safeSvg(e.schema)}</div>` : ''}
    <div class="scroll"><table class="small"><tbody>${row('Muscles', e.muscles)}${row('Séries', e.series)}${row('Vue du schéma', e.vue)}${row('Regard', e.regard)}</tbody></table></div>
    ${list('Consignes', e.consignes)}${list('À éviter', e.erreurs)}
    ${e.pourquoi ? `<p class="small" style="margin:10px 0 0">${esc(e.pourquoi)}</p>` : ''}${e.source ? `<p class="small mut" style="margin:6px 0 0">Source : ${esc(e.source)}</p>` : ''}</details>`;
  return `<h2>Renfo</h2>${M.intro ? `<p style="margin:6px 0 0">${esc(M.intro)}</p>` : ''}
   ${G.map(g => `<div class="card" style="margin-top:16px"><h3 style="margin:0">${esc(g.nom)}</h3>${g.detail ? `<p class="small mut" style="margin:4px 0 10px">${esc(g.detail)}</p>` : ''}${table(g)}</div>`).join('')}
   ${ex.length ? `<h3 style="margin-top:26px">Fiches illustrées</h3><div class="stack">${ex.map(card).join('')}</div>` : ''}
   ${M.maj ? `<p class="note">Mis à jour le ${esc(fmtD(M.maj))}.</p>` : ''}`;
}

/* ================= renfo : suivi des charges ================= */
const chgOf = exo => ((S.charges || {}).saisies || []).filter(s => s && s.exo === exo).sort((a, b) => a.date !== b.date ? (a.date < b.date ? -1 : 1) : (String(a.id) < String(b.id) ? -1 : 1));
const chgNom = exo => { const M = S.muscu || {}; for (const g of M.seances || []) for (const i of g.items || []) if (i.suivi === exo) return i.nom; const e = (M.exercices || []).find(x => x.id === exo); return e ? e.nom : exo; };
const kgFr = k => fr(k, Number.isInteger(k) ? 0 : Number.isInteger(Math.round(k * 1000) / 100) ? 1 : 2);
const chgTenue = exo => ((S.muscu || {}).seances || []).some(g => (g.items || []).some(i => i.suivi === exo && i.mesure === 'tenue'));   // exercice en maintien : durée tenue au lieu des reps
const chgVol = s => s.tenue_s != null ? s.tenue_s + ' s' : (s.reps ?? '');
const chgTxt = s => { const v = chgVol(s); return `${kgFr(s.kg)} kg${v !== '' ? ' × ' + v : ''}`; };
const chgDate = d => fmtD(d) + (d.slice(0, 4) !== today().slice(0, 4) ? ' ' + d.slice(0, 4) : '');
function chgChart(L) {
  const W = 340, H = 130, pl = 42, pr = 10, pt = 12, pb = 22;
  const t = s => parseD(s.date).getTime(), t0 = t(L[0]), t1 = t(L[L.length - 1]);
  const ks = L.map(s => s.kg), k0 = Math.min(...ks), k1 = Math.max(...ks), m = (k1 - k0) * 0.15 || 2.5, lo = k0 - m, hi = k1 + m;
  const fx = s => pl + (t1 > t0 ? (t(s) - t0) / (t1 - t0) : 0.5) * (W - pl - pr), fy = k => pt + (1 - (k - lo) / (hi - lo)) * (H - pt - pb);
  const d = L.map((s, i) => (i ? 'L' : 'M') + fx(s).toFixed(1) + ' ' + fy(s.kg).toFixed(1)).join('');
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Charge notée à chaque séance" style="display:block;width:100%;max-width:560px;height:auto">
   <line x1="${pl}" y1="${H - pb}" x2="${W - pr}" y2="${H - pb}" stroke="var(--line)"/>
   <text x="${pl - 6}" y="${fy(k1) + 4}" text-anchor="end" font-size="11" fill="var(--mut)">${kgFr(k1)}</text>${k1 !== k0 ? `<text x="${pl - 6}" y="${fy(k0) + 4}" text-anchor="end" font-size="11" fill="var(--mut)">${kgFr(k0)}</text>` : ''}
   <path d="${d}" fill="none" stroke="var(--lava)" stroke-width="2" stroke-linejoin="round"/>${L.map(s => `<circle cx="${fx(s).toFixed(1)}" cy="${fy(s.kg).toFixed(1)}" r="3.5" fill="var(--lava)"/>`).join('')}
   <text x="${pl}" y="${H - 6}" font-size="11" fill="var(--mut)">${esc(chgDate(L[0].date))}</text><text x="${W - pr}" y="${H - 6}" text-anchor="end" font-size="11" fill="var(--mut)">${esc(chgDate(L[L.length - 1].date))}</text></svg>`;
}
function openCharge(exo) {
  const L = chgOf(exo), last = L[L.length - 1] || {}, reg = ((S.charges || {}).reglages || {})[exo] || '', ten = chgTenue(exo);
  const v = x => x == null ? '' : esc(String(x).replace('.', ','));
  const first = L[0], diff = first && last.kg != null && L.length > 1 ? last.kg - first.kg : null;
  $('#dlgBody').innerHTML = `<div class="row sp"><h3>${esc(chgNom(exo))}</h3><button data-act="close">Fermer</button></div>
   <p class="small mut" style="margin:0">Note le chiffre affiché (pile ou disques). À la poulie, ce n'est pas la charge réelle à la cheville : compare-toi à toi-même, sur la même poulie et avec le même réglage.</p>
   <label class="f">Réglage repère<input id="cgReg" value="${esc(reg)}" placeholder="Ex. poulie de droite, sangle à la cheville, 1 pas de la machine"></label>
   <div class="f2"><label class="f">Date<input type="date" id="cgDate" value="${today()}"></label><label class="f">Kg<input id="cgKg" inputmode="decimal" value="${v(last.kg)}"></label>
   <label class="f">Séries<input id="cgSer" inputmode="numeric" value="${v(last.series)}"></label><label class="f">${ten ? 'Tenue par série (s)' : 'Reps (par série, par jambe)'}<input id="cgRep" inputmode="numeric" value="${v(ten ? last.tenue_s : last.reps)}"></label></div>
   <label class="f">Note<input id="cgNote" placeholder="Reps en réserve, sensations, douleur /10"></label>
   <div class="row"><button class="pri" data-act="savechg" data-v="${esc(exo)}">Enregistrer</button></div>
   ${L.length ? `<h3 style="margin:6px 0 0">Progression${diff != null ? ` <span class="small mut">${diff > 0 ? '+' : ''}${kgFr(diff)} kg depuis le ${esc(chgDate(first.date))}</span>` : ''}</h3>${L.length > 1 ? chgChart(L) : ''}
   <div class="scroll"><table class="small"><thead><tr><th>Date</th><th class="n">Kg</th><th>Séries × ${ten ? 'tenue' : 'reps'}</th><th>Note</th><th></th></tr></thead><tbody>${[...L].reverse().map(s => `<tr><td>${esc(chgDate(s.date))}</td><td class="n">${kgFr(s.kg)}</td><td>${s.series ? esc(s.series) + ' × ' : ''}${esc(chgVol(s))}</td><td>${esc(s.note || '')}</td><td><button data-act="delchg" data-id="${esc(s.id)}" data-v="${esc(exo)}" aria-label="Supprimer la saisie" style="min-height:32px;padding:2px 10px">✕</button></td></tr>`).join('')}</tbody></table></div>` : '<p class="small mut" style="margin:0">Aucune saisie pour l\'instant.</p>'}`;
  if (!$('#dlg').open) $('#dlg').showModal();
}
function saveCharge(exo) {
  const kg = numFR($('#cgKg').value), date = $('#cgDate').value || today();
  if (kg == null || kg < 0) { toast('Indique la charge en kg'); return; }
  const ser = numFR($('#cgSer').value), rv = $('#cgRep').value.trim(), rep = numFR(rv) ?? (rv || null), note = $('#cgNote').value.trim(), reg = $('#cgReg').value.trim();
  const s = {id: `${date}_${exo}_${Date.now().toString(36)}`, date, exo, kg};
  if (ser) s.series = ser; if (note) s.note = note;
  if (chgTenue(exo)) { const ts = numFR(rv); if (ts != null) s.tenue_s = ts; else if (rv) s.note = [rv, note].filter(Boolean).join(' · '); }
  else if (rep != null) s.reps = rep;
  const ops = [{p:['saisies', {k:'id', v:s.id}], v:s}];
  if (reg !== (((S.charges || {}).reglages || {})[exo] || '')) ops.push({p:['reglages', exo], v: reg || undefined});
  edit(CHG, ops, `${chgNom(exo)} : ${chgTxt(s)}${s.series ? ` (${s.series} séries)` : ''}, ${fmtD(date)}`);
  if (CFG.mode === 'local') return;   // edit() a déjà prévenu : rien n'est enregistré
  $('#dlg').close(); toast(`Noté : ${chgTxt(s)}`);
}

function vActivites() {
  const T = today(), A = S.acts, sum = (arr, f) => arr.reduce((s, a) => s + f(a), 0);
  const w28 = A.filter(a => a.date > addD(T, -28)), r7 = A.filter(a => a.date > addD(T, -7) && RUN.has(a.type)), r28 = w28.filter(a => RUN.has(a.type));
  const f = UI.actType, list = A.filter(a => f === 'all' || (f === 'run' ? RUN.has(a.type) : !RUN.has(a.type)));
  const first = A.length ? A[A.length-1].date : null;
  return `<h2>Ce que tu as fait</h2>
   <div class="kpis"><div class="kpi"><div class="num">${fr(sum(r7, a => a.km))} km</div><div class="l">course à pied, 7 jours</div></div>
   <div class="kpi"><div class="num">${fr(sum(r28, a => a.km) / 4)} km</div><div class="l">moyenne hebdo, 28 jours</div></div>
   <div class="kpi"><div class="num">${fr(sum(r28, a => a.dplus))} m</div><div class="l">D+, 28 jours</div></div>
   <div class="kpi"><div class="num">${hm(sum(w28.filter(a => !RUN.has(a.type)), a => a.min))}</div><div class="l">vélo, Hyrox, tennis · 28 jours</div></div></div>
   <h3>Km par semaine, prévu et fait</h3>${seasonChart('chAct', 'km')}
   <h3 style="margin-top:22px">D+ par semaine</h3>${seasonChart('chActDp', 'dp')}
   ${santeTable()}
   <div class="row sp" style="margin-top:26px"><h3>Journal</h3><div class="seg">${[['run','Course à pied'],['other','Autres sports'],['all','Tout']].map(([k, l]) => `<button data-act="atype" data-v="${k}" class="${f === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>
   <div class="scroll"><table><thead><tr><th>Date</th><th>Activité</th><th>Type</th><th class="n">Km</th><th class="n">Durée</th><th class="n">D+</th><th class="n">FC</th><th class="n">Allure</th></tr></thead><tbody>
   ${list.slice(0, UI.actN).map(a => `<tr><td>${esc(fmtDL(a.date))}</td><td>${esc(a.name)}</td><td>${esc(TYPE_FR[a.type] || a.type)}</td><td class="n">${a.km ? fr(a.km, 1) : ''}</td><td class="n">${hm(a.min)}</td><td class="n">${a.dplus ? fr(a.dplus) : ''}</td><td class="n">${a.hr || ''}</td><td class="n">${RUN.has(a.type) && a.km ? (s => `${Math.floor(s/60)}'${pad(s%60)}`)(Math.round(a.min * 60 / a.km)) : ''}</td></tr>`).join('')}</tbody></table></div>
   ${list.length > UI.actN ? `<div class="row" style="margin-top:10px"><button data-act="more">Voir plus (${list.length - UI.actN})</button></div>` : ''}
   <p class="note">${A.length} activités Garmin${first ? ' depuis le ' + esc(fmtD(first)) + ' ' + first.slice(0,4) : ''}. La synchro quotidienne passe par GitHub (voir Réglages).</p>`;
}

function vTraces() {
  const GO = ['Paris','Ventoux','Courses 2027','Lille'];
  const groups = ['Tous', ...GO.filter(g => S.traces.some(t => t.groupe === g)), ...[...new Set(S.traces.map(t => t.groupe))].filter(g => !GO.includes(g))];
  const L = S.traces.filter(t => (UI.trGroup === 'Tous' || t.groupe === UI.trGroup) && (UI.trSt === 'tous' || trStatus(t) === UI.trSt) && (!UI.trQ || (t.nom + ' ' + (t.zone || '')).toLowerCase().includes(UI.trQ.toLowerCase())))
    .sort((a, b) => (GO.indexOf(a.groupe) - GO.indexOf(b.groupe)) || ((S.geo[b.id] ? 1 : 0) - (S.geo[a.id] ? 1 : 0)));
  const cnt = s => S.traces.filter(t => (UI.trGroup === 'Tous' || t.groupe === UI.trGroup) && trStatus(t) === s).length;
  const intro = S.infos.intro[UI.trGroup], aSav = S.infos.a_savoir[UI.trGroup];
  return `<h2>Traces</h2>
   <p class="mut" style="margin:6px 0 12px">Ouvre une trace pour la valider, la marquer courue, l'écarter ou télécharger son GPX.</p>
   <div class="row" style="gap:10px"><div class="seg">${groups.map(g => `<button data-act="trg" data-v="${esc(g)}" class="${UI.trGroup === g ? 'on' : ''}">${esc(g)}</button>`).join('')}</div>
   <select id="trSt" aria-label="Filtrer par statut" style="width:auto"><option value="tous">Tous les statuts</option>${Object.entries(TR_ST).map(([k, l]) => `<option value="${k}" ${UI.trSt === k ? 'selected' : ''}>${l} (${cnt(k)})</option>`).join('')}</select>
   <input id="trQ" type="search" placeholder="Chercher (forêt, ville…)" value="${esc(UI.trQ)}" aria-label="Chercher une trace" style="width:auto;flex:1 1 200px"></div>
   ${intro ? `<p class="small mut" style="margin:12px 0 0">${esc(intro)}</p>` : ''}
   ${L.length ? `<div class="tgrid">${L.map(t => { const st = trStatus(t), g = S.geo[t.id] || {}, km = t.km || g.km, dp = t.dplus || g.dplus; return `<button class="tcard" data-act="trace" data-id="${esc(t.id)}"><div class="map" data-map="${esc(t.id)}"><svg></svg></div>
     <div class="nm">${esc(t.nom)}</div><div class="small mut">${esc(t.zone || '')}</div>
     <div class="small">${km ? fr(km, 1) + ' km' : ''}${dp ? ' · ' + fr(dp) + ' m D+' : ''}${km && dp ? ' · ' + fr(dp / km) + ' m/km' : ''}${t.dplus_par_montee ? fr(t.dplus_par_montee) + ' m par montée' : ''}</div>
     <div class="row"><span class="chip ${st}">${TR_ST[st]}</span>${t.ferme ? '<span class="chip">fermé</span>' : ''}${t.courue_le ? `<span class="chip">${esc(fmtD(t.courue_le))}</span>` : ''}</div></button>`; }).join('')}</div>` : '<div class="empty" style="margin-top:16px">Aucune trace pour ces filtres.</div>'}
   ${aSav ? `<div class="card" style="margin-top:20px"><b>À savoir</b><ul class="prio">${aSav.map(x => `<li>${esc(x.replace(/\*\*/g, ''))}</li>`).join('')}</ul></div>` : ''}`;
}
function drawTraceMaps() { document.querySelectorAll('[data-map]').forEach(el => drawInto(el, (W, H) => mapSvg(S.geo[el.dataset.map], W, H))); }

function openTrace(id) {
  const t = S.traces.find(x => x.id === id); if (!t) return;
  const g = S.geo[id] || {}, st = trStatus(t), km = t.km || g.km, dp = t.dplus || g.dplus;
  $('#dlgBody').innerHTML = `<div class="row sp"><h3>${esc(t.nom)}</h3><button data-act="close">Fermer</button></div>
   <div class="small mut">${esc(t.groupe)} · ${esc(t.zone || '')}${t.trajet_min ? ` · ${t.trajet_min[0]}-${t.trajet_min[1]} min de trajet` : ''}</div>
   ${g.line ? '<div class="fig bigmap" id="bm"><svg></svg></div>' : '<p class="small mut" style="margin:0">Pas de GPX dans le repo pour ce parcours : la fiche donne le tracé.</p>'}${g.profile ? '<div class="fig prof" id="bp"><svg></svg></div>' : ''}
   <div class="wk">${km ? `<span><b>${fr(km, 1)} km</b></span>` : ''}${dp ? `<span><b>${fr(dp)} m D+</b></span>` : ''}${km && dp ? `<span>${fr(dp / km)} m/km</span>` : ''}${t.dplus_par_montee ? `<span><b>${fr(t.dplus_par_montee)} m par montée</b></span>` : ''}${t.depart ? `<span>Départ : ${esc(t.depart)}</span>` : ''}</div>
   ${t.acces ? `<p class="small" style="margin:0"><b>Accès :</b> ${esc(t.acces)}</p>` : ''}${t.pourquoi ? `<p class="small mut" style="margin:0">${esc(t.pourquoi)}</p>` : ''}${t.note ? `<p class="small" style="margin:0">${esc(t.note)}</p>` : ''}
   <div class="row">${t.lien && /^https:\/\//.test(t.lien) ? `<a href="${esc(t.lien)}" target="_blank" rel="noopener">Fiche du parcours${t.source ? ' (' + esc(t.source) + ')' : ''}</a>` : ''}${t.gpx ? `<button data-act="gpx" data-path="${esc(t.gpx)}">Télécharger le GPX</button>` : ''}</div>
   <div><div class="small mut" style="margin-bottom:6px">Statut</div><div class="seg" id="trSeg">${Object.entries(TR_ST).map(([k, l]) => `<button data-v="${k}" class="${st === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>
   <div class="f2"><label class="f">Courue le<input type="date" id="trDate" value="${esc(t.courue_le || '')}"></label><label class="f">Note /5<select id="trNote">${['', 1, 2, 3, 4, 5].map(v => `<option ${String(t.etoiles || '') === String(v) ? 'selected' : ''}>${v}</option>`).join('')}</select></label></div>
   <label class="f">Commentaire<textarea id="trCom" placeholder="Terrain, balisage, ravitos, à refaire en descente…">${esc(t.commentaire || '')}</textarea></label>
   <div class="row"><button class="pri" data-act="savetr" data-id="${esc(id)}">Enregistrer</button></div>`;
  $('#dlg').showModal();
  $('#trSeg').onclick = e => { const b = e.target.closest('button'); if (b) $('#trSeg').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); };
  requestAnimationFrame(() => { if (g.line) drawInto($('#bm'), (W, H) => mapSvg(g, W, H, 3)); if (g.profile) drawInto($('#bp'), (W, H) => profSvg(g.profile, W, H)); });
}

function vCourses() {
  const T = today(), loc = [...S.loc].sort((a, b) => a.fin < b.fin ? -1 : 1);
  const resIds = new Set(S.res.map(r => r.garmin_id).filter(Boolean)), resDates = new Set(S.res.map(r => r.date));
  const sugg = S.acts.filter(a => RUN.has(a.type) && a.km >= 5 && (a.hr || 0) >= 168 && !resIds.has(a.id) && !resDates.has(a.date)).slice(0, 6);
  return `<h2>Courses</h2><p class="mut" style="margin:6px 0 14px">Les courses de la saison, dans l'ordre. Note ton objectif avant, ton résultat après.</p>
   <div class="stack">${races().map((r, i) => { const past = r.date < T; const nR = (r.references || []).length; return `<div class="card"><div class="row sp"><div><span class="num" style="font-size:26px;color:var(--lava)">${i + 1}</span> <b style="font-size:19px">${esc(r.nom)}</b><div class="small mut">${esc(fmtDL(r.date))} · ${fr(r.km)} km${r.dplus ? ' · ' + fr(r.dplus) + ' m D+' : ''} · ${past ? 'passée' : 'J-' + diffD(T, r.date)}</div>${r.role ? `<div class="small">${esc(r.role)}</div>` : ''}</div>
      <div class="row"><span class="chip ${r.inscrit ? 'fait' : ''}">${r.inscrit ? 'Inscrit' : r.inscrit === false ? 'Pas inscrit' : 'Inscription ?'}</span>${r.trace ? `<button data-act="trace" data-id="course-${esc(r.id)}">Parcours</button>` : ''}${nR ? `<button data-act="refs" data-id="${esc(r.id)}">${nR} coureurs de référence</button>` : ''}<button data-act="race" data-id="${esc(r.id)}">Objectif / résultat</button></div></div>
      ${r.objectif || r.resultat ? `<div class="row small" style="margin-top:8px;gap:18px">${r.objectif ? `<span><b>Objectif :</b> ${esc(r.objectif)}</span>` : ''}${r.resultat ? `<span><b>Résultat :</b> ${esc(r.resultat)}</span>` : ''}</div>` : ''}${r.notes ? `<p class="small mut" style="margin:8px 0 0">${esc(r.notes)}</p>` : ''}</div>`; }).join('')}</div>
   <h3 style="margin-top:30px">Palmarès et courses passées</h3>
   <div class="stack" style="margin-top:10px">${S.res.map(r => `<div class="card"><b>${esc(r.nom)}</b><div class="small mut">${esc(fmtDL(r.date))} ${r.date.slice(0,4)}${r.km ? ' · ' + fr(r.km, 1) + ' km' : ''}${r.dplus ? ' · ' + fr(r.dplus) + ' m D+' : ''}${r.temps ? ' · ' + esc(r.temps) : ''}${r.classement ? ' · ' + esc(r.classement) : ''}${r.index_utmb ? ' · index ' + esc(r.index_utmb) : ''}</div>${r.comparaison ? `<p class="small" style="margin:6px 0 0">${esc(r.comparaison)}</p>` : ''}${r.notes ? `<p class="small mut" style="margin:6px 0 0">${esc(r.notes)}</p>` : ''}${(r.lecons || []).length ? `<ul class="prio">${r.lecons.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}<div class="row" style="margin-top:8px">${r.trace ? `<button data-act="gpx" data-path="${esc(r.trace)}">GPX</button>` : ''}${r.analyse ? `<button data-act="gpx" data-path="${esc(r.analyse)}">Analyse</button>` : ''}</div></div>`).join('') || '<div class="empty">Aucun résultat enregistré.</div>'}</div>
   ${sugg.length ? `<div class="card" style="margin-top:14px"><b>Sorties à fond, peut-être des courses</b><p class="small mut" style="margin:4px 0 8px">FC moyenne d'au moins 168. Ajoute celles qui étaient des courses au palmarès.</p>${sugg.map(a => `<div class="row sp" style="padding:6px 0;border-top:1px solid var(--line)"><span>${esc(fmtDL(a.date))} ${a.date.slice(0,4)} · ${esc(a.name)} · ${fr(a.km, 1)} km en ${hm(a.min)} · FC ${a.hr}</span><button data-act="addres" data-id="${a.id}">C'était une course</button></div>`).join('')}</div>` : ''}
   ${vProfil()}
   <h3 style="margin-top:30px">Courses locales repérées</h3>
   <div class="scroll"><table><thead><tr><th>Date</th><th>Course</th><th>Lieu</th><th>Format</th><th>Note</th><th>Intérêt</th></tr></thead><tbody>
   ${loc.map(c => { const past = c.fin < T; return `<tr style="${past ? 'opacity:.55' : ''}"><td>${esc(c.date)}</td><td><b>${esc(c.nom)}</b></td><td>${esc(c.lieu)} <span class="mut">(${esc(c.ville)})</span></td><td>${esc(c.format)}</td><td class="small">${esc(c.note || '')}</td><td><select data-act="interet" data-nom="${esc(c.nom)}" aria-label="Intérêt pour ${esc(c.nom)}" style="min-width:120px"><option value="">–</option>${['Peut-être','Je la fais','Inscrit','Non'].map(o => `<option ${c.interet === o ? 'selected' : ''}>${o}</option>`).join('')}</select></td></tr>`; }).join('')}</tbody></table></div>`;
}
const LBL = {course:'Course', date:'Date', depart:'Départ', index_utmb_vise:'Index UTMB visé', strategie:'Stratégie', reperes_index:"Repères d'index", qualification:'Qualification', inscription:'Inscription', logistique:'Logistique',
  ef_plat:'EF à plat', zones_garmin:'Zones Garmin', hrvt1:'Seuil (HRVT1)', tapis_effort_egal:'Tapis à effort égal', plat:'À plat', monte_escalier:'Monte-escalier', montee:'Montée', descente:'Descente',
  montre:'Montre', cardio:'Cardio', salle:'Salle', velo:'Vélo', chaussures:'Chaussures', nutrition_course:'Nutrition de course', puree_maison:'Purée maison', quotidien:'Au quotidien'};
function vProfil() {
  const A = S.athlete || {};
  const tbl = o => { const r = Object.entries(o || {}).filter(([, v]) => v != null && v !== '' && typeof v !== 'object').map(([k, v]) => `<tr><th style="text-align:left;vertical-align:top;padding-right:12px">${esc(LBL[k] || k)}</th><td>${esc(v)}</td></tr>`).join(''); return r ? `<div class="scroll"><table class="small"><tbody>${r}</tbody></table></div>` : ''; };
  const ul = L => (L || []).length ? `<ul class="prio">${L.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '';
  const bl = (A.blessures || []).map(b => `<div style="padding:8px 0;border-top:1px solid var(--line)"><div class="row sp"><b>${esc(b.zone)}</b>${b.statut ? `<span class="chip">${esc(b.statut)}</span>` : ''}</div><div class="small mut">${b.date ? esc(b.date) + ' · ' : ''}${esc(b.detail || '')}</div>${b.consigne ? `<div class="small">${esc(b.consigne)}</div>` : ''}</div>`).join('');
  const card = (t, body) => body ? `<details class="card"><summary><b>${t}</b></summary>${body}</details>` : '';
  const id = [A.taille_cm ? A.taille_cm + ' cm' : '', A.poids_kg ? A.poids_kg + ' kg' : '', A.ville || ''].filter(Boolean).join(' · ');
  return `<h3 style="margin-top:30px">Profil et repères</h3>${id ? `<p class="small mut" style="margin:6px 0 10px">${esc(id)}</p>` : ''}
   <div class="stack">${card('Objectif Diagonale', tbl(A.objectif))}${card('Records', tbl(A.records))}${card('Repères', tbl(A.reperes))}${card('Blessures et points de vigilance', bl)}${card('Matériel', tbl(A.materiel))}${card('Nutrition', tbl(A.nutrition))}${card("Règles d'entraînement", ul(A.regles))}${card('Contraintes', ul(A.contraintes))}${card('Parcours sportif', ul(A.experience))}</div>`;
}
function openRefs(id) {
  const r = S.cal.find(x => x.id === id);
  $('#dlgBody').innerHTML = `<div class="row sp"><h3>${esc(r.nom)} : coureurs de référence</h3><button data-act="close">Fermer</button></div>
   <p class="small mut" style="margin:0">Ton objectif : index UTMB ${esc((S.athlete.objectif || {}).index_utmb_vise || '–')}.</p>
   <div class="scroll"><table><thead><tr><th>Année</th><th class="n">Place</th><th class="n">Index</th><th class="n">Temps</th><th class="n">Km</th><th class="n">D+</th><th>Note</th><th></th></tr></thead><tbody>
   ${(r.references || []).map(x => { const st = S.refs[x.fichier] || {}; return `<tr><td>${esc(x.annee || '')}</td><td class="n">${esc(x.place || '')}</td><td class="n">${esc(x.index || '')}</td><td class="n">${esc(x.temps || '')}</td><td class="n">${st.km ? fr(st.km, 1) : ''}</td><td class="n">${st.dplus ? fr(st.dplus) : ''}</td><td class="small">${esc(x.note || '')}</td><td><button data-act="gpx" data-path="${esc(x.fichier)}" style="min-height:32px">GPX</button></td></tr>`; }).join('')}</tbody></table></div>`;
  $('#dlg').showModal();
}
function openRace(id) {
  const r = S.cal.find(x => x.id === id);
  $('#dlgBody').innerHTML = `<div class="row sp"><h3>${esc(r.nom)}</h3><button data-act="close">Fermer</button></div><div class="mut small">${esc(fmtDL(r.date))}</div>
   <label class="row" style="color:var(--ink)"><input type="checkbox" id="rIns" ${r.inscrit ? 'checked' : ''} style="min-height:0;width:20px;height:20px"> Inscrit</label>
   <label class="f">Objectif<input id="rObj" value="${esc(r.objectif || '')}" placeholder="Ex. finir frais, 11 h, tester la nutrition"></label>
   <label class="f">Résultat<input id="rRes" value="${esc(r.resultat || '')}" placeholder="Temps, classement, index UTMB"></label>
   <label class="f">Notes<textarea id="rNotes">${esc(r.notes || '')}</textarea></label>
   <div class="row"><button class="pri" data-act="saverace" data-id="${esc(id)}">Enregistrer</button></div>`;
  $('#dlg').showModal();
}

function vProjets() {
  const P = S.projets;
  return `<div class="row sp"><h2>Projets</h2><button class="pri" data-act="newpj">Nouveau projet</button></div>
   <p class="mut" style="margin:6px 0 0">Tout ce que tu mènes en parallèle de la prépa : clique une carte pour cocher des tâches ou changer la prochaine étape.</p>
   <div class="board">${Object.entries(PJ_ST).map(([k, l]) => { const L = P.filter(p => (p.statut || 'a_lancer') === k); return `<div class="col"><h3>${l} <span class="mut" style="font-size:16px">${L.length}</span></h3>
    ${L.map(p => { const t = p.taches || [], dn = t.filter(x => x.ok).length; return `<button class="pcard" data-act="pj" data-id="${esc(p.id)}"><span class="small mut">${esc(p.cat || '')}${p.echeance ? ' · ' + esc(p.echeance) : ''}</span><b>${esc(p.nom)}</b>${p.prochaine ? `<span class="small">→ ${esc(p.prochaine)}</span>` : ''}${t.length ? `<div class="bar"><i style="width:${Math.round(dn / t.length * 100)}%"></i></div><span class="small mut">${dn}/${t.length} tâches</span>` : ''}</button>`; }).join('') || '<span class="small mut">—</span>'}</div>`; }).join('')}</div>`;
}
function openProject(id) {
  const p = id ? clone(S.projets.find(x => x.id === id)) : {nom:'', cat:'Trail', statut:'a_lancer', taches:[]};
  p.taches = p.taches || [];
  const draw = () => {
    $('#dlgBody').innerHTML = `<div class="row sp"><h3>${id ? 'Projet' : 'Nouveau projet'}</h3><button data-act="close">Fermer</button></div>
     <label class="f">Nom<input id="pNom" value="${esc(p.nom)}"></label>
     <div class="f2"><label class="f">Catégorie<input id="pCat" value="${esc(p.cat || '')}" list="cats"><datalist id="cats"><option>Trail</option><option>Data</option><option>Matériel</option><option>Perso</option></datalist></label>
     <label class="f">Statut<select id="pSt">${Object.entries(PJ_ST).map(([k, l]) => `<option value="${k}" ${p.statut === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
     <label class="f">Échéance<input id="pEch" value="${esc(p.echeance || '')}" placeholder="2027-10-14"></label></div>
     <label class="f">Prochaine étape<input id="pNext" value="${esc(p.prochaine || '')}"></label>
     <div><div class="small mut" style="margin-bottom:6px">Tâches</div><div id="pTasks" style="display:flex;flex-direction:column;gap:6px">${p.taches.map((t, i) => `<div class="row" style="flex-wrap:nowrap"><input type="checkbox" data-i="${i}" ${t.ok ? 'checked' : ''} style="min-height:0;width:20px;height:20px;flex:none" aria-label="Fait"><span style="flex:1;${t.ok ? 'text-decoration:line-through;color:var(--mut)' : ''}">${esc(t.t)}</span><button data-del="${i}" aria-label="Supprimer la tâche" style="min-height:32px;padding:2px 10px">✕</button></div>`).join('')}</div>
     <div class="row" style="margin-top:8px;flex-wrap:nowrap"><input id="pNew" placeholder="Nouvelle tâche" style="flex:1"><button id="pAdd">Ajouter</button></div></div>
     <label class="f">Notes<textarea id="pNotes">${esc(p.notes || '')}</textarea></label>
     <div class="row sp"><button class="pri" id="pSave">Enregistrer</button>${id ? '<button id="pDel">Supprimer le projet</button>' : ''}</div>`;
    const syncF = () => { p.nom = $('#pNom').value.trim(); p.cat = $('#pCat').value.trim(); p.statut = $('#pSt').value; p.echeance = $('#pEch').value.trim(); p.prochaine = $('#pNext').value.trim(); p.notes = $('#pNotes').value; };
    $('#pTasks').onclick = e => { const c = e.target.closest('[data-i]'), d = e.target.closest('[data-del]'); if (c) { syncF(); p.taches[+c.dataset.i].ok = c.checked; draw(); } if (d) { syncF(); p.taches.splice(+d.dataset.del, 1); draw(); } };
    const add = () => { const v = $('#pNew').value.trim(); if (!v) return; syncF(); p.taches.push({t: v, ok: false}); draw(); $('#pNew').focus(); };
    $('#pAdd').onclick = add; $('#pNew').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); add(); } };
    $('#pSave').onclick = () => { syncF(); if (!p.nom) { toast('Donne un nom au projet'); return; } p.id = id || slug(p.nom); if (!id && S.projets.some(x => x.id === p.id)) { toast('Un projet porte déjà ce nom'); return; } edit('data/projets.json', {p:['projets', {k:'id', v:p.id}], v:p}, `${id ? 'mise à jour' : 'nouveau projet'} « ${p.nom} »`); $('#dlg').close(); };
    if (id) { const b = $('#pDel'); b.onclick = () => { if (b.dataset.c) { edit('data/projets.json', {p:['projets', {k:'id', v:id}]}, `suppression du projet « ${p.nom} »`); $('#dlg').close(); } else { b.dataset.c = 1; b.textContent = 'Confirmer la suppression'; } }; }
  };
  draw(); $('#dlg').showModal();
}

function openDay(date) {
  const w = weekOf(date), d = w.days.find(x => x.date === date), st = dayStatus(date);
  $('#dlgBody').innerHTML = `<div class="row sp"><h3>${esc(fmtDL(date))}</h3><button data-act="close">Fermer</button></div>
   <label class="f">Séance<input id="dTitle" value="${esc(d.title)}"></label>
   <div class="f2"><label class="f">Type<select id="dKind">${Object.entries(KIND_FR).map(([k, l]) => `<option value="${k}" ${d.kind === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label><label class="f">Km prévus<input id="dKm" type="number" min="0" step="1" value="${d.km ?? 0}"></label>
   <label class="f">Échanger avec<select id="dSwap"><option value="">—</option>${w.days.filter(x => x.date !== date).map(x => `<option value="${x.date}">${esc(x.day)} ${esc(fmtD(x.date))} · ${esc(x.title)}</option>`).join('')}</select></label></div>
   <label class="f">Détail<textarea id="dDet">${esc(d.detail || '')}</textarea></label>
   <details class="card" id="tpEd" ${tapisOf(d) ? 'open' : ''}><summary><b>Séance tapis (tableau)</b> <span class="small mut" id="tpTot"></span></summary>
    <label class="f" style="margin-top:10px">Consigne générale<input id="tpCons" value="${esc((d.tapis && !Array.isArray(d.tapis) && d.tapis.consigne) || '')}" placeholder="Ex. FC ≤ 145 bpm"></label>
    <div class="tprow tphead small mut"><span>Bloc</span><span>Note</span><span>Min</span><span>Pente %</span><span>km/h</span><span></span><span></span></div>
    <div id="tpRows"></div>
    <div class="row" style="margin-top:8px"><button id="tpAdd">+ Bloc</button><button id="tpRep">Répéter les 2 derniers</button></div>
    <p class="small mut" style="margin:8px 0 0">Une ligne par bloc. L'allure, les minutes cumulées, les km et le D+ sont calculés.</p></details>
   <label class="f">Note perso (ressenti, douleur /10…)<input id="dNote" value="${esc(st.note || '')}"></label>
   <p class="small mut" style="margin:0">La séance est modifiée dans le plan (fichier de la semaine) ; l'historique GitHub garde l'ancienne version.</p>
   <div class="row"><button class="pri" data-act="saveday" data-date="${date}">Enregistrer</button></div>`;
  tapisEditor(d);
  $('#dlg').showModal();
}
let TP_EDIT = [];
function tapisEditor(d) {
  const t = tapisOf(d); TP_EDIT = t ? clone(t.blocs) : [];
  const fv = v => v == null ? '' : String(v).replace('.', ',');
  const tot = () => { const ok = TP_EDIT.filter(b => numFR(b.min) > 0); if (!ok.length) { $('#tpTot').textContent = ''; return; } const c = tapisCalc(ok); $('#tpTot').textContent = `· ${hm(c.min)} · ${fr(c.km, 1)} km · ~${fr(c.dp)} m D+`; };
  const draw = () => {
    $('#tpRows').innerHTML = TP_EDIT.map((b, i) => `<div class="tprow" data-i="${i}">
      <input data-k="nom" value="${esc(b.nom || '')}" placeholder="Montée" aria-label="Bloc">
      <input data-k="note" value="${esc(b.note || '')}" placeholder="—" aria-label="Note">
      <input data-k="min" value="${esc(fv(b.min))}" inputmode="decimal" aria-label="Minutes">
      <input data-k="pente" value="${esc(fv(b.pente))}" inputmode="decimal" aria-label="Pente %">
      <input data-k="kmh" value="${esc(fv(b.kmh))}" inputmode="decimal" aria-label="km/h">
      <button data-dup="${i}" aria-label="Dupliquer le bloc" title="Dupliquer">⧉</button><button data-del="${i}" aria-label="Supprimer le bloc" title="Supprimer">✕</button></div>`).join('');
    tot();
  };
  $('#tpRows').oninput = e => { const r = e.target.closest('[data-i]'), k = e.target.dataset.k; if (!r || !k) return; const b = TP_EDIT[+r.dataset.i], v = e.target.value; if (k === 'nom' || k === 'note') b[k] = v; else b[k] = numFR(v); tot(); };
  $('#tpRows').onclick = e => { const du = e.target.closest('[data-dup]'), de = e.target.closest('[data-del]');
    if (du) { const i = +du.dataset.dup; TP_EDIT.splice(i + 1, 0, clone(TP_EDIT[i])); draw(); }
    if (de) { TP_EDIT.splice(+de.dataset.del, 1); draw(); } };
  $('#tpAdd').onclick = () => { const l = TP_EDIT[TP_EDIT.length - 1]; TP_EDIT.push(l ? {nom: '', min: l.min, pente: l.pente, kmh: l.kmh} : {nom: 'Échauffement', min: 10, pente: 1, kmh: null}); draw(); };
  $('#tpRep').onclick = () => { if (TP_EDIT.length < 2) { toast('Il faut au moins 2 blocs'); return; } TP_EDIT.push(...clone(TP_EDIT.slice(-2))); draw(); };
  draw();
}
function normTapis(blocs, consigne) {
  const B = (blocs || []).filter(b => numFR(b.min) > 0).map(b => { const o = {nom: String(b.nom || '').trim() || 'Bloc', min: numFR(b.min), pente: numFR(b.pente) ?? 0}; if (numFR(b.kmh)) o.kmh = numFR(b.kmh); if (String(b.note || '').trim()) o.note = String(b.note).trim(); return o; });
  if (!B.length) return undefined;
  const c = String(consigne || '').trim();
  return c ? {consigne: c, blocs: B} : {blocs: B};
}
const tapisFromEditor = () => normTapis(TP_EDIT, $('#tpCons').value);
function saveDay(date) {
  const w = weekOf(date), d = w.days.find(x => x.date === date), path = weekPath(w.mon);
  const nd = {title: $('#dTitle').value.trim() || d.title, kind: $('#dKind').value, km: Number($('#dKm').value) || 0, detail: $('#dDet').value};
  const tpOld = tapisOf(d), tpNew = tapisFromEditor();
  const tpChanged = JSON.stringify(tpNew || null) !== JSON.stringify((tpOld && normTapis(tpOld.blocs, tpOld.consigne)) || null);
  if (tpChanged) nd.tapis = tpNew;
  const changed = nd.title !== d.title || nd.kind !== d.kind || nd.km !== (d.km || 0) || nd.detail !== (d.detail || '') || tpChanged;
  const sw = $('#dSwap').value, ops = [];
  if (sw) {
    const o = w.days.find(x => x.date === sw), take = x => ({title:x.title, kind:x.kind, km:x.km || 0, detail:x.detail || '', key:!!x.key, muscu:x.muscu || '', tapis:x.tapis, escalier:x.escalier, strava:x.strava});
    const a = changed ? {...take(d), ...nd} : take(d);
    ops.push({p:['days', {k:'date', v:date}], m: take(o)}, {p:['days', {k:'date', v:sw}], m: a});
    edit(path, ops, `échange ${fmtD(date)} ↔ ${fmtD(sw)}`);
  } else if (changed) edit(path, {p:['days', {k:'date', v:date}], m: nd}, `séance du ${fmtD(date)} modifiée`);
  const note = $('#dNote').value.trim();
  if (note !== (dayStatus(date).note || '')) edit(suiviPath(date), {p:['jours', date, 'note'], v: note || undefined}, `note du ${fmtD(date)}`);
  $('#dlg').close();
}

/* ================= coach : discussions par thème, mémoire, deux façons de répondre ================= */
// Chaque discussion est un fichier data/coach/discussions/<id>.json ; les points durables sont dans
// data/coach/themes.json. « Abonnement » : le message part dans le repo, le workflow « Coach Claude »
// répond (Claude Code + serveur MCP cap). « Clé API » : réponse immédiate depuis l'appareil.
const COACH = {theme:'tous', open:null, q:'', via:'abonnement', busy:false};
const discPath = id => `data/coach/discussions/${id}.json`;
const themeName = id => ((S.themes.find(t => t.id === id) || {}).nom) || id;
const msgId = () => 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const nowIso = () => { const d = new Date(), o = -d.getTimezoneOffset(), s = o >= 0 ? '+' : '-'; return `${isoD(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${s}${pad(Math.floor(Math.abs(o)/60))}:${pad(Math.abs(o)%60)}`; };
const fmtDT = s => s ? `${fmtD(s.slice(0,10))} ${s.slice(11,16)}` : '';
function md(s) {
  const lines = esc(s).split('\n'); let out = '', ul = false;
  const inl = t => t.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>');
  const cells = l => l.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
  const isSep = l => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l || '');
  const numCell = c => /^[~≈≤≥<>±+−-]?\s*\d[\d\s.,'’:→/-]*\s*(%|km\/h|km|min|s|m|bpm|h|\/km)?$/.test(c.replace(/<\/?b>/g, '').replace(/&#39;/g, "'").replace(/&[lg]t;/g, '<'));
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*\|/.test(l) && isSep(lines[i + 1])) { // tableau markdown (GFM)
      if (ul) { out += '</ul>'; ul = false; }
      const head = cells(l), body = []; i += 2;
      while (i < lines.length && /^\s*\|/.test(lines[i])) body.push(cells(lines[i++]));
      i--;
      const nc = head.map((_, j) => body.length && body.every(r => !r[j] || numCell(r[j])));
      out += `<div class="scroll"><table class="mdt"><thead><tr>${head.map((h, j) => `<th${nc[j] ? ' class="n"' : ''}>${inl(h)}</th>`).join('')}</tr></thead><tbody>${body.map(r => `<tr>${head.map((_, j) => `<td${nc[j] ? ' class="n"' : ''}>${inl(r[j] || '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
      continue;
    }
    const li = l.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)/);
    if (li) { if (!ul) { out += '<ul>'; ul = true; } out += `<li>${inl(li[1])}</li>`; continue; }
    if (ul) { out += '</ul>'; ul = false; }
    const h = l.match(/^#{1,4}\s+(.*)/);
    out += h ? `<p><b>${inl(h[1])}</b></p>` : l.trim() ? `<p>${inl(l)}</p>` : '';
  }
  return out + (ul ? '</ul>' : '');
}
function addMessages(id, msgs, extra = {}, label = 'message') {
  const ops = msgs.map(m => ({p:['messages', {k:'id', v:m.id}], v:m}));
  for (const [k, v] of Object.entries({maj: nowIso(), ...extra})) ops.push({p:[k], v});
  edit(discPath(id), ops, label);
}
function newDiscussion(theme, titre, texte, via) {
  const base = `${today()}_${slug(titre || texte).slice(0, 40)}`;
  let id = base, n = 2; while (S.disc.some(d => d.id === id)) id = `${base}-${n++}`;
  const t = nowIso(), m = {id: msgId(), role:'user', texte, date:t, via:'app'};
  const fields = {id, titre: titre || (texte.length > 70 ? texte.slice(0, 67) + '…' : texte), theme, cree:t, maj:t, statut: via === 'api' ? 'ouverte' : 'en_attente', resume:'', messages:[m]};
  edit(discPath(id), Object.entries(fields).map(([k, v]) => ({p:[k], v})), `nouvelle discussion « ${fields.titre} »`);
  COACH.open = id;
  if (via === 'api') askDirect(id);
}
function sendMessage(id, texte, via) {
  addMessages(id, [{id: msgId(), role:'user', texte, date: nowIso(), via:'app'}], via === 'api' ? {statut:'ouverte'} : {statut:'en_attente'}, 'message au coach');
  if (via === 'api') askDirect(id);
}
// pendant qu'une réponse « abonnement » est attendue, on relit le repo toutes les 20 s
setInterval(() => { if (S && route() === 'coach' && navigator.onLine && CFG.mode === 'github' && !QUEUE.length && S.disc.some(d => d.statut === 'en_attente')) sync(); }, 20e3);

function coachContext() {
  const T = today(), w = curWeek(), i = S.weeks.indexOf(w), nx = S.weeks[i + 1];
  const wk = x => x && {lundi:x.mon, bloc:x.bloc, type:x.type, km:weekPlanKm(x), dplus:x.dp, theme:x.them, week_end:x.we, priorites:x.prio,
    jours:x.days.map(d => ({date:d.date, jour:d.day, type:d.kind, seance:d.title, km:d.km, cle:!!d.key, statut:dayStatus(d.date).statut, note:dayStatus(d.date).note}))};
  const recent = S.acts.filter(a => a.date > addD(T, -21)).map(a => `${a.date} ${TYPE_FR[a.type] || a.type} ${a.km ? a.km.toFixed(1) + ' km' : ''} ${Math.round(a.min)} min ${a.dplus ? a.dplus + ' m D+' : ''} ${a.hr ? 'FC ' + a.hr : ''} — ${a.name}`);
  const sante = Object.fromEntries(Object.entries(S.sante).filter(([d]) => d > addD(T, -14)));
  return JSON.stringify({aujourdhui:T, athlete:S.athlete, semaine_en_cours:wk(w), semaine_suivante:wk(nx),
    activites_21_jours:recent, sante_14_jours:sante, courses:S.cal.map(c => ({id:c.id, date:c.date, nom:c.nom, km:c.km, dplus:c.dplus, objectif:c.objectif, resultat:c.resultat})),
    projets:S.projets.map(p => ({id:p.id, nom:p.nom, statut:p.statut, prochaine:p.prochaine})),
    notes_semaines:Object.fromEntries(Object.entries(S.suivi.semaines).filter(([k]) => k >= addD(T, -28))),
    memoire_par_theme:S.themes.map(t => ({theme:t.id, retenu:(t.retenu || []).map(r => r.point)})),
    discussions_passees:S.disc.slice(0, 40).map(d => ({id:d.id, theme:d.theme, titre:d.titre, maj:(d.maj || '').slice(0,10), resume:d.resume}))});
}
const TOOLS = [
  {name:'modifier_seance', description:'Modifie une séance du plan (date AAAA-MM-JJ). Ne renseigner que les champs à changer. tapis : tableau de la séance sur tapis, une ligne par bloc, répétitions dépliées (l\'app calcule minutes cumulées, allure, km et D+) ; tapis = {} le retire.', input_schema:{type:'object', properties:{date:{type:'string'}, titre:{type:'string'}, type:{type:'string', enum:Object.keys(KIND_FR)}, km:{type:'number'}, detail:{type:'string'},
    tapis:{type:'object', properties:{consigne:{type:'string', description:'Consigne générale courte, ex. « FC ≤ 145 bpm ; > 150 en montée → marche 6 km/h »'}, blocs:{type:'array', items:{type:'object', properties:{nom:{type:'string', description:'Échauffement, Montée, Récup, Palier, Marche, Retour au calme…'}, min:{type:'number'}, pente:{type:'number', description:'%'}, kmh:{type:'number'}, note:{type:'string'}}, required:['nom','min','pente','kmh']}}}},
    escalier:{type:'object', description:'Séance de monte-escalier (schéma + tableau, mètres et étages cumulés ; 1 étage = 3,3 m). Un bloc en minutes (min) ou en mètres (m) ; un bloc sans min ni m va jusqu\'au total ; total atteint avant la fin = stop. escalier = {} le retire.', properties:{titre:{type:'string', description:'Matin, Soir… (facultatif)'}, consigne:{type:'string'}, metres:{type:'number', description:'Total en mètres (facultatif)'}, blocs:{type:'array', items:{type:'object', properties:{nom:{type:'string'}, min:{type:'number'}, m:{type:'number'}, niveau:{type:'string', description:'Niveau de la machine, ex. « 12 » ou « 13-14 »'}, lest:{type:'number', description:'kg dans le sac'}, note:{type:'string'}}, required:['nom','niveau']}}, strava:{type:'object', description:'Facultatif : {titre, description} à copier dans Strava ; sans lui, titre « Monte escalier » et description générée avec « D+ … m »', properties:{titre:{type:'string'}, description:{type:'string'}}}}},
    strava_titre:{type:'string', description:'Titre court à coller dans Strava, ex. « Tapis vallonné 5 × 6\' à 4 % »'}, strava_description:{type:'string', description:'Description Strava, une ligne par partie (échauffement, motif, fin) puis « ≈ X km · ≈ Y m D+ au tapis ». Facultatif : sans elle, l\'app la génère depuis le tableau tapis'}}, required:['date']}},
  {name:'statut_seance', description:'Marque une séance faite, adaptée ou sautée, avec une note facultative.', input_schema:{type:'object', properties:{date:{type:'string'}, statut:{type:'string', enum:['fait','adapte','saute']}, note:{type:'string'}}, required:['date','statut']}},
  {name:'maj_projet', description:'Met à jour un projet : prochaine étape, statut, ou ajoute une tâche.', input_schema:{type:'object', properties:{projet_id:{type:'string'}, prochaine:{type:'string'}, statut:{type:'string', enum:Object.keys(PJ_ST)}, ajouter_tache:{type:'string'}}, required:['projet_id']}},
  {name:'discussion', description:'Lit une discussion passée en entier (id).', input_schema:{type:'object', properties:{id:{type:'string'}}, required:['id']}},
  {name:'chercher_discussions', description:'Cherche dans les discussions passées (mots dans titres, résumés et messages), filtre de thème facultatif.', input_schema:{type:'object', properties:{recherche:{type:'string'}, theme:{type:'string'}}}},
  {name:'activites', description:'Activités Garmin entre deux dates AAAA-MM-JJ.', input_schema:{type:'object', properties:{depuis:{type:'string'}, jusqua:{type:'string'}}, required:['depuis']}},
  {name:'sante', description:'Santé Garmin par jour (sommeil, VFC, FC repos, readiness) entre deux dates.', input_schema:{type:'object', properties:{depuis:{type:'string'}, jusqua:{type:'string'}}, required:['depuis']}},
  {name:'lire_fichier', description:'Lit un fichier JSON de data/ (ex. data/courses/calendrier.json, data/plan/semaines/2027-01-04.json).', input_schema:{type:'object', properties:{chemin:{type:'string'}}, required:['chemin']}},
  {name:'retenir', description:'Ajoute un point durable à retenir dans un thème (décision, préférence, enseignement).', input_schema:{type:'object', properties:{theme:{type:'string'}, point:{type:'string'}}, required:['theme','point']}},
  {name:'resumer_discussion', description:'Met à jour le résumé (2 à 4 phrases) et éventuellement le titre de la discussion en cours.', input_schema:{type:'object', properties:{resume:{type:'string'}, titre:{type:'string'}}, required:['resume']}},
];
function runTool(name, x, discId) {
  if (name === 'modifier_seance') {
    const w = weekOf(x.date); if (!w) return 'Date hors du plan.';
    const m = {}; if (x.titre) m.title = x.titre; if (x.type) m.kind = x.type; if (x.km != null) m.km = x.km; if (x.detail) m.detail = x.detail;
    if (x.strava_titre || x.strava_description) { const o = (weekOf(x.date).days.find(y => y.date === x.date) || {}).strava || {}; m.strava = {...o, ...(x.strava_titre ? {titre:x.strava_titre} : {}), ...(x.strava_description ? {description:x.strava_description} : {})}; }
    let info = '';
    if (x.escalier) { const e = x.escalier; m.escalier = Array.isArray(e.blocs) && e.blocs.length ? e : undefined; if (m.escalier) { const c = escalierCalc(e); info += ` Escalier : ≈ ${hm(c.min)}, ${fr(c.mAff)} m = ${fr(etages(c.mAff))} étages.`; } }
    if (x.tapis) { m.tapis = normTapis(x.tapis.blocs, x.tapis.consigne); if (m.tapis) { const c = tapisCalc(m.tapis.blocs); info += ` Tapis : ${hm(c.min)}, ${fr(c.km, 1)} km, ~${fr(c.dp)} m D+.`; } }
    edit(weekPath(w.mon), {p:['days', {k:'date', v:x.date}], m}, `coach : séance du ${fmtD(x.date)} modifiée`); return 'Séance modifiée.' + info;
  }
  if (name === 'statut_seance') {
    const ops = [{p:['jours', x.date, 'statut'], v:x.statut}]; if (x.note) ops.push({p:['jours', x.date, 'note'], v:x.note});
    edit(suiviPath(x.date), ops, `coach : statut du ${fmtD(x.date)}`); return 'Statut enregistré.';
  }
  if (name === 'maj_projet') {
    const p = S.projets.find(y => y.id === x.projet_id); if (!p) return 'Projet inconnu.';
    const m = {}; if (x.prochaine) m.prochaine = x.prochaine; if (x.statut) m.statut = x.statut; if (x.ajouter_tache) m.taches = [...(p.taches || []), {t:x.ajouter_tache, ok:false}];
    edit('data/projets.json', {p:['projets', {k:'id', v:p.id}], m}, `coach : projet « ${p.nom} »`); return 'Projet mis à jour.';
  }
  if (name === 'discussion') return JSON.stringify(S.disc.find(d => d.id === x.id) || 'introuvable');
  if (name === 'chercher_discussions') {
    const q = (x.recherche || '').toLowerCase().split(/\s+/).filter(Boolean);
    return JSON.stringify(S.disc.filter(d => (!x.theme || d.theme === x.theme) && q.every(w => [d.titre, d.resume, ...(d.messages || []).map(m => m.texte)].join(' ').toLowerCase().includes(w))).slice(0, 20).map(d => ({id:d.id, theme:d.theme, titre:d.titre, maj:d.maj, resume:d.resume})));
  }
  if (name === 'activites') return JSON.stringify(S.acts.filter(a => a.date >= x.depuis && a.date <= (x.jusqua || today())).slice(0, 300));
  if (name === 'sante') return JSON.stringify(Object.fromEntries(Object.entries(S.sante).filter(([d]) => d >= x.depuis && d <= (x.jusqua || today()))));
  if (name === 'lire_fichier') { const f = effective(x.chemin); return f ? JSON.stringify(f).slice(0, 60000) : 'Fichier introuvable (seuls les JSON de data/ sont disponibles).'; }
  if (name === 'retenir') {
    if (!S.themes.some(t => t.id === x.theme)) return 'Thème inconnu : ' + S.themes.map(t => t.id).join(', ');
    const t = S.themes.find(y => y.id === x.theme);
    edit('data/coach/themes.json', {p:['themes', {k:'id', v:x.theme}], m:{retenu:[...(t.retenu || []), {point:x.point, date:today(), source:discId}]}}, `retenu en ${x.theme}`); return 'Retenu.';
  }
  if (name === 'resumer_discussion') { const ops = [{p:['resume'], v:x.resume}]; if (x.titre) ops.push({p:['titre'], v:x.titre}); edit(discPath(discId), ops, 'résumé de discussion'); return 'Résumé mis à jour.'; }
  return 'Outil inconnu.';
}
async function askDirect(id) {
  if (!CFG.anthropicKey) { toast('Ajoute une clé API dans Réglages, ou choisis « Abonnement »'); return; }
  COACH.busy = true; render();
  const d0 = S.disc.find(d => d.id === id);
  const system = `Tu es le coach trail d'Amaury, dans son app Cap Diagonale. Réponds en français, court, concret et chiffré, sans jargon inutile. Il prépare la Diagonale des Fous (14 octobre 2027). Tendon d'Achille droit en reprise : respecte les priorités de la semaine.
Discussion en cours : « ${d0.titre} » (thème ${d0.theme}, id ${id}). Reste cohérent avec la mémoire par thème et les discussions passées (outils discussion / chercher_discussions pour le détail).
Quand il demande de changer son plan, un statut ou un projet, utilise les outils : les changements partent dans son repo GitHub.
Séances sur tapis (il en fait beaucoup) : donne toujours un tableau, une ligne par bloc sans regrouper les répétitions, avec minutes (de → à), bloc, pente, vitesse km/h et allure /km ; et enregistre-la dans le plan avec modifier_seance(tapis=…) pour qu'il la retrouve en tableau dans « Détail de la séance ». Monte-escalier : donne toujours les étages à côté des mètres (1 étage = 3,3 m, ex. « 600 m (182 étages) ») et, pour une séance à plusieurs blocs, enregistre-la avec modifier_seance(escalier=…) : l'app l'affiche en schéma avec mètres et étages cumulés. Si un point mérite d'être retenu durablement, utilise « retenir ». Termine en mettant à jour le résumé avec « resumer_discussion ».
Données à jour (JSON) :\n${coachContext()}`;
  const msgs = (d0.messages || []).filter(m => m.role === 'user' || m.role === 'assistant').slice(-30).map(m => ({role:m.role, content:m.texte}));
  let final = '';
  try {
    for (let round = 0; round < 8; round++) {
      const r = await fetch('https://api.anthropic.com/v1/messages', {method:'POST', headers:{'content-type':'application/json', 'x-api-key':CFG.anthropicKey, 'anthropic-version':'2023-06-01', 'anthropic-dangerous-direct-browser-access':'true'},
        body: JSON.stringify({model: CFG.model || 'claude-sonnet-5-5', max_tokens: 3000, system, tools: TOOLS, messages: msgs})});
      const j = await r.json();
      if (!r.ok) throw new Error((j.error && j.error.message) || r.status);
      msgs.push({role:'assistant', content:j.content});
      const txt = j.content.filter(c => c.type === 'text').map(c => c.text).join('\n').trim();
      if (txt) final = txt;
      const uses = j.content.filter(c => c.type === 'tool_use');
      if (!uses.length) break;
      msgs.push({role:'user', content: uses.map(u => ({type:'tool_result', tool_use_id:u.id, content: runTool(u.name, u.input, id)}))});
    }
    addMessages(id, [{id: msgId(), role:'assistant', texte: final || '(pas de réponse)', date: nowIso(), via:'api'}], {statut:'ouverte'}, 'réponse du coach (clé API)');
  } catch (e) { toast('Coach : ' + e.message, 5000); }
  COACH.busy = false; render();
}

function vCoach() {
  const T = S.themes, D = S.disc, q = COACH.q.toLowerCase();
  const L = D.filter(d => (COACH.theme === 'tous' || d.theme === COACH.theme) && (!q || [d.titre, d.resume, ...(d.messages || []).map(m => m.texte)].join(' ').toLowerCase().includes(q)));
  const cur = D.find(d => d.id === COACH.open);
  const canApi = !!CFG.anthropicKey, via = canApi ? COACH.via : 'abonnement';
  const viaSel = `<select id="coachVia" aria-label="Qui répond" style="width:auto"><option value="abonnement" ${via === 'abonnement' ? 'selected' : ''}>Abonnement Claude (1-3 min)</option>${canApi ? `<option value="api" ${via === 'api' ? 'selected' : ''}>Clé API (immédiat)</option>` : ''}</select>`;
  const memTheme = cur ? cur.theme : COACH.theme !== 'tous' ? COACH.theme : null;
  const mem = memTheme ? T.filter(t => t.id === memTheme) : T.filter(t => (t.retenu || []).length);
  const memHtml = `<div class="card"><div class="row sp"><h3>Ce qu'on a retenu${memTheme ? ' · ' + esc(themeName(memTheme)) : ''}</h3></div>
    ${mem.length ? mem.map(t => `${memTheme ? '' : `<div class="small mut" style="margin-top:10px">${esc(t.nom)}</div>`}${(t.retenu || []).length ? `<ul class="prio">${t.retenu.map((r, i) => `<li>${esc(r.point)} <span class="small mut">${esc(fmtD(r.date))}</span> <button data-act="forget" data-theme="${esc(t.id)}" data-i="${i}" aria-label="Oublier ce point" style="min-height:26px;padding:0 8px;font-size:13px">✕</button></li>`).join('')}</ul>` : '<p class="small mut">Rien encore : le coach ajoute ici les décisions et enseignements durables.</p>'}`).join('') : '<p class="small mut">Rien encore. Le coach y range les décisions et enseignements durables de chaque thème.</p>'}
    <div class="row" style="margin-top:8px;flex-wrap:nowrap"><input id="memNew" placeholder="Ajouter un point à retenir" style="flex:1"><select id="memTheme" aria-label="Thème" style="width:auto">${T.map(t => `<option value="${t.id}" ${t.id === memTheme ? 'selected' : ''}>${esc(t.nom)}</option>`).join('')}</select><button data-act="remember">Ajouter</button></div></div>`;
  const list = L.length ? L.map(d => { const last = (d.messages || []).slice(-1)[0]; return `<button class="pcard${d.id === COACH.open ? ' on' : ''}" data-act="disc" data-id="${esc(d.id)}" style="${d.id === COACH.open ? 'border-color:var(--ocean)' : ''}">
     <span class="row sp"><span class="chip">${esc(themeName(d.theme))}</span><span class="small mut">${esc(fmtDT(d.maj))}</span></span>
     <b>${esc(d.titre)}</b>${d.statut === 'en_attente' ? '<span class="small pulse" style="color:var(--ocean)">Le coach réfléchit…</span>' : d.statut === 'erreur' ? '<span class="small" style="color:var(--lava)">Erreur de réponse</span>' : ''}
     <span class="small mut">${esc((d.resume || (last && last.texte) || '').slice(0, 160))}</span></button>`; }).join('') : '<div class="empty">Aucune discussion pour ce filtre.</div>';
  const conv = cur ? `<div class="card"><div class="row sp"><h3>${esc(cur.titre)}</h3><div class="row"><select id="discTheme" data-id="${esc(cur.id)}" aria-label="Thème de la discussion" style="width:auto">${T.map(t => `<option value="${t.id}" ${t.id === cur.theme ? 'selected' : ''}>${esc(t.nom)}</option>`).join('')}</select><button data-act="discclose">Fermer</button></div></div>
     ${cur.resume ? `<p class="small mut" style="margin:6px 0 0"><b>Résumé :</b> ${esc(cur.resume)}</p>` : ''}
     <div class="chat">${(cur.messages || []).map(m => `<div class="msg ${m.role === 'user' ? 'u' : 'a'}">${m.role === 'user' ? esc(m.texte) : md(m.texte)}<div class="small" style="opacity:.6;margin-top:4px">${esc(fmtDT(m.date))}${m.via && m.role !== 'user' ? ' · ' + esc(m.via) : ''}</div></div>`).join('')}
      ${cur.statut === 'en_attente' ? `<div class="msg t pulse">Le coach réfléchit… (abonnement Claude via GitHub, 1 à 3 min${QUEUE.some(x => x.path === discPath(cur.id)) ? ' — envoi en attente de réseau' : ''})</div>` : ''}${COACH.busy ? '<div class="msg t pulse">Le coach réfléchit…</div>' : ''}</div>
     <textarea id="discIn" placeholder="Ta réponse"></textarea>
     <div class="row sp" style="margin-top:8px"><div class="row"><button class="pri" data-act="discsend" data-id="${esc(cur.id)}" ${COACH.busy || cur.statut === 'en_attente' ? 'disabled' : ''}>Envoyer</button>${viaSel}</div>${cur.statut === 'erreur' || cur.statut === 'en_attente' ? `<button data-act="discretry" data-id="${esc(cur.id)}">Relancer</button>` : ''}</div></div>` : '';
  return `<div class="row sp"><h2>Coach</h2><button class="pri" data-act="newdisc">Nouvelle discussion</button></div>
   <p class="mut" style="margin:6px 0 12px">Tes échanges avec Claude, rangés par thème et gardés dans le repo. Claude relit tes données, la mémoire du thème et vos discussions passées avant de répondre.</p>
   <div class="row" style="gap:10px"><div class="seg"><button data-act="ctheme" data-v="tous" class="${COACH.theme === 'tous' ? 'on' : ''}">Tous (${D.length})</button>${T.map(t => `<button data-act="ctheme" data-v="${t.id}" class="${COACH.theme === t.id ? 'on' : ''}">${esc(t.nom.split(/ et |,/)[0])} (${D.filter(d => d.theme === t.id).length})</button>`).join('')}</div>
   <input id="coachQ" type="search" placeholder="Chercher dans les discussions" value="${esc(COACH.q)}" aria-label="Chercher dans les discussions" style="width:auto;flex:1 1 200px"></div>
   <div class="grid2" style="margin-top:16px"><div class="stack">${conv}${cur ? '' : memHtml}<div class="stack">${list}</div></div>
   <div class="stack">${cur ? memHtml : ''}<div class="card"><h3>Claude ailleurs (MCP)</h3><p class="small">Sur ton Mac, Claude Desktop et Claude Code ont le serveur MCP <code>cap</code> : ils lisent les mêmes données et discussions, et peuvent enregistrer une conversation ici (« enregistre cette discussion dans le thème nutrition »).</p>
   ${CFG.mode !== 'github' ? '<p class="small mut">Envoyer un message demande le mode GitHub (Réglages).</p>' : ''}</div></div></div>`;
}
function openNewDisc() {
  const canApi = !!CFG.anthropicKey;
  $('#dlgBody').innerHTML = `<div class="row sp"><h3>Nouvelle discussion</h3><button data-act="close">Fermer</button></div>
   <div class="f2"><label class="f">Thème<select id="ndTheme">${S.themes.map(t => `<option value="${t.id}" ${t.id === (COACH.theme === 'tous' ? 'programmation' : COACH.theme) ? 'selected' : ''}>${esc(t.nom)}</option>`).join('')}</select></label>
   <label class="f">Qui répond<select id="ndVia"><option value="abonnement">Abonnement Claude (1-3 min)</option>${canApi ? `<option value="api" ${COACH.via === 'api' ? 'selected' : ''}>Clé API (immédiat)</option>` : ''}</select></label></div>
   <label class="f">Titre (facultatif)<input id="ndTitre" placeholder="Ex. Stratégie gels pour l'Ultra Volcanique"></label>
   <label class="f">Ta question<textarea id="ndTexte" style="min-height:120px" placeholder="Ex. Mon tendon est à 3/10 ce matin, j'adapte la séance de côtes ?"></textarea></label>
   <div class="row"><button class="pri" data-act="ndsend">Envoyer</button></div>`;
  $('#dlg').showModal(); $('#ndTexte').focus();
}

/* ================= réglages ================= */
function vReglages() {
  const n = QUEUE.length;
  return `<h2>Réglages</h2>
  <div class="grid2" style="margin-top:14px"><div class="stack">
   <div class="card"><h3>Repo GitHub (source de vérité)</h3>
    <div class="f2" style="margin-top:10px"><label class="f">Propriétaire<input id="cOwner" value="${esc(CFG.owner)}" autocapitalize="off" autocomplete="off"></label><label class="f">Repo<input id="cRepo" value="${esc(CFG.repo)}" autocapitalize="off"></label><label class="f">Branche<input id="cBranch" value="${esc(CFG.branch)}" autocapitalize="off"></label></div>
    <label class="f" style="margin-top:10px">Jeton GitHub (fine-grained, ce repo seulement)<input id="cToken" type="password" value="${esc(CFG.token)}" autocomplete="off" placeholder="github_pat_…"></label>
    <p class="small mut">Droits : Contents en lecture-écriture (données et coach). Le jeton reste sur cet appareil.</p>
    <div class="row"><button class="pri" data-act="savecfg">Enregistrer et synchroniser</button><button data-act="fullsync">Tout retélécharger</button></div></div>
   <div class="card"><h3>Coach : clé API (facultatif)</h3>
    <p class="small mut">Sans clé, le coach répond avec ton abonnement Claude via GitHub (secret <code>CLAUDE_CODE_OAUTH_TOKEN</code>). Avec une clé, tu peux aussi choisir une réponse immédiate, facturée à l'usage.</p>
    <label class="f">Clé API Anthropic<input id="cKey" type="password" value="${esc(CFG.anthropicKey)}" autocomplete="off" placeholder="sk-ant-…"></label>
    <label class="f" style="margin-top:8px">Modèle<input id="cModel" value="${esc(CFG.model)}" autocapitalize="off"></label>
    <div class="row" style="margin-top:8px"><button data-act="savecfg">Enregistrer</button></div></div>
  </div><div class="stack">
   <div class="card"><h3>État</h3><table><tbody>
    <tr><td>Mode</td><td>${CFG.mode === 'local' ? 'Local, lecture seule (fichiers servis avec l\'app)' : 'GitHub : ' + esc(CFG.owner + '/' + CFG.repo + ' @ ' + CFG.branch)}</td></tr>
    <tr><td>Dernière synchro</td><td>${SYNC.last ? esc(SYNC.last.toLocaleString('fr-FR')) : '–'}</td></tr>
    <tr><td>En attente</td><td>${n} modification${n > 1 ? 's' : ''}${n ? ' : ' + esc([...new Set(QUEUE.map(q => q.msg))].slice(0, 4).join(' · ')) : ''}</td></tr>
    <tr><td>Fichiers en cache</td><td>${Object.keys(FILES).length}</td></tr>
    <tr><td>Activités</td><td>${S ? S.acts.length : 0}</td></tr></tbody></table>
    <div class="row" style="margin-top:10px">${n ? '<button data-act="dropq">Annuler les modifications en attente</button>' : ''}<button data-act="reset">Effacer les données de cet appareil</button></div></div>
   <div class="card"><h3>Installer l'app</h3><ul class="prio"><li><b>iPhone</b> : Safari → Partager → Sur l'écran d'accueil.</li><li><b>Mac</b> : Safari → Fichier → Ajouter au Dock, ou Chrome → menu → Installer Cap Diagonale.</li><li>Une fois ouverte une fois avec du réseau, elle marche hors ligne ; les modifications partent à la prochaine connexion.</li></ul></div>
  </div></div>`;
}
function vSetup() {
  return `<div class="setup card"><h2>Bienvenue</h2>
   <p>Cap Diagonale lit et écrit tes données dans ton repo GitHub privé. Renseigne-le une fois sur cet appareil.</p>
   <label class="f">Propriétaire (ton identifiant GitHub)<input id="cOwner" autocapitalize="off" autocomplete="off"></label>
   <label class="f" style="margin-top:8px">Repo<input id="cRepo" value="cap-diagonale" autocapitalize="off"></label>
   <label class="f" style="margin-top:8px">Jeton GitHub<input id="cToken" type="password" autocomplete="off" placeholder="github_pat_…"></label>
   <p class="small mut">Crée-le sur github.com → Settings → Developer settings → Fine-grained tokens : accès à ce repo seulement, Contents en lecture-écriture.</p>
   <div class="row"><button class="pri" data-act="setup">Connecter</button>${location.protocol.startsWith('http') ? '<button data-act="local">Ouvrir les fichiers locaux (lecture)</button>' : ''}</div></div>`;
}

/* ================= rendu, routes, évènements ================= */
const VIEWS = {accueil:vAccueil, planning:vPlanning, renfo:vRenfo, activites:vActivites, traces:vTraces, courses:vCourses, projets:vProjets, coach:vCoach, reglages:vReglages};
const route = () => { const h = location.hash.slice(1); return VIEWS[h] ? h : 'accueil'; };
function render() {
  const main = $('#main');
  if (!CFG.mode) { document.body.classList.remove('home'); main.innerHTML = vSetup(); $('#count').innerHTML = ''; $('#sub').textContent = ''; return; }
  if (!S) { main.innerHTML = `<div class="empty">${SYNC.busy ? 'Premier chargement des données…' : esc(SYNC.msg || 'Aucune donnée : vérifie les réglages.')}</div>` + (route() === 'reglages' ? vReglages() : ''); return; }
  const r = route();
  document.body.classList.toggle('home', r === 'accueil');
  document.querySelectorAll('nav a').forEach(a => a.classList.toggle('cur', a.getAttribute('href') === '#' + r));
  const y = window.scrollY, A = document.activeElement;
  const keep = A && A.id && main.contains(A) && /^(INPUT|TEXTAREA)$/.test(A.tagName) ? {id:A.id, v:A.value, s:A.selectionStart} : null;
  main.innerHTML = VIEWS[r]();
  renderHero();
  main.querySelectorAll('.fig.chart').forEach(drawSeason);
  if (r === 'traces') drawTraceMaps();
  if (keep) { const i = document.getElementById(keep.id); if (i) { i.value = keep.v; i.focus(); try { i.setSelectionRange(keep.s, keep.s); } catch (_) {} } }
  window.scrollTo(0, y);
}
window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });

async function saveCfg(fromSetup) {
  const v = id => ($(id) ? $(id).value.trim() : '');
  if ($('#cOwner')) { CFG.owner = v('#cOwner'); CFG.repo = v('#cRepo') || 'cap-diagonale'; CFG.token = v('#cToken'); CFG.branch = v('#cBranch') || CFG.branch || 'main'; }
  if ($('#cKey')) { CFG.anthropicKey = v('#cKey'); CFG.model = v('#cModel') || 'claude-sonnet-5-5'; }
  if (fromSetup || CFG.mode !== 'local') CFG.mode = 'github';
  if (CFG.mode === 'github' && (!CFG.owner || !CFG.token)) { toast('Propriétaire et jeton sont nécessaires'); return; }
  await idb.set('cfg', CFG); toast('Réglages enregistrés'); render(); sync();
}

document.addEventListener('click', e => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const a = b.dataset.act, d = b.dataset;
  if (a === 'st') { const cur = dayStatus(d.date).statut; const v = cur === d.v ? undefined : d.v; edit(suiviPath(d.date), {p:['jours', d.date, 'statut'], v}, `${fmtD(d.date)} : ${v ? DAY_ST[v].toLowerCase() : 'statut retiré'}`); }
  else if (a === 'editday') openDay(d.date);
  else if (a === 'cpst') { const w = weekOf(d.date), day = w && w.days.find(x => x.date === d.date), es = d.esc != null && day && escalierOf(day), s = day && (d.mu != null ? muscuStravaOf(day) : d.esc != null ? es && es[+d.esc] && escStravaOf(es[+d.esc]) : stravaOf(day)); if (s) copier(d.v === 't' ? s.titre : s.description, d.v === 't' ? 'Titre copié' : 'Description copiée'); }
  else if (a === 'saveday') saveDay(d.date);
  else if (a === 'wk') { const i = S.weeks.findIndex(w => w.mon === UI.week); UI.week = +d.v === 0 ? curWeek().mon : S.weeks[Math.max(0, Math.min(S.weeks.length - 1, i + +d.v))].mon; render(); }
  else if (a === 'savewk') { edit(suiviPath(d.week), {p:['semaines', d.week, 'note'], v: $('#wkNote').value.trim() || undefined}, `note de la semaine du ${fmtD(d.week)}`); toast('Note enregistrée'); }
  else if (a === 'exo') { const el = document.getElementById('exo-' + d.v); if (el) { el.open = true; el.scrollIntoView({behavior:'smooth', block:'start'}); } }
  else if (a === 'chg') openCharge(d.v);
  else if (a === 'savechg') saveCharge(d.v);
  else if (a === 'delchg') { if (b.dataset.c) { const s = chgOf(d.v).find(x => x.id === d.id); edit(CHG, {p:['saisies', {k:'id', v:d.id}]}, `${chgNom(d.v)} : saisie du ${s ? fmtD(s.date) : '?'} supprimée`); openCharge(d.v); } else { b.dataset.c = 1; b.textContent = 'Supprimer ?'; } }
  else if (a === 'atype') { UI.actType = d.v; UI.actN = 40; render(); }
  else if (a === 'more') { UI.actN += 60; render(); }
  else if (a === 'trg') { UI.trGroup = d.v; render(); }
  else if (a === 'trace') openTrace(d.id);
  else if (a === 'savetr') {
    const on = $('#trSeg .on'), t = S.traces.find(x => x.id === d.id);
    const m = {statut: on ? on.dataset.v : 'a_explorer', courue_le: $('#trDate').value || undefined, etoiles: $('#trNote').value ? +$('#trNote').value : undefined, commentaire: $('#trCom').value.trim() || undefined};
    if (m.courue_le && m.statut === 'a_explorer') m.statut = 'courue';
    for (const k of Object.keys(m)) if (m[k] === undefined) delete m[k];
    const ops = [{p:['traces', {k:'id', v:d.id}], m}];
    for (const k of ['courue_le', 'etoiles', 'commentaire']) if (!(k in m) && t[k] !== undefined) ops.push({p:['traces', {k:'id', v:d.id}, k]});
    edit('data/traces/index.json', ops, `trace « ${t.nom} » : ${TR_ST[m.statut].toLowerCase()}`); $('#dlg').close();
  }
  else if (a === 'gpx') downloadGpx(d.path);
  else if (a === 'refs') openRefs(d.id);
  else if (a === 'race') openRace(d.id);
  else if (a === 'saverace') { const r = S.cal.find(x => x.id === d.id); edit('data/courses/calendrier.json', {p:['courses', {k:'id', v:d.id}], m:{inscrit: $('#rIns').checked, objectif: $('#rObj').value.trim(), resultat: $('#rRes').value.trim(), notes: $('#rNotes').value}}, `course « ${r.nom} »`); $('#dlg').close(); }
  else if (a === 'addres') { const x = S.acts.find(y => String(y.id) === d.id); edit('data/courses/resultats.json', {p:['resultats', {k:'id', v:`${x.date}_${slug(x.name)}`}], v:{id:`${x.date}_${slug(x.name)}`, date:x.date, nom:x.name, km:x.km, dplus:x.dplus, temps:hm(x.min), garmin_id:x.id}}, `palmarès : ${x.name} (${x.date})`); }
  else if (a === 'newpj') openProject(null);
  else if (a === 'pj') openProject(d.id);
  else if (a === 'close') $('#dlg').close();
  else if (a === 'sync') sync();
  else if (a === 'setup') saveCfg(true);
  else if (a === 'local') { CFG.mode = 'local'; idb.set('cfg', CFG).then(() => sync()); }
  else if (a === 'savecfg') saveCfg(false);
  else if (a === 'fullsync') sync({full:true});
  else if (a === 'dropq') { if (b.dataset.c) { QUEUE = []; saveLocal(); derive(); render(); updateSync(); } else { b.dataset.c = 1; b.textContent = 'Confirmer : annuler les modifications'; } }
  else if (a === 'reset') { if (b.dataset.c) { Promise.all(['cfg','files','queue','lastSync'].map(k => idb.del(k))).then(() => location.reload()); } else { b.dataset.c = 1; b.textContent = 'Confirmer : tout effacer sur cet appareil'; } }
  else if (a === 'newdisc') { if (CFG.mode !== 'github') { toast('Connecte ton repo GitHub dans Réglages'); return; } openNewDisc(); }
  else if (a === 'ndsend') { const v = $('#ndTexte').value.trim(); if (!v) { toast('Écris ta question'); return; } COACH.via = $('#ndVia').value; newDiscussion($('#ndTheme').value, $('#ndTitre').value.trim(), v, COACH.via); $('#dlg').close(); }
  else if (a === 'disc') { COACH.open = d.id; render(); window.scrollTo(0, 0); }
  else if (a === 'discclose') { COACH.open = null; render(); }
  else if (a === 'discsend') { const v = $('#discIn').value.trim(); if (!v) return; $('#discIn').value = ''; sendMessage(d.id, v, $('#coachVia').value); }
  else if (a === 'discretry') { const x = S.disc.find(y => y.id === d.id); if ($('#coachVia').value === 'api') askDirect(d.id); else edit(discPath(d.id), [{p:['statut'], v:'en_attente'}, {p:['maj'], v:nowIso()}], `relance « ${x.titre} »`); }
  else if (a === 'ctheme') { COACH.theme = d.v; COACH.open = null; render(); }
  else if (a === 'remember') { const v = $('#memNew').value.trim(), th = $('#memTheme').value, t = S.themes.find(y => y.id === th); if (!v || !t) return; edit('data/coach/themes.json', {p:['themes', {k:'id', v:th}], m:{retenu:[...(t.retenu || []), {point:v, date:today()}]}}, `retenu en ${th}`); }
  else if (a === 'forget') { const t = S.themes.find(y => y.id === d.theme); if (b.dataset.c) { edit('data/coach/themes.json', {p:['themes', {k:'id', v:d.theme}], m:{retenu:(t.retenu || []).filter((_, i) => i !== +d.i)}}, `point oublié en ${d.theme}`); } else { b.dataset.c = 1; b.textContent = 'Oublier ?'; } }
});
document.addEventListener('change', e => {
  const t = e.target;
  if (t.id === 'wkSel') { UI.week = t.value; render(); }
  else if (t.id === 'trSt') { UI.trSt = t.value; render(); }
  else if (t.id === 'coachVia') COACH.via = t.value;
  else if (t.id === 'discTheme') edit(discPath(t.dataset.id), [{p:['theme'], v:t.value}], `discussion déplacée en ${t.value}`);
  else if (t.dataset.act === 'interet') edit('data/courses/locales.json', {p:['courses', {k:'nom', v:t.dataset.nom}], m:{interet:t.value}}, `course locale « ${t.dataset.nom} » : ${t.value || 'sans avis'}`);
});
document.addEventListener('input', e => {
  if (e.target.id === 'trQ') { UI.trQ = e.target.value; clearTimeout(render.t); render.t = setTimeout(render, 200); }
  if (e.target.id === 'coachQ') { COACH.q = e.target.value; clearTimeout(render.t); render.t = setTimeout(render, 200); }
});

/* ================= démarrage ================= */
(async function boot() {
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    // Nouvelle version publiée : le nouveau service worker prend la main, on recharge une fois pour l'afficher.
    const hadSW = !!navigator.serviceWorker.controller; let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadSW && !reloaded) { reloaded = true; location.reload(); } });
    navigator.serviceWorker.register('sw.js').then(r => document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') r.update().catch(() => {}); })).catch(() => {});
  }
  try {
    CFG = Object.assign(CFG, (await idb.get('cfg')) || {});
    FILES = (await idb.get('files')) || {};
    QUEUE = (await idb.get('queue')) || [];
    const ls = await idb.get('lastSync'); if (ls) SYNC.last = new Date(ls);
  } catch (e) { console.warn('IndexedDB indisponible', e); }
  derive(); render(); updateSync();
  if (CFG.mode) sync();
  setInterval(() => { if (CFG.mode === 'github' && navigator.onLine && document.visibilityState === 'visible') sync(); }, 15 * 60e3);
})();
}
