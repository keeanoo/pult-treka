# -*- coding: utf-8 -*-
"""Заводит свой трек в «Пульт трека».

python new.py --mix трек.wav --vocal голос.wav --bpm 120
python new.py --bed музыка.wav --vocal голос.wav --bpm 92 --first 0.35 --bar 4 --title "Моя песня" --name Аня
python new.py --mix трек.wav --stem drums=барабаны.wav --stem bass=бас.wav

--mix    весь трек; --bed музыка без голоса; --vocal голос отдельно (в том же времени, что и трек).
         Нужен --mix или --bed. Если --bed не дан, музыка = микс минус голос: это верно только
         для голоса, вырезанного из того же сведения.
--bpm    темп; без него темп ищет librosa, если она стоит. --first — время первой сильной доли, с.
--bar    долей в такте (по умолчанию 4).
--stem   отдельная дорожка для общего вида, можно несколько раз.
--lyrics текстовый файл, строка на фразу: подписи кусков голоса по порядку.
Пишет папку data рядом (или --out). Занятую папку не трогает без --force.
"""
import argparse
import json
import sys
from datetime import datetime
from pathlib import Path

import numpy as np

from audio_io import FLAC, MP3, SR, fit, load, peaks, save

HERE = Path(__file__).resolve().parent
HND = 4.0  # запас записи по краям куска, чтобы его можно было раздвинуть
sys.stdout.reconfigure(encoding='utf-8')


def find_beats(x, dur, a):
    if a.bpm:
        return np.arange(a.first, dur, 60 / a.bpm)
    try:
        import librosa
    except ImportError:
        sys.exit('Укажите темп: --bpm 120 (или поставьте librosa, тогда пульт найдёт доли сам).')
    _, fr = librosa.beat.beat_track(y=x.mean(axis=1), sr=SR, units='time')
    if len(fr) < 8:
        sys.exit('Доли не нашлись, укажите темп: --bpm 120')
    return np.asarray(fr, float)


def split(v):
    """Режет голос на фразы по тишине: [(начало, конец)] в секундах."""
    hop = SR // 50
    m = np.abs(v).max(axis=1)
    n = len(m) // hop
    env = np.sqrt((m[:n * hop].reshape(n, hop) ** 2).mean(axis=1))
    on = env > max(env.max() * 10 ** (-32 / 20), 1e-4)
    out, i = [], 0
    while i < n:
        if not on[i]:
            i += 1
            continue
        j = i
        while j < n and on[j]:
            j += 1
        if out and i - out[-1][1] < 30:          # пауза короче 0,6 с — та же фраза
            out[-1][1] = j
        else:
            out.append([i, j])
        i = j
    return [(max(0, s / 50 - .08), e / 50 + .12) for s, e in out if e - s >= 12]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    for k in ('mix', 'bed', 'vocal', 'lyrics', 'title'):
        ap.add_argument('--' + k)
    ap.add_argument('--bpm', type=float)
    ap.add_argument('--first', type=float, default=0.)
    ap.add_argument('--bar', type=int, default=4)
    ap.add_argument('--name', default='Голос', help='кто поёт')
    ap.add_argument('--key', default='C D E F G A B', help='ноты лада через пробел, например "F# G# A B C# D E"')
    ap.add_argument('--keyname', default='до мажор')
    ap.add_argument('--stem', action='append', default=[], metavar='ID=ФАЙЛ')
    ap.add_argument('--out', default=str(HERE / 'data'))
    ap.add_argument('--force', action='store_true')
    a = ap.parse_args()
    if not (a.mix or a.bed):
        sys.exit('Нужен --mix или --bed. Справка: python new.py -h')
    out = Path(a.out)
    if (out / 'data.json').exists() and not a.force:
        sys.exit(f'В {out} уже лежит трек. Другая папка: --out, заменить этот: --force')
    (out / 'audio').mkdir(parents=True, exist_ok=True)
    (out / 'vox').mkdir(exist_ok=True)

    mix = load(a.mix) if a.mix else None
    bed = load(a.bed) if a.bed else None
    n = len(mix if mix is not None else bed)
    voc = fit(load(a.vocal), n) if a.vocal else None
    if bed is None:
        bed = mix - voc if voc is not None else mix
    bed = fit(bed, n)
    if mix is None:
        mix = bed + voc if voc is not None else bed
    dur = n / SR

    audio = []
    for id_, name, x in (('mix', 'Весь трек', mix), ('base', 'Музыка', bed), ('vox', 'Голоса', voc)):
        if x is not None:
            save(x, out / 'audio' / f'{id_}.mp3', MP3)
            audio.append({'id': id_, 'name': name, 'file': f'audio/{id_}.mp3', 'on': id_ == 'mix'})
    for s in a.stem:
        id_, f = s.split('=', 1)
        save(fit(load(f), n), out / 'audio' / f'{id_}.mp3', MP3)
        audio.append({'id': id_, 'name': id_, 'file': f'audio/{id_}.mp3', 'on': False})
    save(bed, out / 'audio' / 'bed.flac', FLAC)

    beats = find_beats(mix, dur, a)
    lines = [l.strip() for l in Path(a.lyrics).read_text('utf-8').splitlines() if l.strip()] if a.lyrics else []
    src, phrases = [], []
    for k, (s, e) in enumerate(split(voc) if voc is not None else []):
        e = min(e, dur)
        t0, t1 = max(0., s - HND), min(dur, e + HND)
        save(voc[int(t0 * SR):int(t1 * SR)], out / 'vox' / f'{k:02d}.flac', FLAC)
        text = lines[k] if k < len(lines) else f'Фраза {k + 1}'
        src.append({'src': k, 'file': f'vox/{k:02d}.flac', 't': round(t0, 4), 'len': round(t1 - t0, 4),
                    'a0': round(s - t0, 4), 'b0': round(e - t0, 4), 'text': text, 'who': a.name, 'opts': {}})
        phrases.append({'t': round(s, 3), 'd': round(e - s, 3), 'text': text, 'who': a.name})

    bars = int(np.ceil(len(beats) / a.bar))
    data = {'title': a.title or Path(a.mix or a.bed).stem, 'build': 'v1',
            'exported': datetime.now().isoformat(timespec='seconds'), 'duration': round(dur, 4), 'barBeats': a.bar,
            'beats': [round(float(b), 4) for b in beats], 'sections': [{'bar0': 0, 'bar1': bars, 'name': 'трек'}],
            'roots': [], 'key': {'name': a.keyname, 'scale': a.key.split()}, 'audio': audio, 'parts': [],
            'phrases': phrases, 'peaksPerSec': 100, 'peaks': peaks(mix)}
    dump = lambda o: json.dumps(o, ensure_ascii=False, separators=(',', ':'))
    (out / 'vox_src.json').write_text(dump({'build': 'v1', 'fmt': 2, 'main': a.name,
                                            'beat': float(np.median(np.diff(beats))), 'src': src}), 'utf-8')
    for old in ('vox.json', 'vox_prev.json'):      # прежняя раскладка относилась к другим кускам
        if (out / old).exists():
            (out / old).rename(out / (old + '.old'))
    (out / 'data.json').write_text(dump(data), 'utf-8')
    print(f'Готово: {out}. Длина {dur:.1f} с, долей {len(beats)}, кусков голоса {len(src)}.')
    print('Дальше: python server.py', '' if out == HERE / 'data' else f'"{out}"')


if __name__ == '__main__':
    main()
