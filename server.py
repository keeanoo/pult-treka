# -*- coding: utf-8 -*-
"""Пульт трека: локальный сервер. Только стандартная библиотека.

python server.py [папка_данных] [порт]     по умолчанию: data, 8795
"""
import json
import time
import os
import re
import socket
import struct
import subprocess
import sys
import threading
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

HERE = Path(__file__).resolve().parent
DATA = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else HERE / 'data'
PORT = int(sys.argv[2]) if len(sys.argv) > 2 else 8795
TAKES = DATA / 'takes'
TRASH = TAKES / '_корзина'
MARKS = DATA / 'marks.json'

PAGES = {'/': 'index.html', '/index.html': 'index.html', '/app.js': 'app.js', '/style.css': 'style.css',
         '/vox': 'vox.html', '/vox.html': 'vox.html', '/vox.js': 'vox.js'}
VOX = DATA / 'vox.json'
# типы заданы явно: на Windows mimetypes берёт их из реестра, и там бывает что угодно
MIME = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
        '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
        '.mp3': 'audio/mpeg', '.flac': 'audio/flac', '.wav': 'audio/wav', '.mid': 'audio/midi'}
ID_RE = re.compile(r'[0-9A-Za-z_-]{1,80}')
INSTRUMENTS = {'vib', 'clar', 'bass', 'drums', 'any'}
LOCK = threading.RLock()


class Bad(Exception):
    pass


def write_atomic(path, raw):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + '.tmp')
    with open(tmp, 'wb') as f:
        f.write(raw)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


def dump(obj):
    return json.dumps(obj, ensure_ascii=False, indent=1).encode('utf-8')


# ---------- MIDI-файл (SMF, формат 0) ----------
def varlen(n):
    out = [n & 0x7F]
    while n > 0x7F:
        n >>= 7
        out.append((n & 0x7F) | 0x80)
    return bytes(reversed(out))


def make_mid(take):
    """Темп 120, 480 тиков на четверть: 960 тиков = 1 секунда трека, ноль файла = ноль трека."""
    ch = 9 if take.get('instrument') == 'drums' else 0
    ev = []  # (тик, порядок, байты); конец ноты раньше начала следующей
    for n in take.get('notes') or []:
        a = max(0, round(n['t'] * 960))
        b = max(a + 1, round((n['t'] + n['d']) * 960))
        ev.append((a, 1, bytes([0x90 | ch, n['m'], max(1, min(127, round(n['v'] * 127)))])))
        ev.append((b, 0, bytes([0x80 | ch, n['m'], 0])))
    cc = take.get('cc')
    for p in take.get('points') or []:
        if cc == 'pb':
            v = round(p['v'] * 16383)
            raw = bytes([0xE0, v & 0x7F, v >> 7])
        else:  # записано мышью (номера нет): пишем как CC 11
            raw = bytes([0xB0, cc if isinstance(cc, int) else 11, round(p['v'] * 127)])
        ev.append((max(0, round(p['t'] * 960)), 1, raw))
    ev.sort(key=lambda e: (e[0], e[1]))
    name = str(take.get('name', '')).encode('utf-8')[:200]
    trk = b'\x00\xff\x03' + varlen(len(name)) + name + b'\x00\xff\x51\x03' + (500000).to_bytes(3, 'big')
    last = 0
    for tick, _, raw in ev:
        trk += varlen(tick - last) + raw
        last = tick
    trk += b'\x00\xff\x2f\x00'
    return b'MThd' + struct.pack('>IHHH', 6, 0, 1, 480) + b'MTrk' + struct.pack('>I', len(trk)) + trk


# ---------- дубли ----------
def num(x, lo, hi):
    if isinstance(x, bool) or not isinstance(x, (int, float)) or not lo <= x <= hi:
        raise Bad('неверное число')
    return x


def check_take(t):
    if not isinstance(t, dict):
        raise Bad('неверный дубль')
    t.setdefault('kind', 'notes')
    if t['kind'] == 'curve':
        if not isinstance(t.get('points'), list) or not isinstance(t.get('target'), str):
            raise Bad('в кривой нет points или target')
        for p in t['points']:
            num(p['t'], 0, 86400), num(p['v'], 0, 1)
        if t.get('cc') not in (None, 'pb'):
            t['cc'] = int(num(t['cc'], 0, 127))
    elif t['kind'] == 'notes':
        if not isinstance(t.get('notes'), list):
            raise Bad('в дубле нет списка notes')
        for n in t['notes']:
            num(n['t'], 0, 86400), num(n['d'], 0, 86400), num(n['v'], 0, 1)
            n['m'] = int(num(n['m'], 0, 127))
        if t.get('instrument') not in INSTRUMENTS:
            t['instrument'] = 'any'
    else:
        raise Bad('неизвестный вид дубля')


def good_id(v):
    if not isinstance(v, str) or not ID_RE.fullmatch(v):
        raise Bad('неверный id')
    return v


def save_take(t):
    check_take(t)
    with LOCK:
        now = datetime.now()
        if t.get('id'):
            tid = good_id(t['id'])
            path = TAKES / (tid + '.json')
            if path.exists():  # поля, которых страница не знает, сохраняются
                t = {**json.loads(path.read_text('utf-8')), **t}
        else:
            stem = now.strftime('%Y%m%d_%H%M%S_') + '%03d' % (now.microsecond // 1000)
            tail = 'curve' if t['kind'] == 'curve' else t['instrument']
            tid, k = f'{stem}_{tail}', 1
            while (TAKES / (tid + '.json')).exists():
                k += 1
                tid = f'{stem}-{k}_{tail}'
            t['id'] = tid
        t.setdefault('created', now.isoformat(timespec='seconds'))
        write_atomic(TAKES / (tid + '.mid'), make_mid(t))
        write_atomic(TAKES / (tid + '.json'), dump(t))
    return t


def list_takes():
    out, broken = [], []
    with LOCK:
        for p in sorted(TAKES.glob('*.json')):
            try:
                t = json.loads(p.read_text('utf-8'))
                check_take(t)
                t['id'] = p.stem
                out.append(t)
            except Exception:
                broken.append(p.name)
    return {'takes': out, 'broken': broken}


def delete_take(tid):
    tid = good_id(tid)
    with LOCK:
        if not (TAKES / (tid + '.json')).exists():
            raise Bad('такого дубля нет')
        TRASH.mkdir(parents=True, exist_ok=True)
        tail = ''
        if (TRASH / (tid + '.json')).exists():
            tail = datetime.now().strftime('__%Y%m%d_%H%M%S_%f')
        for ext in ('.json', '.mid'):
            src = TAKES / (tid + ext)
            if src.exists():
                os.replace(src, TRASH / (tid + tail + ext))


# ---------- замечания ----------
def read_marks():
    with LOCK:
        d = json.loads(MARKS.read_text('utf-8')) if MARKS.exists() else {}
        d.setdefault('marks', [])
        d.setdefault('deleted', [])
        return d


def change_marks(req):
    """{"op":"save","mark":{...}} или {"op":"delete","id":"..."}"""
    with LOCK:
        d = read_marks()
        if req.get('op') == 'save':
            m = req.get('mark')
            if not isinstance(m, dict):
                raise Bad('нет замечания')
            good_id(m.get('id'))
            num(m.get('t'), 0, 86400)
            if m.get('t1') is not None:
                num(m['t1'], 0, 86400)
            old = next((x for x in d['marks'] if x['id'] == m['id']), None)
            if old:
                old.update(m)
            else:
                d['marks'].append(m)
                d['deleted'] = [x for x in d['deleted'] if x['id'] != m['id']]
            d['marks'].sort(key=lambda x: x['t'])
        elif req.get('op') == 'delete':
            d['deleted'] += [x for x in d['marks'] if x['id'] == req.get('id')]
            d['marks'] = [x for x in d['marks'] if x['id'] != req.get('id')]
        else:
            raise Bad('неизвестное действие')
        write_atomic(MARKS, dump(d))
        return d


# ---------- раскладка голоса ----------
def save_vox(req):
    """{"build":"v8d","clips":[{id,src,t,a,b,gain,off,note}]} — куски голоса, как их расставил человек"""
    clips = req.get('clips')
    if not isinstance(clips, list) or len(clips) > 400:
        raise Bad('нет кусков')
    out = []
    for c in clips:
        good_id(c.get('id'))
        e = {'id': c['id'], 'src': int(c['src']), 't': round(num(c.get('t'), -10, 86400), 4),
             'a': round(num(c.get('a'), 0, 600), 4), 'b': round(num(c.get('b'), 0, 600), 4),
             'gain': round(num(c.get('gain', 1), 0, 4), 3), 'off': bool(c.get('off')),
             'note': str(c.get('note') or '')[:500]}
        if e['b'] - e['a'] < .05 or e['src'] < 0:
            raise Bad('кусок короче 0,05 с')
        out.append(e)
    try:
        need = json.loads((DATA / 'vox_src.json').read_text(encoding='utf-8')).get('fmt', 1)
    except Exception:
        need = 1
    if int(req.get('fmt') or 1) != need:
        raise Bad('куски голоса обновились, обновите страницу (F5)')
    with LOCK:
        if VOX.exists():
            os.replace(VOX, VOX.with_name('vox_prev.json'))
        write_atomic(VOX, dump({'build': str(req.get('build') or '')[:40], 'fmt': need, 'saved': time.strftime('%Y-%m-%dT%H:%M:%S'),
                                'clips': sorted(out, key=lambda x: x['t'])}))
    return {'ok': True, 'n': len(out)}


def reset_vox():
    with LOCK:
        if VOX.exists():
            os.replace(VOX, VOX.with_name('vox_prev.json'))
    return {'ok': True}


# ---------- сборка трека по раскладке ----------
BUILD = {'state': 'idle'}
BLOG = DATA / 'build.log'


def build_status():
    with LOCK:
        p = BUILD.get('proc')
        if BUILD['state'] == 'run' and p.poll() is not None:
            BUILD['ended'] = time.time()
            try:
                ok = 'ГОТОВО' in BLOG.read_text('utf-8', 'replace')[-400:]
            except OSError:
                ok = False
            BUILD['state'] = 'ok' if ok else 'fail'
        out = {'state': BUILD['state']}
        if 'started' in BUILD:
            out['sec'] = int(BUILD.get('ended', time.time()) - BUILD['started'])
        return out


def start_build():
    with LOCK:
        if build_status()['state'] == 'run':
            return build_status()
        cmd = [sys.executable, str(HERE / 'build.py'), str(DATA)]
        log = open(BLOG, 'w', encoding='utf-8')
        BUILD.clear()
        BUILD.update(state='run', started=time.time(),
                     proc=subprocess.Popen(cmd, cwd=HERE, stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                                           creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0)))
        return build_status()


# ---------- HTTP ----------
class H(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    server_version = 'Pult'

    def log_message(self, *a):
        pass

    def send(self, code, body=b'', ctype='application/json; charset=utf-8', extra=()):
        if not isinstance(body, bytes):
            body = json.dumps(body, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-cache')
        for k, v in extra:
            self.send_header(k, v)
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(body)

    def local(self):
        """Чужая страница в браузере не должна читать папку данных и писать в неё."""
        hosts = {f'127.0.0.1:{PORT}', f'localhost:{PORT}'}
        origin = self.headers.get('Origin')
        return self.headers.get('Host') in hosts and (not origin or origin.split('//')[-1] in hosts)

    def find(self, path):
        if path in PAGES:
            return HERE / PAGES[path]
        rel = unquote(path)
        if not rel.startswith('/data/') or any(c in rel for c in '\\:\0'):
            return None
        p = (DATA / rel[6:].lstrip('/')).resolve()
        return p if p.is_relative_to(DATA) and p.is_file() and p.suffix in MIME else None

    def do_GET(self):
        if not self.local():
            return self.send(403, {'error': 'только с этого компьютера'})
        path = urlsplit(self.path).path
        try:
            if path == '/api/ping':
                return self.send(200, {'pult': True, 'data': str(DATA)})
            if path == '/api/takes':
                return self.send(200, list_takes())
            if path == '/api/marks':
                return self.send(200, read_marks())
            if path == '/api/build':
                return self.send(200, build_status())
            if path == '/api/vox':
                return self.send(200, json.loads(VOX.read_text('utf-8')) if VOX.exists() else {})
            f = self.find(path)
            if not f:
                return self.send(404, {'error': 'нет такого файла'})
            self.send_file(f)
        except (ConnectionError, TimeoutError):
            self.close_connection = True
        except Exception as e:
            self.send(500, {'error': str(e)})

    do_HEAD = do_GET

    def send_file(self, f):
        size, ctype = f.stat().st_size, MIME[f.suffix]
        a, b, code, extra = 0, size - 1, 200, [('Accept-Ranges', 'bytes')]
        m = re.fullmatch(r'bytes=(\d*)-(\d*)', self.headers.get('Range') or '')
        if m and (m[1] or m[2]):
            if m[1]:
                a = int(m[1])
                b = min(int(m[2]), size - 1) if m[2] else size - 1
            else:
                a = max(0, size - int(m[2]))
            if a >= size or a > b:
                return self.send(416, b'', ctype, [('Content-Range', f'bytes */{size}')])
            code = 206
            extra.append(('Content-Range', f'bytes {a}-{b}/{size}'))
        with open(f, 'rb') as h:
            h.seek(a)
            self.send(code, h.read(b - a + 1), ctype, extra)

    def do_POST(self):
        n = int(self.headers.get('Content-Length') or 0)
        if n > 20_000_000:
            self.close_connection = True
            return self.send(413, {'error': 'слишком большой запрос'})
        raw = self.rfile.read(n)
        if not self.local() or 'application/json' not in (self.headers.get('Content-Type') or ''):
            return self.send(403, {'error': 'запрос отклонён'})
        path = urlsplit(self.path).path
        try:
            req = json.loads(raw)
            if not isinstance(req, dict):
                raise Bad('ожидается объект')
            if path == '/api/take':
                return self.send(200, save_take(req))
            if path == '/api/take/delete':
                delete_take(req.get('id'))
                return self.send(200, {'ok': True})
            if path == '/api/marks':
                return self.send(200, change_marks(req))
            if path == '/api/vox':
                return self.send(200, save_vox(req))
            if path == '/api/build':
                return self.send(200, start_build())
            if path == '/api/vox/reset':
                return self.send(200, reset_vox())
            self.send(404, {'error': 'нет такого адреса'})
        except (Bad, ValueError, KeyError, TypeError) as e:
            self.send(400, {'error': str(e)})
        except ConnectionError:
            self.close_connection = True
        except Exception as e:
            self.send(500, {'error': str(e)})


class Server(ThreadingHTTPServer):
    daemon_threads = True
    # на Windows «reuse» позволяет молча сесть на чужой занятый порт
    allow_reuse_address = False

    def server_bind(self):
        if hasattr(socket, 'SO_EXCLUSIVEADDRUSE'):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


if __name__ == '__main__':
    TAKES.mkdir(parents=True, exist_ok=True)
    try:
        srv = Server(('127.0.0.1', PORT), H)
    except OSError as e:
        sys.exit(f'Порт {PORT} занят другой программой ({e}). Укажите другой: python server.py data 8796')
    if sys.stdout:
        print(f'http://127.0.0.1:{PORT}', flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
