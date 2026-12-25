'use strict';
// Экран «Голоса»: куски вокала можно двигать, обрезать, глушить и копировать. Раскладка уходит в data/vox.json.
const $ = s => document.querySelector(s);
const ser = v => JSON.stringify(v, (k, x) => k[0] === '_' ? undefined : x);   // без служебных полей
const el = (tag, props) => Object.assign(document.createElement(tag), props || {});
const TOP = 96, RUL = 40, LANE = 60;                       // высота линейки с волной, линейки, одной строки
let D, S, clips = [], bufs = {}, peaks = {}, pps = 30, sel = null, undoStack = [];
let ctx, master, wet, bedBuf, bedNode, nodes = [], playing = false, startCtx = 0, startPos = 0, pos = 0;
const scroll = $('#scroll'), inner = $('#inner'), bg = $('#bg'), lanes = $('#lanes'), head = $('#head');

function toast(text) { const t = $('#toast'); t.textContent = text; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => t.hidden = true, 5000); }
function banner(text) { const b = $('#banner'); b.textContent = text; b.hidden = !text; b.className = 'bad'; }
async function getJSON(url) { const r = await fetch(url, { cache: 'no-store' }); if (!r.ok) throw new Error(url + ': ' + r.status); return r.json(); }

// ---------- время и доли ----------
function beatAt(t) {                                        // секунды → номер доли (дробный)
  const b = D.beats, n = b.length;
  if (t <= b[0]) return (t - b[0]) / (b[1] - b[0]);
  if (t >= b[n - 1]) return n - 1 + (t - b[n - 1]) / (b[n - 1] - b[n - 2]);
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (b[m] <= t) lo = m; else hi = m; }
  return lo + (t - b[lo]) / (b[hi] - b[lo]);
}
function timeAt(q) {
  const b = D.beats, n = b.length;
  if (q <= 0) return b[0] + q * (b[1] - b[0]);
  if (q >= n - 1) return b[n - 1] + (q - n + 1) * (b[n - 1] - b[n - 2]);
  const i = Math.floor(q); return b[i] + (q - i) * (b[i + 1] - b[i]);
}
const fmt = t => { t = Math.max(0, t); return Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0'); };
function where(t) { const q = Math.max(0, beatAt(t)) + 1e-6, bar = Math.floor(q / D.barBeats); return `такт ${bar + 1}, доля ${(Math.round((q - bar * D.barBeats) * 2) / 2 + 1).toString().replace('.', ',')}`; }
let MAIN = 'Голос';
const cls = who => who === 'ведьма' ? 'w-witch' : who === MAIN ? 'w-vanya' : 'w-far';
const src = c => S.byId[c.src];
const audStart = c => c.t + c.a, audEnd = c => c.t + c.b;

// ---------- сохранение и отмена ----------
function snapshot() { undoStack.push(ser(clips)); if (undoStack.length > 100) undoStack.shift(); }
function undo() { if (!undoStack.length) return; clips = JSON.parse(undoStack.pop()); sel = clips.find(c => sel && c.id === sel.id) || null; layout(); panel(); changed(false); }
function changed(keepUndo) {
  $('#state').textContent = 'Сохраняю…'; clearTimeout(changed.t);
  const me = changed.t = setTimeout(async () => {
    try {
      const r = await fetch('/api/vox', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ser({ build: S.build, fmt: S.fmt || 1, clips }) });
      if (!r.ok) throw new Error((await r.json()).error || r.status);
      $('#state').textContent = 'Сохранено в ' + new Date().toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' });
    } catch (e) { $('#state').textContent = 'Не сохранилось'; banner('Раскладка не сохранилась: ' + e.message); }
    if (changed.t === me) changed.t = 0;
  }, 500);
  if (playing) schedule();
}

// ---------- рисование ----------
function sizeBg() {
  const w = scroll.clientWidth, h = TOP + lanes.offsetHeight, r = devicePixelRatio || 1;
  bg.style.width = w + 'px'; bg.style.height = h + 'px'; bg.width = w * r; bg.height = h * r; drawBg();
}
function drawBg() {
  const g = bg.getContext('2d'), r = devicePixelRatio || 1, w = bg.width / r, h = bg.height / r, x0 = scroll.scrollLeft;
  g.setTransform(r, 0, 0, r, 0, 0); g.clearRect(0, 0, w, h);
  const X = t => t * pps - x0;
  g.font = '13px "Segoe UI",sans-serif'; g.textBaseline = 'middle';
  D.sections.forEach((s, i) => {                            // разделы
    const a = X(timeAt(s.bar0 * D.barBeats)), b = X(timeAt(s.bar1 * D.barBeats));
    if (b < 0 || a > w) return;
    g.fillStyle = i % 2 ? '#1d2028' : '#252933'; g.fillRect(a, 0, b - a, 18);
    g.fillStyle = '#c9c5bc'; g.save(); g.beginPath(); g.rect(a, 0, b - a, 18); g.clip(); g.fillText(s.name, Math.max(a, 0) + 5, 9); g.restore();
  });
  const nb = Math.ceil(D.beats.length / D.barBeats);
  for (let k = 0; k <= nb; k++) {                           // такты и доли
    const x = X(timeAt(k * D.barBeats)); if (x > w) break;
    const wbar = (timeAt((k + 1) * D.barBeats) - timeAt(k * D.barBeats)) * pps;
    if (x + wbar < 0) continue;
    g.fillStyle = '#3a3f4b'; g.fillRect(x, 18, 1, h - 18);
    if (wbar > 26 || k % 4 === 0) { g.fillStyle = '#a0a3ad'; g.fillText(k + 1, x + 4, 29); }
    if (wbar > 120) for (let j = 1; j < D.barBeats; j++) { g.fillStyle = j % 2 ? '#1e222a' : '#2a2e38'; g.fillRect(X(timeAt(k * D.barBeats + j)), RUL, 1, h - RUL); }
    const sub = wbar > 6400 ? 8 : wbar > 3200 ? 4 : wbar > 1200 ? 2 : 0;
    if (sub) for (let j = 0; j < D.barBeats * sub; j++) { const xx = X(timeAt(k * D.barBeats + j / sub)); if (xx < 0 || xx > w) continue; if (j % sub) { g.fillStyle = '#20242c'; g.fillRect(xx, TOP, 1, h - TOP); } else if (j) { g.fillStyle = '#7d818c'; g.fillText((k + 1) + '.' + (j / sub + 1), xx + 4, 29); } }
  }
  const pk = D.peaks, pp = D.peaksPerSec, mid = RUL + (TOP - RUL) / 2;                 // волна всего трека
  g.fillStyle = '#4b5263';
  for (let x = 0; x < w; x++) {
    const i0 = Math.floor((x + x0) / pps * pp), i1 = Math.max(i0 + 1, Math.floor((x + 1 + x0) / pps * pp)); let m = 0;
    for (let i = i0; i < i1 && i < pk.length; i++) if (pk[i] > m) m = pk[i];
    const a = m / 99 * (TOP - RUL - 6) / 2; g.fillRect(x, mid - a, 1, a * 2 + 1);
  }
}
function clipWave(c, cv) {
  const s = src(c), p = peaks[c.src], w = Math.max(2, Math.round(s.len * pps)), r = devicePixelRatio || 1;
  const cw = Math.min(w, Math.floor(16000 / r)), kx = cw / w;
  cv.width = cw * r; cv.height = 54 * r; cv.style.width = w + 'px';
  if (!p) return;
  const g = cv.getContext('2d'); g.setTransform(r * kx, 0, 0, r, 0, 0); g.fillStyle = '#ffffffb0';
  const m = Math.max(...p, 1e-6);
  for (let x = 0; x < w; x += 1 / kx) {
    const i0 = Math.floor(x / w * p.length), i1 = Math.max(i0 + 1, Math.floor((x + 1) / w * p.length)); let v = 0;
    for (let i = i0; i < i1 && i < p.length; i++) if (p[i] > v) v = p[i];
    const a = Math.sqrt(v / m) * 22 * Math.min(1.3, Math.sqrt(c.gain)); g.fillRect(x, 30 - a, 1 / kx + .5, a * 2 + 1);
  }
}
function layout() {                                         // строки: сначала Ваня, потом ведьма; пересекающиеся куски — на соседние строки
  const groups = [[MAIN, c => src(c).who !== 'ведьма'], ['Ведьмин голос', c => src(c).who === 'ведьма']];
  lanes.textContent = ''; let row = 0;
  for (const [name, f] of groups) {
    const ends = [], list = clips.filter(f).sort((a, b) => audStart(a) - audStart(b)), first = row;
    for (const c of list) {
      let k = ends.findIndex(e => e <= audStart(c) - .05); if (k < 0) { k = ends.length; ends.push(0); }
      ends[k] = audEnd(c); c._row = first + k;
    }
    lanes.append(el('div', { className: 'lanename', textContent: name, style: `position:absolute;top:${first * LANE + 1}px;left:${scroll.scrollLeft + 6}px` }));
    row += Math.max(1, ends.length);
  }
  lanes.style.height = row * LANE + 8 + 'px'; lanes.style.top = TOP + 'px'; lanes.style.width = inner.style.width = Math.ceil(D.duration * pps) + 'px';
  for (const c of clips) lanes.append(makeClip(c));
  sizeBg(); place();
}
function makeClip(c) {
  const s = src(c), d = el('div', { className: 'clip ' + cls(s.who) + (c.off ? ' off' : '') + (sel === c ? ' sel' : '') });
  const cv = el('canvas'), dl = el('div', { className: 'dim' }), dr = el('div', { className: 'dim' }), hl = el('div', { className: 'h hl' }), hr = el('div', { className: 'h hr' });
  const lab = el('div', { className: 'lab', textContent: (c.off ? 'убран: ' : '') + s.text + (s.who === MAIN ? '' : ' · ' + s.who) });
  d.append(cv, dl, dr, lab, hl, hr); c._el = d; c._parts = { cv, dl, dr, hl, hr, lab };
  clipWave(c, cv); geom(c);
  drag(d, c, 'move'); drag(hl, c, 'a'); drag(hr, c, 'b');
  return d;
}
function geom(c) {
  const s = src(c), d = c._el, p = c._parts;
  // на ленте виден только звучащий участок; запас записи по краям открывается, когда тянешь край наружу
  d.style.left = (c.t + c.a) * pps + 'px'; d.style.top = c._row * LANE + 4 + 'px'; d.style.width = (c.b - c.a) * pps + 'px';
  p.cv.style.left = -c.a * pps + 'px'; p.dl.style.display = p.dr.style.display = 'none';
  p.hl.style.left = 0; p.hr.style.left = (c.b - c.a) * pps + 'px'; p.lab.style.left = '8px';
}
function drag(node, c, mode) {
  node.addEventListener('pointerdown', e => {
    if (e.button) return; e.stopPropagation(); e.preventDefault(); try { node.setPointerCapture(e.pointerId); } catch (err) { }
    select(c);
    const x0 = e.clientX, t0 = c.t, a0 = c.a, b0 = c.b, q0 = beatAt(t0), len = src(c).len; let moved = false, snap;
    const mv = ev => {
      const dx = (ev.clientX - x0) / pps; if (!moved && Math.abs(ev.clientX - x0) < 3) return;
      if (!moved) { moved = true; snap = ser(clips); if (ev.ctrlKey && mode === 'move') { const n = { ...c, id: newId() }; delete n._el; delete n._parts; delete n._row; clips.push(n); c.note = ''; toast('Копия: исходный кусок остался на месте'); } }
      if (mode === 'move' && ev.shiftKey) {                 // сдвиг записи внутри куска: место на ленте то же, слова другие
        const d = Math.min(Math.max(dx, b0 - len), a0); c.t = t0 + d; c.a = a0 - d; c.b = b0 - d;
      } else if (mode === 'move') {
        const st = +$('#snap').value; if (st && !ev.altKey) c.t = timeAt(q0 + Math.round((beatAt(t0 + dx) - q0) / st) * st); else c.t = t0 + dx;
        c.t = Math.min(Math.max(c.t, -c.a), D.duration - c.a - .1);
      } else if (mode === 'a') c.a = Math.min(Math.max(0, a0 + dx), c.b - .1);
      else c.b = Math.max(Math.min(len, b0 + dx), c.a + .1);
      geom(c); panel(true);
    };
    const up = () => {
      node.removeEventListener('pointermove', mv); node.removeEventListener('pointerup', up); node.removeEventListener('pointercancel', up);
      if (moved) { undoStack.push(snap); layout(); changed(); }
    };
    node.addEventListener('pointermove', mv); node.addEventListener('pointerup', up); node.addEventListener('pointercancel', up);
  });
}
function select(c) { sel = c; for (const k of clips) k._el && k._el.classList.toggle('sel', k === c); panel(); }
function panel(light) {
  const on = !!sel; for (const id of ['hear', 'copy', 'mute', 'gain', 'note']) $('#' + id).disabled = !on;
  if (!on) { $('#selName').textContent = 'Выберите кусок'; $('#selWhere').textContent = ''; return; }
  const s = src(sel);
  $('#selName').textContent = s.text + (s.who === MAIN ? '' : ' · ' + s.who);
  $('#selWhere').textContent = `Начало: ${fmt(audStart(sel))}${(audStart(sel) % 1).toFixed(2).slice(1).replace('.', ',')}, ${where(audStart(sel))}. Длина ${(sel.b - sel.a).toFixed(2).replace('.', ',')} с из ${s.len.toFixed(2).replace('.', ',')}.`;
  if (light) return;
  $('#mute').textContent = sel.off ? 'Вернуть в трек' : 'Убрать'; $('#gain').value = sel.gain; $('#gainVal').textContent = Math.round(sel.gain * 100) + ' %'; $('#note').value = sel.note || '';
}
function place() { head.style.left = pos * pps + 'px'; $('#time').textContent = fmt(pos); $('#bar').textContent = where(pos); }

// ---------- звук ----------
function initAudio() {
  if (ctx) return; ctx = new AudioContext({ sampleRate: 48000 });
  master = ctx.createGain(); master.gain.value = +$('#vol').value; master.connect(ctx.destination);
  const n = ctx.sampleRate * 2.4, ir = ctx.createBuffer(2, n, ctx.sampleRate);      // простой зал, чтобы голос не звучал голым
  for (let ch = 0; ch < 2; ch++) { const d = ir.getChannelData(ch); let lp = 0; for (let i = 0; i < n; i++) { lp += ((Math.random() * 2 - 1) - lp) * .35; d[i] = lp * Math.pow(1 - i / n, 3.2) * (i < 600 ? i / 600 : 1); } }
  const conv = ctx.createConvolver(); conv.buffer = ir; wet = ctx.createGain(); wet.gain.value = .5; wet.connect(conv); conv.connect(master);
}
async function loadAudio() {
  initAudio();
  const dec = async url => ctx.decodeAudioData(await (await fetch(url)).arrayBuffer());
  const jobs = S.src.map(async s => {
    const b = bufs[s.src] = await dec('data/' + s.file), n = Math.ceil(b.duration * 1000), p = new Float32Array(n), d0 = b.getChannelData(0), d1 = b.numberOfChannels > 1 ? b.getChannelData(1) : d0, step = b.sampleRate / 1000;
    for (let i = 0; i < n; i++) { let m = 0; for (let j = Math.floor(i * step), e = Math.min(d0.length, Math.floor((i + 1) * step)); j < e; j += 2) { const v = Math.max(Math.abs(d0[j]), Math.abs(d1[j])); if (v > m) m = v; } p[i] = m; }
    peaks[s.src] = p; for (const c of clips) if (c.src === s.src && c._parts) clipWave(c, c._parts.cv);
  });
  jobs.push(dec('data/audio/bed.flac').then(b => bedBuf = b));
  $('#state').textContent = 'Загружаю звук…'; await Promise.all(jobs); $('#state').textContent = '';
}
const now = () => playing ? startPos + (ctx.currentTime - startCtx) : pos;
function schedule() {                                       // заново ставит все куски голоса от текущего места
  for (const n of nodes) { try { n.stop(); } catch (e) { } } nodes = [];
  const cur = now();
  for (const c of clips) {
    if (c.off || !bufs[c.src]) continue;
    const a = audStart(c), b = audEnd(c); if (b <= cur + .03) continue;
    const begin = Math.max(a, cur + .03), when = startCtx + (begin - startPos), s = ctx.createBufferSource(), g = ctx.createGain(), who = src(c).who;
    const lv = c.gain * (who === MAIN ? 1.2 : who === 'ведьма' ? 2.2 : 2.4);       // в миксе у этих голосов есть эхо и зал, здесь их нет — добираю громкостью
    s.buffer = bufs[c.src]; g.gain.setValueAtTime(0, when); g.gain.linearRampToValueAtTime(lv, when + .03);
    g.gain.setValueAtTime(lv, when + Math.max(.03, b - begin - .03)); g.gain.linearRampToValueAtTime(0, when + (b - begin));
    const send = ctx.createGain(); send.gain.value = who === MAIN ? .22 : who === 'ведьма' ? .6 : .9;
    s.connect(g); g.connect(master); g.connect(send); send.connect(wet); s.start(when, begin - c.t, b - begin + .02); nodes.push(s);
  }
}
async function play(from) {
  if (!bedBuf) { toast('Звук ещё загружается'); return; }
  stop(); await ctx.resume(); if (from != null) pos = Math.max(0, from); if (pos >= D.duration - .2) pos = 0;
  startPos = pos; startCtx = ctx.currentTime + .06; playing = true;
  bedNode = ctx.createBufferSource(); bedNode.buffer = bedBuf; bedNode.connect(master); bedNode.start(startCtx, pos);
  schedule(); $('#play').textContent = 'Стоп'; requestAnimationFrame(tick);
}
function stop() {
  if (!playing) return; pos = Math.min(D.duration, Math.max(0, now())); playing = false;
  try { bedNode.stop(); } catch (e) { } for (const n of nodes) { try { n.stop(); } catch (e) { } } nodes = [];
  $('#play').textContent = 'Играть'; place();
}
function tick() {
  if (!playing) return; pos = Math.max(0, now());
  if (pos >= D.duration) { stop(); pos = 0; place(); return; }
  place(); const x = pos * pps;
  if (x > scroll.scrollLeft + scroll.clientWidth - 60 || x < scroll.scrollLeft) scroll.scrollLeft = Math.max(0, x - 80);
  requestAnimationFrame(tick);
}
function seek(t) { t = Math.min(Math.max(0, t), D.duration - .1); if (playing) play(t); else { pos = t; place(); } }

// ---------- действия ----------
function act(fn) { if (!sel) return; snapshot(); fn(sel); layout(); panel(); changed(); }
const newId = () => 'c' + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36);
function zoom(k, cx) {
  const x = cx == null ? scroll.clientWidth / 2 : cx, t = (scroll.scrollLeft + x) / pps;
  pps = Math.min(2400, Math.max(6, pps * k)); layout(); scroll.scrollLeft = t * pps - x; drawBg();
}
function zoomSel() {                                        // выбранный кусок во всю ширину ленты
  if (!sel) { toast('Сначала выберите кусок'); return; }
  const len = sel.b - sel.a, W = scroll.clientWidth;
  pps = Math.min(2400, Math.max(6, W * .6 / len)); layout(); scroll.scrollLeft = (sel.t + sel.a) * pps - W * .2; drawBg();
}
function defaults() { return S.src.map(s => ({ id: 'c' + s.src, src: s.src, t: s.t, a: s.a0 || 0, b: s.b0 || s.len, gain: 1, off: false, note: '' })); }

// ---------- сборка трека ----------
async function buildPoll() {
  const b = $('#build'), s = await getJSON('/api/build').catch(() => null);
  if (!s) return;
  if (s.state === 'run') { b.disabled = true; b.textContent = 'Собираю, ' + Math.floor(s.sec / 60) + ':' + String(s.sec % 60).padStart(2, '0'); setTimeout(buildPoll, 2000); return; }
  b.disabled = false; b.textContent = 'Собрать трек';
  if (buildPoll.run) { buildPoll.run = false; s.state === 'ok' ? toast('Трек собран. Обновите общий вид (F5), и голоса встанут на новые места.') : banner('Сборка не удалась. Напишите Claude: он посмотрит tool/data/build.log.'); }
}
async function build() {
  while (changed.t) await new Promise(r => setTimeout(r, 200)); // дождаться сохранения раскладки
  const r = await fetch('/api/build', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  if (!r.ok) { banner('Сборка не запустилась: ' + ((await r.json().catch(() => ({}))).error || r.status)); return; }
  buildPoll.run = true; toast('Собираю трек с этой раскладкой, около 6 минут. Двигать куски пока можно, но в сборку попадёт то, что есть сейчас.'); buildPoll();
}

async function main() {
  try { [D, S] = await Promise.all([getJSON('data/data.json'), getJSON('data/vox_src.json')]); }
  catch (e) { banner('Нет данных для экрана «Голоса»: ' + e.message + '. Их готовит сборка трека.'); return; }
  MAIN = S.main || 'Голос'; S.byId = {}; for (const s of S.src) S.byId[s.src] = s;
  const saved = await getJSON('/api/vox').catch(() => ({}));
  clips = (saved.clips || []).filter(c => S.byId[c.src]); if (!clips.length) clips = defaults();
  for (const c of clips) { c.b = Math.min(c.b, S.byId[c.src].len); c.a = Math.min(c.a, c.b - .1); }
  if (saved.saved) $('#state').textContent = 'Раскладка от ' + saved.saved.slice(11, 16);
  document.title = 'Голоса — ' + D.title;
  layout(); panel();
  scroll.addEventListener('scroll', () => { drawBg(); for (const n of lanes.querySelectorAll('.lanename')) n.style.left = scroll.scrollLeft + 6 + 'px'; });
  addEventListener('resize', sizeBg);
  bg.addEventListener('pointerdown', e => { const r = bg.getBoundingClientRect(); seek((scroll.scrollLeft + e.clientX - r.left) / pps); });
  scroll.addEventListener('wheel', e => {
    e.preventDefault();
    if (e.ctrlKey) zoom(e.deltaY < 0 ? 1.25 : .8, e.clientX - scroll.getBoundingClientRect().left); else scroll.scrollLeft += (e.deltaX || e.deltaY);
  }, { passive: false });
  $('#play').onclick = () => playing ? stop() : play();
  $('#toStart').onclick = () => { seek(0); scroll.scrollLeft = 0; };
  $('#snap').onchange = e => { localStorage.voxSnap = e.target.value; e.target.blur(); }; if (localStorage.voxSnap) $('#snap').value = localStorage.voxSnap;
  $('#zoomSel').onclick = zoomSel;
  $('#zoomIn').onclick = () => zoom(1.4); $('#zoomOut').onclick = () => zoom(1 / 1.4);
  $('#vol').oninput = e => { if (master) master.gain.value = +e.target.value; };
  $('#undo').onclick = undo;
  $('#build').onclick = build; buildPoll();
  $('#reset').onclick = () => { snapshot(); clips = defaults(); sel = null; layout(); panel(); changed(); toast('Раскладка как в собранной версии. «Отменить» вернёт вашу.'); };
  $('#hear').onclick = () => sel && play(audStart(sel) - .6);
  $('#copy').onclick = () => act(c => { const n = { ...c, id: newId(), t: Math.min(D.duration - c.b, timeAt(beatAt(c.t) + D.barBeats)), note: '' }; delete n._el; delete n._parts; delete n._row; clips.push(n); sel = n; });
  $('#mute').onclick = () => act(c => { c.off = !c.off; });
  $('#gain').oninput = e => { if (!sel) return; if (!$('#gain')._s) { snapshot(); $('#gain')._s = 1; } sel.gain = +e.target.value; $('#gainVal').textContent = Math.round(sel.gain * 100) + ' %'; clipWave(sel, sel._parts.cv); changed(); };
  $('#gain').onchange = () => { $('#gain')._s = 0; };
  $('#note').oninput = e => { if (!sel) return; sel.note = e.target.value; changed(); };
  addEventListener('keydown', e => {
    if (e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT' || e.target.type === 'text') return;
    if (e.code === 'Space') { e.preventDefault(); playing ? stop() : play(); }
    else if (e.code === 'Equal' || e.code === 'NumpadAdd') zoom(1.4);
    else if (e.code === 'Minus' || e.code === 'NumpadSubtract') zoom(1 / 1.4);
    else if (e.code === 'KeyF') zoomSel();
    else if ((e.code === 'ArrowUp' || e.code === 'ArrowDown') && sel) { e.preventDefault(); act(c => { c.gain = Math.round(Math.min(2, Math.max(0, c.gain + (e.code === 'ArrowUp' ? .05 : -.05))) * 100) / 100; }); }
    else if (e.code === 'Home') { seek(0); scroll.scrollLeft = 0; }
    else if (e.code === 'KeyZ' && e.ctrlKey) { e.preventDefault(); undo(); }
    else if (e.code === 'KeyD' && e.ctrlKey) { e.preventDefault(); $('#copy').click(); }
    else if (e.code === 'Delete' || e.code === 'Backspace') { e.preventDefault(); $('#mute').click(); }
    else if (e.code === 'Enter') { e.preventDefault(); $('#hear').click(); }
    else if ((e.code === 'ArrowLeft' || e.code === 'ArrowRight') && sel) {
      e.preventDefault(); const k = e.code === 'ArrowLeft' ? -1 : 1;
      const st = +$('#snap').value || .125;
      act(c => { if (e.ctrlKey) { if (e.shiftKey) c.b = Math.max(Math.min(src(c).len, c.b + k * .01), c.a + .05); else c.a = Math.min(Math.max(0, c.a + k * .01), c.b - .05); } else c.t = e.shiftKey ? c.t + k * .01 : timeAt(beatAt(c.t) + k * st); });
    }
  });
  lanes.addEventListener('pointerdown', () => { });
  loadAudio().catch(e => banner('Звук не загрузился: ' + e.message));
}
main();
