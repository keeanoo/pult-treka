# -*- coding: utf-8 -*-
"""Чтение и запись звука через ffmpeg: 48 кГц, стерео, float32."""
import subprocess

import numpy as np

SR = 48000
FLAC = ['-c:a', 'flac', '-sample_fmt', 's16']
MP3 = ['-c:a', 'libmp3lame', '-b:a', '160k']


def load(path):
    r = subprocess.run(['ffmpeg', '-v', 'error', '-i', str(path), '-f', 'f32le', '-ac', '2', '-ar', str(SR), '-'],
                       capture_output=True)
    if r.returncode:
        raise SystemExit(f'ffmpeg не прочитал {path}: {r.stderr.decode("utf-8", "replace")[-300:]}')
    return np.frombuffer(r.stdout, np.float32).reshape(-1, 2).astype(np.float32)


def save(x, path, codec):
    r = subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'f32le', '-ac', '2', '-ar', str(SR), '-i', '-', *codec, str(path)],
                       input=np.ascontiguousarray(x, np.float32).tobytes(), capture_output=True)
    if r.returncode:
        raise SystemExit(f'ffmpeg не записал {path}: {r.stderr.decode("utf-8", "replace")[-300:]}')


def fit(x, n):
    return x[:n] if len(x) >= n else np.vstack([x, np.zeros((n - len(x), 2), np.float32)])


def peaks(x, per_sec=100):
    m = np.abs(x).max(axis=1)
    edges = (np.arange(int(len(m) / SR * per_sec)) * SR / per_sec).astype(int)
    pk = np.maximum.reduceat(m, edges) if len(edges) else np.zeros(1)
    return np.round(pk / max(float(pk.max()), 1e-9) * 99).astype(int).tolist()
