'use strict';
const $ = s => document.querySelector(s);
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const pcOf = n => NAMES.indexOf(n);
const noteName = m => NAMES[m % 12] + (Math.floor(m / 12) - 1);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const mmss = (t, tenth) => { t = Math.max(0, t); const s = tenth ? Math.floor(t * 10) / 10 : Math.floor(t); const m = Math.floor(s / 60); const r = s - m * 60; return m + ':' + (tenth ? r.toFixed(1).padStart(4, '0') : String(r).padStart(2, '0')); };
const plural = (n, a, b, c) => n + ' ' + (n % 10 === 1 && n % 100 !== 11 ? a : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? b : c);
const store = (k, d) => { try { return JSON.parse(localStorage.getItem('pult.' + k)) ?? d; } catch { return d; } };
const keep = (k, v) => localStorage.setItem('pult.' + k, JSON.stringify(v));

const INSTR = { vib: 'вибрафон', clar: 'кларнет', bass: 'бас', drums: 'барабаны', any: 'сам реши' };
const TIMBRE = { vib: 'Вибрафон', clar: 'Бас-кларнет', bass: 'Бас', pad: 'Мягкий пэд', drums: 'Барабаны' };
const DRUMS = [[36, 'Бочка'], [38, 'Малый'], [37, 'Стик'], [42, 'Хэт закрытый'], [46, 'Хэт открытый'], [45, 'Том']];
const DRUM_PC = [36, 37, 38, 38, 38, 45, 42, 45, 42, 45, 46, 45]; // любая другая октава клавиатуры -> те же шесть звуков
const DIMS = { vol: 'Громкость', cutoff: 'Фильтр: глуше или ярче', send_delay: 'Эхо', send_reverb: 'Отзвук зала', custom: 'Своё' };
const TRK = { lead: 'голос', witch: 'ведьмин голос', vox: 'все голоса', bass: 'бас', clar: 'кларнет', vib: 'вибрафон', drums: 'барабаны', inst: 'все инструменты', base: 'основа', mix: 'весь трек' };
const COLORS = { bass: '#6fa8dc', clar: '#dd946a', vib: '#8ccf9a', drums: '#c9a0dc', any: '#d8cf8a' };
const EXTRA = ['#7fc7c4', '#d08fb0', '#a7b56a', '#9a9be0'];

let D, takes = [], marks = [];
const ctx = new AudioContext({ latencyHint: 'interactive' });
const wake = () => { if (ctx.state === 'suspended') ctx.resume(); };
addEventListener('pointerdown', wake, true);
addEventListener('keydown', wake, true);

// ---------- связь с сервером ----------
async function api(url, body) {
  const r = await fetch(url, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' });
  const j = await r.json();
  if (!r.ok) throw Object.assign(new Error(j.error || r.status), { refused: r.status < 500 });
  return j;
}
const dirty = new Set();
function saveState() { banner(dirty.size && saveState.bad ? 'Не сохраняется: сервер не отвечает. Не закрывайте страницу и запустите «Пульт трека.bat», тогда всё допишется само.' : '', true); }
// объект сохраняется по одному запросу за раз; правки за это время уходят следующим
function save(o, delay = 0) {
  dirty.add(o); clearTimeout(o._timer);
  o._timer = setTimeout(() => push(o), delay);
}
const clean = o => Object.fromEntries(Object.entries(o).filter(([k]) => k[0] !== '_'));
async function push(o) {
  if (o._busy) { o._again = true; return; }
  o._busy = true; o._again = false; dirty.delete(o);
  try {
    if (o._mark) await api('api/marks', { op: 'save', mark: clean(o) });
    else { const r = await api('api/take', clean(o)); o.id = r.id; o.created = r.created; }
    saveState.bad = false;
  } catch (e) {
    dirty.add(o);
    if (e.refused) toast('Сервер не сохранил изменение: ' + e.message);
    else { saveState.bad = true; o._timer = setTimeout(() => push(o), 3000); }
  }
  o._busy = false; saveState();
  if (o._gone) return remove(o);
  if (o._again) push(o);
}
async function remove(o) {
  o._gone = true; clearTimeout(o._timer);
  if (o._busy) return;
  dirty.delete(o);
  try {
    if (o._mark) await api('api/marks', { op: 'delete', id: o.id });
    else if (o.id) await api('api/take/delete', { id: o.id });
  } catch (e) { if (!e.refused) setTimeout(() => o._gone && remove(o), 3000); }
}
addEventListener('beforeunload', e => { if (dirty.size) { for (const o of dirty) push(o); e.preventDefault(); } });

function banner(text, bad) {
  const b = $('#banner');
  if (!text && D && D.demo) { text = 'Партии и фразы на ленте выдуманы для примера. Настоящие появятся со следующей сборкой.'; bad = false; }
  b.textContent = text; b.hidden = !text; b.classList.toggle('bad', !!bad);
}
function toast(text, label, fn) {
  const t = $('#toast'); t.textContent = text; t.hidden = false;
  if (label) { const b = document.createElement('button'); b.textContent = label; b.onclick = () => { t.hidden = true; fn(); }; t.append(b); }
  clearTimeout(toast.t); toast.t = setTimeout(() => t.hidden = true, label ? 8000 : 4500);
}

// ---------- доли ----------
function beatToTime(b) {
  const B = D.beats, n = B.length, i = clamp(Math.floor(b), 0, n - 2);
  return B[i] + (b - i) * (B[i + 1] - B[i]);
}
function timeToBeat(t) {
  const B = D.beats; let lo = 0, hi = B.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; B[m] <= t ? lo = m : hi = m; }
  return lo + (t - B[lo]) / (B[lo + 1] - B[lo]);
}
const barAt = t => Math.floor((timeToBeat(t) + 1e-4) / D.barBeats);
const barTime = b => beatToTime(b * D.barBeats);
function snap(t, q) { // q: 8 или 16; доля трека = четверть, значит восьмая = 1/2 доли, шестнадцатая = 1/4
  const k = q / 4; return Math.max(0, beatToTime(Math.round(timeToBeat(t) * k) / k));
}
function chordAt(t) {
  const r = D.roots && D.roots[barAt(t)]; if (!r) return null;
  const sc = D.key.scale.map(pcOf), i = sc.indexOf(pcOf(r));
  if (i < 0) return { name: r, pcs: [pcOf(r), (pcOf(r) + 7) % 12] };
  const pcs = [sc[i], sc[(i + 2) % 7], sc[(i + 4) % 7]], th = (pcs[1] - pcs[0] + 12) % 12, fi = (pcs[2] - pcs[0] + 12) % 12;
  return { name: r + (fi === 6 ? 'dim' : th === 3 ? 'm' : ''), pcs };
}

// ---------- звуковой тракт ----------
const master = ctx.createGain(); master.connect(ctx.destination);
const live = ctx.createGain(); live.connect(master);
function noise(sec, fade) {
  const b = ctx.createBuffer(2, ctx.sampleRate * sec, ctx.sampleRate);
  for (let c = 0; c < 2; c++) { const x = b.getChannelData(c); for (let i = 0; i < x.length; i++) x[i] = (Math.random() * 2 - 1) * (fade ? Math.pow(1 - i / x.length, 3) : 1); }
  return b;
}
const NOISE = noise(1, false);
const delay = ctx.createDelay(4), fb = ctx.createGain(), reverb = ctx.createConvolver();
fb.gain.value = .45; delay.connect(fb).connect(delay); delay.connect(master);
reverb.buffer = noise(2.8, true); reverb.connect(master);
const NEUTRAL = { vol: 1, cutoff: 1, send_delay: 0, send_reverb: 0 };
const toParam = { vol: v => v * v, cutoff: v => 100 * Math.pow(200, v), send_delay: v => v, send_reverb: v => v };
function chain(out) { // фильтр -> громкость -> выход, посылы после громкости
  const f = ctx.createBiquadFilter(), g = ctx.createGain(), sd = ctx.createGain(), sr = ctx.createGain();
  f.type = 'lowpass'; f.frequency.value = 20000; f.Q.value = .5; sd.gain.value = 0; sr.gain.value = 0;
  f.connect(g); g.connect(out); g.connect(sd).connect(delay); g.connect(sr).connect(reverb);
  return { input: f, out: g, vol: g.gain, cutoff: f.frequency, send_delay: sd.gain, send_reverb: sr.gain };
}
const all = chain(master);     // весь трек
const tracks = {};             // id -> {def, on, buf, chain, sw, src}

function route(trk) { // на какой из имеющихся дорожек слышно назначение
  if (trk === 'mix') return 'all';
  if (tracks[trk]) return trk;
  const alt = trk === 'lead' || trk === 'witch' ? 'vox' : trk === 'vox' || trk === 'base' ? trk : 'inst';
  return tracks[alt] ? alt : null;
}
const chainOf = r => r === 'all' ? all : r && tracks[r].chain;
function loadTrack(tr) {
  return tr.loading ||= (async () => {
    const r = await fetch('data/' + tr.def.file + '?v=' + encodeURIComponent(D.exported || ''));
    if (!r.ok) throw new Error(tr.def.file);
    tr.buf = await ctx.decodeAudioData(await r.arrayBuffer());
  })().catch(() => { tr.loading = null; toast('Не загрузилась дорожка «' + tr.def.name + '»'); });
}
// отдельная дорожка перекрывает общую: если есть lead, то «Голоса» при ней замолкают только по выбору человека
function setTracks(ids) {
  for (const [id, tr] of Object.entries(tracks)) {
    tr.on = ids.includes(id); tr.btn.setAttribute('aria-pressed', tr.on);
    tr.sw.gain.setTargetAtTime(tr.on ? 1 : 0, ctx.currentTime, .015);
    if (tr.on && T.playing && !tr.src) loadTrack(tr).then(() => T.playing && !tr.src && startSrc(tr));
  }
  heardHint();
}
const onIds = () => Object.keys(tracks).filter(i => tracks[i].on);
const stemIds = () => Object.keys(tracks).filter(i => ['base', 'vox', 'inst'].includes(i));
function clickTrack(id) {
  if (id === 'mix') return setTracks(['mix']);
  let ids = onIds().filter(i => i !== 'mix');
  ids = ids.includes(id) ? ids.filter(i => i !== id) : [...ids, id];
  setTracks(ids.length ? ids : ['mix']);
}

// ---------- голоса синтеза ----------
const REED = ctx.createPeriodicWave(new Float32Array(9), new Float32Array([0, 1, .06, .55, .05, .3, .03, .14, .02]));
function voice(kind, m, v, when, dest) {
  when = Math.max(when, ctx.currentTime);
  const out = ctx.createGain(), rel = ctx.createGain(); out.connect(rel).connect(dest);
  const f = 440 * Math.pow(2, (m - 69) / 12), srcs = [];
  const osc = (type, freq, to, det = 0) => { const o = ctx.createOscillator(); type.length ? o.type = type : o.setPeriodicWave(type); o.frequency.value = freq; o.detune.value = det; o.connect(to); o.start(when); srcs.push(o); return o; };
  const g = x => { const n = ctx.createGain(); n.gain.value = x; return n; };
  const env = (p, peak, att, sus, dec) => { p.setValueAtTime(0, when); p.linearRampToValueAtTime(peak, when + att); p.setTargetAtTime(sus, when + att, dec); };
  let release = .08, life = 0;
  if (kind === 'drums') {
    const hit = (type, freq, vol, dec) => { const n = ctx.createBufferSource(); n.buffer = NOISE; n.loop = true; const fl = ctx.createBiquadFilter(); fl.type = type; fl.frequency.value = freq; const e = g(0); n.connect(fl).connect(e).connect(out); env(e.gain, vol, .001, 0, dec); n.start(when, Math.random() * .5); srcs.push(n); };
    const tone = (a, b, vol, dec, type = 'sine') => { const e = g(0); const o = osc(type, a, e); e.connect(out); o.frequency.setValueAtTime(a, when); o.frequency.exponentialRampToValueAtTime(b, when + .07); env(e.gain, vol, .001, 0, dec); };
    out.gain.value = v;
    if (m === 36) { tone(150, 48, 1.1, .13); life = .8; }
    else if (m === 38) { tone(230, 170, .5, .05); hit('highpass', 1500, .55, .06); life = .5; }
    else if (m === 37) { tone(1700, 1500, .3, .012, 'triangle'); hit('bandpass', 2300, .5, .012); life = .2; }
    else if (m === 42) { hit('highpass', 7500, .4, .022); life = .25; }
    else if (m === 46) { hit('highpass', 7000, .4, .13); life = .9; }
    else { tone(170, 95, .9, .13); life = .8; }
  } else if (kind === 'vib') {
    const a = g(0), b = g(0); osc('sine', f, a); osc('sine', f * 4, b); a.connect(out); b.connect(out);
    env(a.gain, .5 * v, .003, 0, 1.1); env(b.gain, .16 * v * v, .002, 0, .14);
    const l = g(.18); osc('sine', 5, l); l.connect(out.gain); release = .12;
  } else if (kind === 'clar') {
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 500 + f * 2 + 1800 * v;
    const o = osc(REED, f, lp); lp.connect(out); env(out.gain, .32 * (.3 + .7 * v), .045, .26 * (.3 + .7 * v), .3);
    const l = g(0); osc('sine', 4.8, l); l.connect(o.detune); l.gain.setValueAtTime(0, when + .25); l.gain.linearRampToValueAtTime(9, when + .8);
  } else if (kind === 'bass') {
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(300 + 900 * v, when); lp.frequency.setTargetAtTime(260, when, .15);
    osc('sawtooth', f, lp); lp.connect(out); osc('sine', f, out); env(out.gain, .5 * v, .006, .36 * v, .4); release = .06;
  } else {
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 500 + 1500 * v; lp.connect(out);
    osc('sawtooth', f, lp, -8); osc('sawtooth', f, lp, 7); osc('triangle', f / 2, lp); env(out.gain, .16 * (.3 + .7 * v), .25, .15 * (.3 + .7 * v), .5); release = .35;
  }
  srcs[0].onended = () => rel.disconnect();
  const stop = t => srcs.forEach(s => s.stop(t));
  if (life) stop(when + life);
  return { off(t) { if (life) return; t = Math.max(t, ctx.currentTime); rel.gain.setTargetAtTime(0, t, release); stop(t + release * 7); } };
}
function click(when, strong, dest) {
  when = Math.max(when, ctx.currentTime);
  const o = ctx.createOscillator(), g = ctx.createGain(); o.frequency.value = strong ? 1760 : 1175;
  g.gain.setValueAtTime(strong ? .4 : .22, when); g.gain.exponentialRampToValueAtTime(.001, when + .05);
  o.connect(g).connect(dest); o.start(when); o.stop(when + .06);
}

// ---------- транспорт ----------
const T = { playing: false, pos: 0, startCtx: 0, startPos: 0, loop: null, token: 0, run: null, s: null };
let loop = null, metro = store('metro', false);
function place(ct) {
  const e = ct - T.startCtx; let p = T.startPos + e, lap = 0;
  if (T.loop && p >= T.loop[1]) { const [a, b] = T.loop; lap = Math.floor((p - a) / (b - a)); p -= lap * (b - a); }
  return { p, lap, e };
}
// какой момент звука человек слышал в момент perf (performance.now): так игра ложится на то, что звучало в ушах
function heard(perf = performance.now()) {
  const now = performance.now(), top = ctx.currentTime + (perf - now) / 1000, ts = ctx.getOutputTimestamp ? ctx.getOutputTimestamp() : null;
  if (ts && ts.contextTime > 0 && now - ts.performanceTime < 1000) {
    const h = ts.contextTime + (perf - ts.performanceTime) / 1000;
    if (h <= top + .02 && h > top - .6) return h;
  }
  return top - (ctx.outputLatency || ctx.baseLatency || 0);
}
const now = () => T.playing ? clamp(place(heard()).p, 0, D.duration) : T.pos;

function startSrc(tr) {
  if (!tr.buf) return;
  const s = ctx.createBufferSource(); s.buffer = tr.buf; s.connect(tr.chain.input);
  if (T.loop) { s.loop = true; s.loopStart = T.loop[0]; s.loopEnd = T.loop[1]; }
  const when = Math.max(T.startCtx, ctx.currentTime + .03);
  s.start(when, place(when).p); tr.src = s;
}
async function play(from, lead = 0) {
  halt(); const tok = ++T.token;
  await ctx.resume();
  const need = onIds().map(i => tracks[i]).filter(t => !t.buf);
  if (need.length) { $('#play').textContent = 'Загружаю'; await Promise.all(need.map(loadTrack)); }
  if (tok !== T.token) return false;
  from = clamp(from, 0, D.duration - .05);
  T.loop = loop && from < loop[1] - .02 ? [...loop] : null;
  T.startPos = from; T.startCtx = ctx.currentTime + .08 + lead; T.playing = true;
  T.run = ctx.createGain(); T.run.connect(master);
  T.s = { c: T.startCtx, p: from }; // планировщик ведёт позицию сам: на границе петли не бывает ошибки округления
  const b = Math.max(1, timeToBeat(from)); delay.delayTime.value = .75 * (beatToTime(b + 1) - beatToTime(b));
  onIds().forEach(i => startSrc(tracks[i]));
  T.gains = new Map(); schedule(); ui(); return true;
}
function halt() {
  T.token++;
  if (!T.playing) { ui(); return; }
  T.pos = clamp(place(heard()).p, 0, D.duration); T.playing = false;
  const r = T.run; r.gain.setTargetAtTime(0, ctx.currentTime, .01); setTimeout(() => r.disconnect(), 150);
  for (const tr of Object.values(tracks)) if (tr.src) { tr.src.stop(); tr.src = null; }
  knobLive = null; neutral(); ui();
}
function neutral() {
  for (const c of [all, ...Object.values(tracks).map(t => t.chain)]) for (const d in NEUTRAL) {
    c[d].cancelScheduledValues(ctx.currentTime); c[d].setTargetAtTime(toParam[d](NEUTRAL[d]), ctx.currentTime, .02);
  }
}
const qt = (t, n) => { // время ноты с учётом выравнивания; исходное не меняется
  if (!t.quantize || t.quantize === 'none') return n.t;
  let x = snap(n.t, +t.quantize); if (t.loop && x >= t.loop[1] - .01) x = t.loop[0]; return x;
};
const timbreOf = t => t.instrument === 'any' ? (t.timbre || 'pad') : t.instrument;
const curveAt = (pts, p) => {
  if (!pts.length || p < pts[0].t - .05 || p > pts[pts.length - 1].t + .05) return null;
  let i = 0; while (i < pts.length - 1 && pts[i + 1].t <= p) i++;
  const a = pts[i], b = pts[i + 1]; return !b || p <= a.t ? a.v : a.v + (b.v - a.v) * (p - a.t) / (b.t - a.t);
};
function schedule() {
  if (!T.playing) return;
  const end = ctx.currentTime + .13, s = T.s;
  while (s.c < end) {
    let len = end - s.c, wrap = false;
    if (T.loop && T.loop[1] - s.p <= len) { len = T.loop[1] - s.p; wrap = true; }
    windowOf(s.p, s.p + len, s.c);
    s.c += len; s.p = wrap ? T.loop[0] : s.p + len;
  }
}
function windowOf(p0, p1, c) {
  const E = 1e-7, inside = t => t >= p0 - E && t < p1 - E, limit = T.loop ? T.loop[1] : D.duration;
  if (metro) for (let b = Math.max(0, Math.floor(timeToBeat(p0))); b < D.beats.length && D.beats[b] < p1; b++) if (inside(D.beats[b])) click(c + D.beats[b] - p0, b % D.barBeats === 0, T.run);
  const val = new Map(); // "дорожка/параметр" -> значение
  for (const t of takes) {
    if (!t.on || t._new) continue;
    if (t.kind === 'curve') {
      const [d, k] = t.target.split(':'); if (d === 'custom') continue;
      const v = curveAt(t.points, p1), r = route(k); if (v === null || !r) continue;
      const key = r + '/' + d, was = val.get(key);
      val.set(key, was === undefined ? v : d === 'vol' ? was * v : d === 'cutoff' ? Math.min(was, v) : Math.max(was, v));
    } else for (const n of t.notes) {
      const at = qt(t, n);
      if (inside(at)) { const w = c + at - p0; voice(timbreOf(t), n.m, n.v, w, T.run).off(w + Math.min(n.d, Math.max(.05, limit - at))); }
    }
  }
  if (knobLive) val.set(knobLive.key, knobLive.v);
  for (const key of new Set([...T.gains.keys(), ...val.keys()])) {
    const [r, d] = key.split('/'), par = chainOf(r)[d], x = toParam[d](val.get(key) ?? NEUTRAL[d]);
    if (T.gains.get(key) === x) continue;
    par.setTargetAtTime(x, Math.max(c, ctx.currentTime), .015); T.gains.set(key, x);
  }
}
setInterval(() => {
  if (!T.playing) return;
  if (R) R.tick();
  if (!T.loop && place(heard()).p >= D.duration - .02) { stop(); T.pos = 0; return; }
  schedule();
}, 25);
function stop() { if (R) finishRec(); else halt(); }
function toggle() { T.playing ? stop() : play(T.pos >= D.duration - .1 ? 0 : T.pos); }
function seek(t) {
  if (R) return;
  t = clamp(t, 0, D.duration); if (T.playing) play(t); else { T.token++; T.pos = t; } ui();
}
function setLoop(l) {
  if (R) return;
  loop = l; $('#loopOff').hidden = !l; draw(); markBtn();
  if (l) seek(l[0]); else if (T.playing) play(now());
}

// ---------- запись ----------
let R = null, mode = store('mode', 'notes');
const EARLY = .07;
async function startRec() {
  if (R) return finishRec();
  if (mode === 'curve') {
    const [, k] = target().split(':');
    if (dimSel.value !== 'custom' && route(k) && route(k) !== 'all' && !tracks[route(k)].on) { setTracks([...new Set([...stemIds(), route(k)])]); toast('Включил отдельные дорожки, чтобы было слышно, что делает ручка'); }
  }
  const from = loop ? loop[0] : Math.max(0, barTime(Math.max(0, barAt(now())))), b0 = Math.round(timeToBeat(from) * 1000) / 1000;
  const clicks = []; for (let i = D.barBeats; i > 0; i--) clicks.push(from - beatToTime(Math.ceil(b0) - i)); // за сколько секунд до начала
  const rec = { from, kind: mode, notes: [], open: new Map(), pts: [], lap: 0, clicks, count: 0 };
  if (!await play(from, clicks[0])) return;
  rec.loop = T.loop; rec.L = T.loop ? T.loop[1] - T.loop[0] : D.duration - from;
  rec.v0 = knobKnown.get(cc);
  clicks.forEach((x, i) => click(T.startCtx - x, i === 0, T.run));
  rec.at = perf => { // место в записи: номер круга и смещение от его начала
    let e = heard(perf) - T.startCtx; const raw = e;
    if (e < -.2) return null;
    let lap = Math.max(0, rec.loop ? Math.floor(e / rec.L) : 0), off = Math.max(0, e - lap * rec.L);
    return { e: Math.max(0, raw), lap, off };
  };
  rec.on = (m, v, perf) => {
    const a = rec.at(perf); if (!a) return; rec.close(m, perf);
    if (rec.loop && rec.L - a.off < EARLY) { a.lap++; a.off = 0; } // чуть раньше границы: это уже первая доля нового круга
    rec.open.set(m, { ...a, m, v });
  };
  rec.end = (n, e) => { rec.open.delete(n.m); n.d = clamp(e - n.lap * rec.L - n.off, .04, Math.max(.04, rec.L - n.off)); rec.notes.push(n); };
  rec.close = (m, perf) => { const n = rec.open.get(m); if (n) rec.end(n, heard(perf) - T.startCtx); };
  rec.knob = (v, perf) => { const a = rec.at(perf); if (!a) rec.v0 = v; else rec.pts.push({ ...a, v }); };
  rec.tick = () => {
    const e = heard() - T.startCtx; rec.count = e < 0 ? clicks.filter(x => x <= -e + .02).length || 1 : 0;
    while (rec.loop && e > (rec.lap + 1) * rec.L + .06) finishLap(rec, rec.lap++, Infinity);
  };
  R = rec; ui();
}
function finishLap(rec, k, e) {
  for (const n of [...rec.open.values()]) if (n.lap === k) rec.end(n, Math.min(e, (k + 1) * rec.L));
  const base = { name: 'Дубль ' + (1 + Math.max(0, ...takes.map(t => +(/^Дубль (\d+)/.exec(t.name) || [0, 0])[1]))), wish: '', created: null, loop: rec.loop, build: D.build, on: false, _new: true };
  let t;
  const r4 = x => Math.round(x * 1e4) / 1e4;
  if (rec.kind === 'curve') {
    const p = rec.pts.filter(x => x.lap === k && x.e < e); if (!p.length) return;
    const last = rec.loop ? Math.min(rec.L, e - k * rec.L) : Math.min(e, rec.L);
    const points = thin(p, rec.v0, last).map(x => ({ t: r4(rec.from + x.t), v: Math.round(x.v * 1e3) / 1e3 }));
    rec.v0 = p[p.length - 1].v;
    t = { ...base, kind: 'curve', target: target(), cc, points };
  } else {
    const n = rec.notes.filter(x => x.lap === k && k * rec.L + x.off < e).sort((a, b) => a.off - b.off); if (!n.length) return;
    t = { ...base, kind: 'notes', instrument: TIMBRE[timbre] && INSTR[timbre] ? timbre : 'any', timbre, quantize: 'none',
      notes: n.map(x => ({ t: r4(rec.from + x.off), d: r4(x.d), m: x.m, v: Math.round(x.v * 1e3) / 1e3 })) };
  }
  delete t.created; takes.push(t); save(t); rec.last = t; takeList(); draw();
}
// не чаще 30 точек в секунду; там, где ручка стояла, ставится точка перед новым движением, чтобы кривая не поплыла
function thin(p, v0, last) {
  const S = 1 / 30, out = [{ t: 0, v: v0 ?? p[0].v }]; let pend = null, cur = out[0].v;
  for (const x of p) {
    const l = out[out.length - 1];
    if (x.off - l.t < S) { pend = x.v; cur = x.v; continue; }
    if (pend !== null) { l.t + S < x.off ? out.push({ t: l.t + S, v: pend }) : 0; pend = null; }
    const q = out[out.length - 1];
    if (x.off - q.t > .1) out.push({ t: x.off - S, v: cur });
    if (x.off - out[out.length - 1].t >= S - 1e-9) out.push({ t: x.off, v: x.v }); else pend = x.v;
    cur = x.v;
  }
  const l = out[out.length - 1];
  if (last - l.t > S) { if (cur !== l.v) out.push({ t: l.t + S, v: cur }); if (last - out[out.length - 1].t >= S) out.push({ t: last, v: cur }); }
  else l.v = cur;
  return out;
}
function finishRec() {
  const rec = R; if (!rec) return;
  const e = heard() - T.startCtx;
  R = null;
  if (e > 0) for (let k = rec.lap, z = rec.loop ? Math.floor(e / rec.L) : 0; k <= z; k++) finishLap(rec, k, e);
  halt(); T.pos = rec.from;
  for (const t of takes) delete t._new;
  if (rec.last) { rec.last.on = true; save(rec.last); toast(rec.last.name + ' записан. Нажмите «Играть», чтобы услышать его с треком.'); }
  else toast(rec.kind === 'curve' ? 'Дубль не записан: ручка не двигалась' : 'Дубль не записан: не было ни одной ноты');
  takeList(); draw(); ui();
}

// ---------- игра ----------
let timbre = store('timbre', 'vib'), pedal = false, octave = 0;
const held = new Map(), sus = new Set();
const norm = m => timbre !== 'drums' || DRUMS.some(d => d[0] === m) ? m : DRUM_PC[m % 12];
function noteOn(m, v, perf) {
  m = norm(m); if (m < 0 || m > 127) return;
  if (held.has(m)) { held.get(m).off(ctx.currentTime); if (R) R.close(m, perf); }
  sus.delete(m); held.set(m, voice(timbre, m, v, ctx.currentTime, live));
  if (R && R.kind === 'notes') R.on(m, v, perf);
  light(m, true);
  if (ctx.state === 'suspended') state('Щёлкните мышью в любом месте страницы, и появится звук.', 'bad');
}
function noteOff(m, perf) {
  m = norm(m); light(m, false); if (!held.has(m)) return;
  if (pedal) { sus.add(m); return; }
  held.get(m).off(ctx.currentTime); held.delete(m); if (R) R.close(m, perf);
}
function setPedal(on, perf) { pedal = on; if (!on) { for (const m of [...sus]) { sus.delete(m); noteOffKeep(m, perf); } } }
function noteOffKeep(m, perf) { const v = held.get(m); if (v) { v.off(ctx.currentTime); held.delete(m); if (R) R.close(m, perf); } }
function allOff() { const p = performance.now(); pedal = false; sus.clear(); for (const m of [...held.keys()]) { light(m, false); noteOffKeep(m, p); } typed.clear(); }

// ---------- ручка ----------
const knobKnown = new Map();
let cc = store('cc', null), learning = false, knobLive = null, faderV = 1;
const target = () => dimSel.value === 'custom' ? 'custom:' + $('#custom').value.trim() : dimSel.value + ':' + trkSel.value;
const knobName = c => c === null ? 'мышь' : c === 'pb' ? 'колесо высоты тона' : 'ручка № ' + c;
function knob(id, v, perf) {
  knobKnown.set(id, v);
  if (mode !== 'curve') return;
  if (learning || (cc === null && id !== null && !(R && R.pts.length))) { if (id === null) return moveKnob(v, perf); cc = id; learning = false; keep('cc', cc); knobText(); }
  if (id !== cc && id !== null) return;
  if (id === null && cc !== null) { if (R) return; cc = null; knobText(); }
  moveKnob(v, perf);
}
function moveKnob(v, perf) {
  faderV = v; paintFader(); if (R && R.kind === 'curve') R.knob(v, perf);
  const [d, k] = target().split(':'), r = d === 'custom' ? null : route(k);
  if (r && r !== 'all' && !tracks[r].on) { setTracks(stemIds()); toast('Включил раздельные дорожки, чтобы ручку было слышно.'); } // иначе ручка крутит дорожку, которая молчит
  if (T.playing && r) knobLive = { key: r + '/' + d, v };
}
function paintFader() { $('#faderFill').style.height = faderV * 100 + '%'; $('#faderVal').textContent = Math.round(faderV * 100); }
function knobText() {
  $('#knob').textContent = learning ? 'Поверните нужную ручку на клавиатуре.' : cc === null ? 'Поверните любую ручку на клавиатуре, и пульт её запомнит.' : 'Пульт слушает: ' + knobName(cc) + '.';
  $('#learn').hidden = cc === null || learning;
}

// ---------- MIDI ----------
let access = null, midiId = store('midi', 'all'), lastMidi = 0;
function state(text, cls) { const s = $('#midiState'); s.textContent = text; s.className = 'state ' + (cls || ''); }
function handleMidi(data, perf) {
  const [st, a, b = 0] = data, c = st & 0xF0;
  if (c === 0x90 && b > 0) noteOn(a, b / 127, perf);
  else if (c === 0x80 || c === 0x90) noteOff(a, perf);
  else if (c === 0xB0 && a === 64) setPedal(b >= 64, perf);
  else if (c === 0xB0 && a < 120) knob(a, b / 127, perf);
  else if (c === 0xE0) knob('pb', (a | b << 7) / 16383, perf);
}
function initMidi() {
  if (!navigator.requestMIDIAccess) { state('Этот браузер не работает с MIDI-клавиатурой. Откройте пульт в Chrome или Edge.', 'bad'); return; }
  state('Если браузер спросит про MIDI-устройства, нажмите «Разрешить».');
  navigator.requestMIDIAccess().then(a => { access = a; a.onstatechange = midiList; midiList(); },
    () => state('Браузер не дал доступ к MIDI. Нажмите на значок слева от адреса, разрешите MIDI-устройства и обновите страницу.', 'bad'));
}
function midiList() {
  const ins = [...access.inputs.values()].filter(i => i.state === 'connected'), sel = $('#midi');
  sel.replaceChildren(new Option(ins.length ? 'Любая подключённая' : 'Не найдена', 'all'), ...ins.map(i => new Option(i.name, i.id)));
  sel.value = ins.some(i => i.id === midiId) ? midiId : 'all'; sel.disabled = !ins.length;
  if (!ins.length) { state('MIDI-клавиатура не найдена. Подключите её по USB или играйте буквами на обычной клавиатуре.', 'bad'); return; }
  state((ins.length > 1 ? 'Подключено устройств: ' + ins.length : 'Подключено: ' + ins[0].name) + '. Нажмите клавишу, и она загорится на экране.', 'ok');
  for (const i of ins) {
    const chosen = () => sel.value === 'all' || sel.value === i.id;
    i.onmidimessage = e => { if (chosen()) handleMidi(e.data, e.timeStamp || performance.now()); };
    if (i.connection !== 'open') i.open().catch(() => state('Клавиатуру «' + i.name + '» заняла другая программа. Закройте её и обновите страницу.', 'bad'));
  }
}

// ---------- обычная клавиатура ----------
const LET = { KeyA: 0, KeyW: 1, KeyS: 2, KeyE: 3, KeyD: 4, KeyF: 5, KeyT: 6, KeyG: 7, KeyY: 8, KeyH: 9, KeyU: 10, KeyJ: 11, KeyK: 12, KeyO: 13, KeyL: 14, KeyP: 15, Semicolon: 16 };
const PADK = { KeyA: 36, KeyS: 38, KeyD: 37, KeyF: 42, KeyG: 46, KeyH: 45 };
const typed = new Map();
const ROOT = { vib: 60, clar: 48, bass: 36, pad: 48 };
const inText = e => e.target.matches && e.target.matches('input[type=text],textarea');
addEventListener('keydown', e => {
  if (!D || e.ctrlKey || e.metaKey || e.altKey) return;
  if (inText(e)) { if (e.code === 'Enter' || e.code === 'Escape') e.target.blur(); return; }
  const c = e.code;
  if (c === 'Space') { e.preventDefault(); if (!e.repeat) toggle(); }
  else if (c === 'Home') { e.preventDefault(); seek(0); }
  else if (c === 'Escape') setLoop(null);
  else if (e.repeat) { if (c in LET) e.preventDefault(); }
  else if (c === 'KeyR') startRec();
  else if (c === 'KeyM') { e.preventDefault(); addMark(); }
  else if (c === 'KeyZ' || c === 'KeyX') { allOff(); octave = clamp(octave + (c === 'KeyX' ? 1 : -1), -2, 2); keysHint(); }
  else {
    const m = timbre === 'drums' ? PADK[c] : c in LET ? ROOT[timbre] + 12 * octave + LET[c] : undefined;
    if (m !== undefined && !typed.has(c)) { e.preventDefault(); typed.set(c, m); noteOn(m, .75, e.timeStamp); }
  }
});
addEventListener('keyup', e => { if (typed.has(e.code)) { const m = typed.get(e.code); typed.delete(e.code); noteOff(m, e.timeStamp); } });
addEventListener('blur', allOff);
// после щелчка кнопка или список не должны перехватывать пробел и буквы
addEventListener('click', e => { const b = e.target.closest('button,input[type=checkbox],input[type=range]'); if (b && e.detail) b.blur(); });
addEventListener('change', e => { if (e.target.matches('select,input[type=range],input[type=checkbox]')) e.target.blur(); });

// ---------- клавиши на экране ----------
const LO = 24, HI = 96, keyEl = new Map();
function buildKeys() {
  const kb = $('#kb'), white = []; for (let m = LO; m <= HI; m++) if (!NAMES[m % 12].includes('#')) white.push(m);
  const w = 100 / white.length; let i = 0;
  for (let m = LO; m <= HI; m++) {
    const b = NAMES[m % 12].includes('#'), k = document.createElement('div');
    k.className = 'key ' + (b ? 'b' : 'w'); k.style.left = (b ? i * w - w * .31 : i * w) + '%'; k.style.width = (b ? w * .62 : w) + '%';
    if (!b) i++;
    k.innerHTML = '<i></i><span></span>'; k.dataset.m = m; kb.append(k); keyEl.set(m, k);
  }
  press(kb, e => e.target.closest('.key')?.dataset.m);
  for (const [m, n] of DRUMS) { const p = document.createElement('button'); p.dataset.m = m; p.innerHTML = n + '<small>' + Object.keys(PADK).find(k => PADK[k] === m).slice(3) + '</small>'; $('#pads').append(p); }
  press($('#pads'), e => e.target.closest('button')?.dataset.m);
}
function press(el, find) {
  let cur = null;
  el.addEventListener('pointerdown', e => { const m = find(e); if (m) { e.preventDefault(); cur = +m; noteOn(cur, .75, e.timeStamp); } });
  addEventListener('pointerup', e => { if (cur !== null) { noteOff(cur, e.timeStamp); cur = null; } });
}
function light(m, on) { (timbre === 'drums' ? $(`#pads [data-m="${m}"]`) : keyEl.get(m))?.classList.toggle('down', on); }
let shown = '';
function paintKeys() {
  const c = chordAt(R && R.count ? R.from + .05 : now()), sig = (c ? c.name : '') + timbre + octave; if (sig === shown) return; shown = sig;
  const sc = D.key.scale.map(pcOf);
  for (const [m, k] of keyEl) {
    const pc = m % 12, inC = !!c && c.pcs.includes(pc);
    k.classList.toggle('scale', sc.includes(pc)); k.classList.toggle('chord', inC);
    k.lastChild.textContent = pc === 0 ? noteName(m) : inC ? NAMES[pc] : '';
    const l = timbre === 'drums' ? undefined : Object.keys(LET).find(x => ROOT[timbre] + 12 * octave + LET[x] === m);
    k.firstChild.textContent = l ? (l === 'Semicolon' ? ';' : l.slice(3)) : '';
  }
  $('#chord').innerHTML = timbre === 'drums' ? '' : (c ? `Сейчас аккорд <b>${c.name}</b>: ${c.pcs.map(p => NAMES[p]).join(', ')}` : '');
}
function keysHint() {
  $('#keysHint').textContent = timbre === 'drums' ? 'Буквы A S D F G H играют барабаны.' : `Жёлтые клавиши входят в аккорд, светлые — в лад (${D.key.name}). С обычной клавиатуры играйте буквами, которые подписаны на клавишах; Z и X сдвигают октаву.`;
  $('#kb').hidden = timbre === 'drums'; $('#pads').hidden = timbre !== 'drums'; shown = '';
}

// ---------- лента ----------
const cv = $('#base'), ov = $('#over'), G = 128, V = { t0: 0, pps: 1 };
let W = 0, rows = [], dirtyDraw = true;
const X = t => G + (t - V.t0) * V.pps, tAt = x => V.t0 + (x - G) / V.pps;
const draw = () => { dirtyDraw = true; };
const minPps = () => (W - G) / D.duration;
function clampView() { V.pps = clamp(V.pps, minPps(), 500); V.t0 = clamp(V.t0, 0, Math.max(0, D.duration - (W - G) / V.pps)); }
function layout() {
  rows = []; let y = 0; const add = (type, h, label, o = {}) => { rows.push({ type, y, h, label, ...o }); y += h; };
  add('ruler', 40, 'Время и такты'); add('marks', 26, 'Замечания'); add('sections', 28, 'Разделы'); add('wave', 58, 'Волна');
  if (D.roots?.length) add('roots', 26, 'Аккорды');
  for (const who of [...new Set((D.phrases || []).map(p => p.who || 'Голос'))]) add('phrases', 26, who, { who });
  (D.parts || []).forEach((p, i) => add('notes', p.id === 'drums' ? 50 : 40, p.name, { notes: p.notes, drums: p.id === 'drums', color: COLORS[p.id] || EXTRA[i % 4] }));
  for (const t of takes) add(t.kind === 'curve' ? 'curve' : 'notes', t.instrument === 'drums' ? 50 : 38, t.name, { take: t, drums: t.instrument === 'drums', color: '#e6c35c' });
  return y;
}
function size() {
  const h = layout(), r = devicePixelRatio || 1, was = W; W = $('#timeline').clientWidth;
  for (const c of [cv, ov]) if (c.width !== Math.round(W * r) || c.height !== Math.round(h * r)) { c.width = Math.round(W * r); c.height = Math.round(h * r); c.style.width = W + 'px'; c.style.height = h + 'px'; }
  if (was !== W && (!was || V.pps <= (was - G) / D.duration * 1.001)) V.pps = 0;
  clampView();
}
const fit = (g, s, w) => { if (w < 14) return ''; if (g.measureText(s).width <= w) return s; while (s && g.measureText(s + '…').width > w) s = s.slice(0, -1); return s ? s + '…' : ''; };
const HUES = [38, 200, 150, 280, 95, 340, 225, 15, 175, 310];
function render() {
  size(); const r = devicePixelRatio || 1, g = cv.getContext('2d'), H = cv.height / r; g.setTransform(r, 0, 0, r, 0, 0);
  g.fillStyle = '#171a20'; g.fillRect(0, 0, W, H); g.textBaseline = 'middle';
  const font = (n, b) => g.font = (b ? '600 ' : '') + n + 'px "Segoe UI",sans-serif'; font(14);
  const t1 = tAt(W), nb = Math.ceil(D.beats.length / D.barBeats);
  g.save(); g.beginPath(); g.rect(G, 0, W - G, H); g.clip();
  if (loop) { g.fillStyle = '#e6b56622'; g.fillRect(X(loop[0]), 0, X(loop[1]) - X(loop[0]), H); g.fillStyle = '#e6b56688'; g.fillRect(X(loop[0]), 0, X(loop[1]) - X(loop[0]), 5); }
  const bw = V.pps * (barTime(1) - barTime(0)), step = [1, 2, 4, 8, 16, 32].find(s => s * bw >= 48) || 32;
  if (bw / D.barBeats > 11) { g.fillStyle = '#22262e'; for (let b = Math.max(0, Math.floor(timeToBeat(V.t0))); b < D.beats.length && D.beats[b] < t1; b++) g.fillRect(X(D.beats[b]), 40, 1, H); }
  for (let b = 0; b <= nb; b++) {
    const t = barTime(b), x = X(t); if (x < G - 60 || x > W) continue; const big = b % step === 0;
    g.fillStyle = big ? '#3b404c' : '#282c35'; if (big || bw > 7) g.fillRect(x, big ? 0 : 34, 1, H);
    if (big && b < nb) { font(14, 1); g.fillStyle = '#ebe8e2'; g.fillText(mmss(t), x + 5, 14); font(12); g.fillStyle = '#8f929c'; g.fillText(b + 1, x + 5, 30); }
  }
  for (const w of rows) {
    const y = w.y, h = w.h, mid = y + h / 2; font(14);
    if (w.type === 'marks') marks.forEach((m, i) => {
      const x = X(m.t), nx = marks[i + 1] ? X(marks[i + 1].t) : 1e9; if (m.t1) { g.fillStyle = '#ef7d7d55'; g.fillRect(x, y + 2, X(m.t1) - x, h - 4); }
      g.fillStyle = '#ef7d7d'; g.fillRect(x, y + 2, 3, h - 4); g.fillText(fit(g, m.text || '…', Math.min(260, nx - x - 10)), x + 7, mid);
    });
    else if (w.type === 'sections') { const hue = {}; let k = 0; for (const s of D.sections || []) {
      const a = X(barTime(s.bar0)), b = X(Math.min(D.duration, barTime(s.bar1))), key = s.name.replace(/[\s\d]+$/, ''); hue[key] ??= HUES[k++ % HUES.length];
      g.fillStyle = `hsl(${hue[key]} 32% 32%)`; g.fillRect(a + 1, y + 2, b - a - 2, h - 4); g.fillStyle = '#fff'; g.fillText(fit(g, s.name, b - a - 10), a + 6, mid); } }
    else if (w.type === 'wave') { g.fillStyle = '#7c8698'; const P = D.peaks || [], q = D.peaksPerSec; for (let x = G; x < W; x++) { let i = Math.floor(tAt(x) * q), j = Math.max(i + 1, Math.floor(tAt(x + 1) * q)), v = 0; for (; i < j; i++) v = Math.max(v, P[i] || 0); const a = v / 99 * (h - 8) / 2; g.fillRect(x, mid - a, 1, a * 2 + 1); } }
    else if (w.type === 'roots') D.roots.forEach((_, b) => { const a = X(barTime(b)), e = X(barTime(b + 1)); if (e < G || a > W) return; const n = chordAt(barTime(b) + .05).name; if (b && bw < 34 && D.roots[b] === D.roots[b - 1]) return; g.fillStyle = '#cfc9bd'; let run = 1; while (bw < 34 && D.roots[b + run] === D.roots[b]) run++; font(13); const room = bw * run - 3, s = [n, D.roots[b]].find(x => g.measureText(x).width <= room); if (s) g.fillText(s, a + 3, mid); });
    else if (w.type === 'phrases') { const ph = D.phrases.filter(p => (p.who || 'Голос') === w.who).sort((a, b) => a.t - b.t); ph.forEach((p, i) => { const a = X(p.t), b = X(p.t + p.d), lim = ph[i + 1] ? X(ph[i + 1].t) : W; g.fillStyle = '#45506a'; g.fillRect(a, y + 3, Math.max(3, b - a), h - 6); g.fillStyle = '#e4e9f5'; g.fillText(fit(g, p.text, lim - a - 8), a + 5, mid); }); }
    else if (w.type === 'notes') {
      const t = w.take, ns = t ? t.notes : w.notes; if (!ns.length) continue; g.globalAlpha = t && !t.on ? .4 : 1;
      let lo = Math.min(...ns.map(n => n.m)), hi = Math.max(...ns.map(n => n.m)); const pad = Math.max(0, 11 - (hi - lo)) / 2; lo -= pad; hi += pad;
      const lane = m => { const i = [46, 42, 37, 38, 45, 36].indexOf(DRUMS.some(d => d[0] === m) ? m : DRUM_PC[m % 12]); return y + 3 + i * (h - 6) / 6; };
      if (w.drums) { g.fillStyle = '#23272f'; for (let i = 1; i < 6; i++) g.fillRect(G, y + 3 + i * (h - 6) / 6, W, 1); }
      for (const n of ns) { const at = t ? qt(t, n) : n.t, x = X(at); if (x > W || X(at + n.d) < G) continue; g.fillStyle = w.color; const a = g.globalAlpha; g.globalAlpha = a * (.45 + .55 * n.v);
        if (w.drums) g.fillRect(x, lane(n.m) + 1, Math.max(3, Math.min(8, V.pps * .06)), (h - 6) / 6 - 2); else g.fillRect(x, y + 3 + (hi - n.m) / (hi - lo) * (h - 10), Math.max(2, n.d * V.pps - 1), 4); g.globalAlpha = a; }
      g.globalAlpha = 1;
    } else if (w.type === 'curve') {
      const p = w.take.points; g.globalAlpha = w.take.on ? 1 : .4; g.strokeStyle = w.color; g.lineWidth = 2; g.beginPath();
      p.forEach((q, i) => { const Y = y + h - 4 - q.v * (h - 8); i ? g.lineTo(X(q.t), Y) : g.moveTo(X(q.t), Y); }); g.stroke(); g.globalAlpha = 1;
    }
    g.fillStyle = '#262a33'; g.fillRect(G, y + h - 1, W, 1);
  }
  g.restore();
  g.fillStyle = '#1c1f26'; g.fillRect(0, 0, G, H); g.fillStyle = '#2d313b'; g.fillRect(G - 1, 0, 1, H); font(14);
  for (const w of rows) { g.fillStyle = w.color || '#a0a3ad'; g.fillText(fit(g, w.label, G - 16), 10, w.y + w.h / 2); }
}
let follow = 0, lastT = '';
function frame() {
  requestAnimationFrame(frame); if (!D) return;
  const t = now(), x0 = X(t);
  if (T.playing && !drag && performance.now() > follow && (x0 > W - 30 || x0 < G)) { const span = (W - G) / V.pps, was = V.t0; V.t0 = t - span * .1; clampView(); if (was !== V.t0) draw(); }
  if (dirtyDraw || cv.clientWidth !== $('#timeline').clientWidth) { dirtyDraw = false; render(); }
  const r = devicePixelRatio || 1, g = ov.getContext('2d'); g.setTransform(r, 0, 0, r, 0, 0); g.clearRect(0, 0, W, ov.height);
  const x = X(t); if (x >= G) { g.fillStyle = R ? '#e0605a' : '#fff'; g.fillRect(x - 1, 0, 2, ov.height); }
  const b = Math.floor(timeToBeat(t) + 1e-4), s = mmss(t, true) + '|' + (b < 0 ? '' : `такт ${Math.floor(b / D.barBeats) + 1}.${b % D.barBeats + 1}`);
  if (s !== lastT) { lastT = s; const [a, c] = s.split('|'); $('#time').textContent = a; $('#bar').textContent = c; markBtn(); }
  const c = $('#count'), n = R && R.count; c.hidden = !n; if (n) c.textContent = n;
  paintKeys();
}
let drag = null;
cv.addEventListener('pointerdown', e => {
  if (e.button || e.offsetX < G) return; cv.setPointerCapture(e.pointerId);
  const row = rows.find(w => e.offsetY >= w.y && e.offsetY < w.y + w.h); drag = { x: e.offsetX, t: tAt(e.offsetX), t0: V.t0, row, moved: false };
});
cv.addEventListener('pointermove', e => {
  const w = rows.find(w => e.offsetY >= w.y && e.offsetY < w.y + w.h), t = tAt(e.offsetX);
  if (!drag) {
    cv.style.cursor = w?.type === 'ruler' ? 'col-resize' : 'grab';
    const s = w?.type === 'phrases' ? D.phrases.find(p => (p.who || 'Голос') === w.who && t >= p.t && t < p.t + p.d)?.text : w?.type === 'marks' ? markAt(e.offsetX)?.text : w?.type === 'sections' ? D.sections.find(s => t >= barTime(s.bar0) && t < barTime(s.bar1))?.name : ''; cv.title = s || ''; return;
  }
  if (Math.abs(e.offsetX - drag.x) > 4) drag.moved = true; if (!drag.moved) return;
  if (drag.row?.type === 'ruler') { if (R) return; const q = x => clamp(e.altKey ? x : beatToTime(Math.max(0, Math.round(timeToBeat(x)))), 0, D.duration), a = q(Math.min(drag.t, t)), b = q(Math.max(drag.t, t)); drag.loop = b - a > .3 ? [a, b] : null; loop = drag.loop || loop; }
  else { V.t0 = drag.t0 - (e.offsetX - drag.x) / V.pps; clampView(); follow = performance.now() + 4000; }
  draw();
});
const markAt = x => [...marks].reverse().find(m => { const a = X(m.t); return x >= a - 5 && x <= Math.max(a + 60, m.t1 ? X(m.t1) : 0); });
addEventListener('pointerup', e => {
  if (!drag) return; const d = drag; drag = null;
  if (d.moved) { if (d.loop) setLoop(d.loop); return; }
  const m = d.row?.type === 'marks' && markAt(d.x); if (m) goMark(m); else seek(d.t);
});
cv.addEventListener('dblclick', e => {
  const w = rows.find(w => e.offsetY >= w.y && e.offsetY < w.y + w.h), t = tAt(e.offsetX); if (w?.type !== 'sections') return;
  const s = D.sections.find(s => t >= barTime(s.bar0) && t < barTime(s.bar1)); if (s) setLoop([barTime(s.bar0), Math.min(D.duration, barTime(s.bar1))]);
});
cv.addEventListener('wheel', e => {
  e.preventDefault(); follow = performance.now() + 4000;
  if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) V.t0 += (e.deltaX || e.deltaY) / V.pps;
  else { const t = tAt(Math.max(G, e.offsetX)); V.pps *= Math.pow(1.0016, -e.deltaY); clampView(); V.t0 = t - (Math.max(G, e.offsetX) - G) / V.pps; }
  clampView(); draw();
}, { passive: false });

// ---------- списки ----------
const el = (tag, o = {}, ...kids) => { const e = Object.assign(document.createElement(tag), o); e.append(...kids); return e; };
const select = (opts, val, fn, label) => { const s = el('select', { onchange: () => fn(s.value) }); s.setAttribute('aria-label', label); for (const [v, n] of Object.entries(opts)) s.append(new Option(n, v)); s.value = val; return s; };
function takeList() {
  const box = $('#takes'); box.replaceChildren();
  if (!takes.length) box.append(el('p', { className: 'empty', textContent: 'Здесь появится то, что вы сыграете. Встаньте на нужное место ленты и нажмите «Запись».' }));
  for (const t of [...takes].reverse()) {
    const on = el('input', { type: 'checkbox', checked: t.on, title: 'Звучит вместе с треком', onchange: () => { t.on = on.checked; save(t); draw(); } });
    const name = el('input', { type: 'text', value: t.name, oninput: () => { t.name = name.value; save(t, 400); draw(); } }); name.setAttribute('aria-label', 'Название дубля');
    const wish = el('input', { type: 'text', value: t.wish || '', placeholder: 'Пожелание: как это должно звучать', oninput: () => { t.wish = wish.value; save(t, 400); } });
    const pts = t.kind === 'curve' ? t.points : t.notes, a = pts.length ? Math.min(...pts.map(n => n.t)) : 0, b = pts.length ? Math.max(...pts.map(n => n.t + (n.d || 0))) : 0;
    const line = el('div', { className: 'line' });
    if (t.kind === 'curve') {
      const i = t.target.indexOf(':'), d = t.target.slice(0, i), k = t.target.slice(i + 1);
      line.append(select(DIMS, d, v => { t.target = v === 'custom' ? 'custom:' : v + ':' + (d === 'custom' ? 'mix' : k); save(t); takeList(); }, 'Что менять'));
      if (d === 'custom') { const c = el('input', { type: 'text', value: k, placeholder: 'Что меняет эта ручка', oninput: () => { t.target = 'custom:' + c.value; save(t, 400); } }); line.append(c); }
      else line.append(select(TRK, k, v => { t.target = d + ':' + v; save(t); }, 'Где менять'));
    } else line.append(select(INSTR, t.instrument, v => { t.instrument = v; save(t); draw(); }, 'Инструмент'),
      select({ none: 'как сыграно', 8: 'ровно по восьмым', 16: 'ровно по шестнадцатым' }, t.quantize || 'none', v => { t.quantize = v; save(t); draw(); }, 'Выравнивание'));
    line.append(el('span', { className: 'grow' }),
      el('button', { textContent: 'Слушать', onclick: () => { if (R) return; t.on = on.checked = true; save(t); draw(); if (t.kind === 'curve') { const k = route(t.target.split(':')[1]); if (k && k !== 'all' && !tracks[k].on) setTracks([...new Set([...stemIds(), k])]); } play(t.loop ? t.loop[0] : Math.max(0, barTime(Math.max(0, barAt(a))))); } }),
      el('button', { textContent: 'Удалить', onclick: () => { if (R) return; takes = takes.filter(x => x !== t); remove(t); takeList(); draw(); toast(`${t.name}: удалён`, 'Вернуть', () => { delete t._gone; const c = clean(t); takes.push(c); takes.sort((x, y) => (x.id || '~') < (y.id || '~') ? -1 : 1); save(c); takeList(); draw(); }); } }));
    box.append(el('div', { className: 'item' }, el('div', { className: 'line' }, on, name, el('span', { className: 'meta', textContent: `${mmss(a)}–${mmss(b)}, ${t.kind === 'curve' ? knobName(t.cc ?? null) : plural(pts.length, 'нота', 'ноты', 'нот')}` })), line, wish));
  }
}
let selMark = null;
function markBtn() { const t = now(), l = loop && t >= loop[0] - .01 && t <= loop[1] + .01; const s = l ? `Замечание к петле ${mmss(loop[0])}–${mmss(loop[1])} (M)` : `Замечание к ${mmss(t)} (M)`; if ($('#mark').textContent !== s) $('#mark').textContent = s; }
function addMark() {
  const t = now(), l = loop && t >= loop[0] - .01 && t <= loop[1] + .01, r = x => Math.round(x * 1e3) / 1e3;
  const m = { id: 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), t: r(l ? loop[0] : t), t1: l ? r(loop[1]) : null, text: '', created: new Date().toISOString(), build: D.build, _mark: true };
  marks.push(m); marks.sort((a, b) => a.t - b.t); selMark = m; save(m); markList(); draw(); if (!R) $('#marks .sel input')?.focus();
}
function goMark(m) { selMark = m; markList(); $('#marks .sel')?.scrollIntoView({ block: 'nearest' }); seek(m.t); }
function markList() {
  const box = $('#marks'); box.replaceChildren();
  if (!marks.length) box.append(el('p', { className: 'empty', textContent: 'Если что-то не так, нажмите M и напишите. Замечание останется на этом месте трека.' }));
  for (const m of marks) {
    const txt = el('input', { type: 'text', value: m.text, placeholder: 'Что здесь не так', oninput: () => { m.text = txt.value; save(m, 400); draw(); } });
    box.append(el('div', { className: 'item' + (m === selMark ? ' sel' : '') }, el('div', { className: 'line' },
      el('button', { textContent: mmss(m.t) + (m.t1 ? '–' + mmss(m.t1) : ''), title: 'Перейти', onclick: () => goMark(m) }), txt,
      el('button', { textContent: 'Удалить', onclick: () => { marks = marks.filter(x => x !== m); remove(m); markList(); draw(); toast('Замечание удалено', 'Вернуть', () => { delete m._gone; const c = { ...clean(m), _mark: true }; marks.push(c); marks.sort((a, b) => a.t - b.t); save(c); markList(); draw(); }); } }))));
  }
}

// ---------- кнопки ----------
const dimSel = $('#dim'), trkSel = $('#trk');
function ui() {
  $('#play').textContent = T.playing ? 'Стоп' : 'Играть';
  const r = $('#rec'); r.textContent = R ? 'Закончить' : 'Запись'; r.classList.toggle('on', !!R);
  $('#recHint').textContent = R ? (R.loop ? 'Каждый круг петли станет отдельным дублем.' : '') : loop ? 'Сначала прозвучит такт отсчёта, потом пойдёт запись по кругу.' : 'Сначала прозвучит такт отсчёта, потом пойдёт запись с начала этого такта.';
  for (const b of ['#tabNotes', '#tabCurve', '#timbre', '#dim', '#trk', '#custom', '#learn']) $(b).disabled = !!R;
}
function heardHint() {
  if (!D) return; const [d, k] = target().split(':'), r = d === 'custom' ? null : route(k);
  $('#heardOn').textContent = d === 'custom' ? 'Эту ручку пульт запишет, но на слух она ничего не изменит.' : r && r !== 'all' && r !== k ? `Сейчас вы слышите изменение на всей дорожке «${tracks[r].def.name}». В сборке изменится только ${TRK[k]}.` : '';
}
function setMode(m) {
  mode = m; keep('mode', m); $('#tabNotes').setAttribute('aria-pressed', m === 'notes'); $('#tabCurve').setAttribute('aria-pressed', m === 'curve');
  $('#notesBox').hidden = m !== 'notes'; $('#curveBox').hidden = m !== 'curve'; learning = false; knobLive = null; knobText();
}
async function start() {
  try { D = await api('data/data.json'); } catch { banner('Нет данных трека. Попросите автора сборки выгрузить их для пульта.', true); return; }
  document.title = D.title; $('#title').textContent = D.title; banner('');
  for (const def of D.audio) {
    const sw = ctx.createGain(); sw.gain.value = def.on ? 1 : 0; sw.connect(all.input);
    const btn = el('button', { className: 'toggle', textContent: def.name, onclick: () => clickTrack(def.id) }); btn.setAttribute('aria-pressed', !!def.on); $('#tracks').append(btn);
    tracks[def.id] = { def, on: !!def.on, sw, btn, chain: chain(sw) };
  }
  for (const [v, n] of Object.entries(TIMBRE)) $('#timbre').append(new Option(n, v)); $('#timbre').value = timbre;
  $('#timbre').onchange = e => { allOff(); timbre = e.target.value; keep('timbre', timbre); keysHint(); };
  for (const [v, n] of Object.entries(DIMS)) dimSel.append(new Option(n, v));
  for (const [v, n] of Object.entries(TRK)) trkSel.append(new Option(n, v));
  const tg = store('target', ['vol', 'lead']); dimSel.value = tg[0]; trkSel.value = tg[1];
  const tch = () => { knobLive = null; $('#trkRow').hidden = dimSel.value === 'custom'; $('#customRow').hidden = dimSel.value !== 'custom'; keep('target', [dimSel.value, trkSel.value]); faderV = NEUTRAL[dimSel.value] ?? .5; paintFader(); heardHint(); };
  dimSel.onchange = trkSel.onchange = tch; tch();
  const vol = $('#vol'), own = $('#ownVol'); vol.value = store('vol', .8); own.value = store('own', .7);
  vol.oninput = () => { master.gain.setTargetAtTime(vol.value ** 2, ctx.currentTime, .01); keep('vol', +vol.value); }; own.oninput = () => { live.gain.setTargetAtTime(own.value ** 2 * 1.5, ctx.currentTime, .01); keep('own', +own.value); }; vol.oninput(); own.oninput();
  $('#play').onclick = toggle; $('#toStart').onclick = () => seek(0); $('#loopOff').onclick = () => setLoop(null); $('#rec').onclick = startRec; $('#mark').onclick = addMark;
  $('#metro').setAttribute('aria-pressed', metro); $('#metro').onclick = () => { metro = !metro; keep('metro', metro); $('#metro').setAttribute('aria-pressed', metro); };
  $('#tabNotes').onclick = () => setMode('notes'); $('#tabCurve').onclick = () => setMode('curve');
  $('#learn').onclick = () => { learning = true; knobText(); };
  $('#midi').onchange = e => { midiId = e.target.value; keep('midi', midiId); };
  const fd = $('#fader'); let grab = null;
  fd.onpointerdown = e => { e.preventDefault(); fd.setPointerCapture(e.pointerId); learning = false; cc = null; knobText(); const r = fd.getBoundingClientRect(); grab = r; knob(null, clamp(1 - (e.clientY - r.top) / r.height, 0, 1), e.timeStamp); };
  fd.onpointermove = e => { if (grab) knob(null, clamp(1 - (e.clientY - grab.top) / grab.height, 0, 1), e.timeStamp); };
  fd.onpointerup = fd.onpointercancel = () => grab = null;
  addEventListener('resize', draw);
  buildKeys(); keysHint(); setMode(mode); ui(); markBtn(); requestAnimationFrame(frame);
  onIds().forEach(i => loadTrack(tracks[i])); initMidi();
  try {
    const r = await api('api/takes'); takes = r.takes; if (r.broken.length) toast('Не прочитались файлы дублей: ' + r.broken.join(', '));
    marks = (await api('api/marks')).marks.map(m => ({ ...m, _mark: true }));
  } catch { toast('Дубли и замечания не загрузились. Обновите страницу.'); }
  takeList(); markList(); draw();
}
window.__pult = { midi: handleMidi, get T() { return T; }, get R() { return R; }, get takes() { return takes; }, get marks() { return marks; }, get D() { return D; }, tracks, all, ctx, now, setLoop, seek, startRec, stop, play, barTime, place, heard, thin };
start();
