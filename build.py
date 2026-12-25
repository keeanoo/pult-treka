# -*- coding: utf-8 -*-
"""Собирает трек по раскладке из экрана «Голоса»: музыка + куски голоса на новых местах.

python build.py [папка_данных]
Это простая сборка без обработки. Свой рендер (эффекты, сведение) подставляйте вместо этого файла:
сервер запускает `build.py <папка_данных>` и ждёт в выводе слово ГОТОВО.
"""
import json
import sys
from datetime import datetime
from pathlib import Path

import numpy as np

from audio_io import MP3, SR, load, peaks, save

sys.stdout.reconfigure(encoding='utf-8')
D = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parent / 'data'
data = json.loads((D / 'data.json').read_text('utf-8'))
S = json.loads((D / 'vox_src.json').read_text('utf-8'))
by = {s['src']: s for s in S['src']}
vj = D / 'vox.json'
clips = json.loads(vj.read_text('utf-8')).get('clips') if vj.exists() else None
if not clips:
    clips = [{'src': s['src'], 't': s['t'], 'a': s['a0'], 'b': s['b0'], 'gain': 1, 'off': False} for s in S['src']]

print('ЭТАП: сборка', flush=True)
bed = load(D / 'audio' / 'bed.flac')
n, vox, cache, phrases = len(bed), np.zeros_like(bed), {}, []
F = int(.03 * SR)
for c in clips:
    if c.get('off') or c['src'] not in by:
        continue
    s = by[c['src']]
    if c['src'] not in cache:
        cache[c['src']] = load(D / s['file'])
    x = cache[c['src']][int(c['a'] * SR):int(c['b'] * SR)].copy() * float(c.get('gain', 1))
    if len(x) > 2 * F:
        r = np.linspace(0, 1, F, dtype=np.float32)[:, None]
        x[:F] *= r
        x[-F:] *= r[::-1]
    i = int((c['t'] + c['a']) * SR)
    if i < 0:
        x, i = x[-i:], 0
    x = x[:max(0, n - i)]
    vox[i:i + len(x)] += x
    phrases.append({'t': round(i / SR, 3), 'd': round(len(x) / SR, 3), 'text': s['text'], 'who': s['who']})
mix = bed + vox
pk = float(np.abs(mix).max())
if pk > .98:
    mix *= .98 / pk
    print(f'микс тише на {20 * np.log10(pk / .98):.1f} дБ, чтобы не было перегруза', flush=True)
save(mix, D / 'audio' / 'mix.mp3', MP3)
save(vox, D / 'audio' / 'vox.mp3', MP3)
if not any(a['id'] == 'vox' for a in data['audio']):
    data['audio'].append({'id': 'vox', 'name': 'Голоса', 'file': 'audio/vox.mp3', 'on': False})
data.update(phrases=sorted(phrases, key=lambda p: p['t']), peaks=peaks(mix),
            exported=datetime.now().isoformat(timespec='seconds'))
tmp = D / 'data.json.tmp'
tmp.write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':')), 'utf-8')
tmp.replace(D / 'data.json')
print(f'кусков {len(phrases)}', flush=True)
print('ГОТОВО', flush=True)
