"""Replay the committed Scratch corpus through scratch-vm and the Dartsnut engine."""

import argparse
import base64
from io import BytesIO
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import math
from pathlib import Path
from queue import Queue
from secrets import token_hex
import subprocess
from tempfile import TemporaryDirectory
from threading import Thread
from urllib.request import urlopen
from zipfile import ZIP_DEFLATED, ZipFile
import tarfile

import numpy as np
import skia
from pydartsnut_scratch import values
from pydartsnut_scratch.inputs import InputState
from pydartsnut_scratch.project import load
from pydartsnut_scratch.renderer import STAGE_HEIGHT, STAGE_WIDTH
from pydartsnut_scratch.runtime import Engine

HERE = Path(__file__).resolve().parent
FIXTURES = HERE.parents[1] / 'tests' / 'fixtures' / 'scratch-corpus'
BUNDLES = (
    ('scratch-vm', '4.2.0', '1c65615f0ccd3a6e8add99e512ede9f4f6fc604a57f93fd1f1e5f351d4378c72'),
    ('scratch-render', '1.0.13', '3dd467bb533f0e4a7289ed1abbf681e8f3be7939ff9033374cb8c3016a302066'),
    ('scratch-storage', '2.3.5', 'bb7a12bf649e433e6e81c87983948ba2cec19f67aeb26b8ac6125bd50a0bc4c8'),
)


def browser_bundles():
    for name, version, digest in BUNDLES:
        url = f'https://registry.npmjs.org/{name}/-/{name}-{version}.tgz'
        with urlopen(url, timeout=15) as response:
            data = response.read()
        if sha256(data).hexdigest() != digest:
            raise ValueError(f'Unexpected SHA-256 for {name}@{version}')
        with tarfile.open(fileobj=BytesIO(data)) as archive:
            yield f'{name}.js', archive.extractfile(f'package/dist/web/{name}.js').read()


def browser_replay(chrome, fixtures, configs):
    scripts = [f'{name}.js' for name, _, _ in BUNDLES] + ['parity_oracle.js']
    page = '<!doctype html><meta charset=utf-8>' + ''.join(
        f'<script defer src="{name}"></script>' for name in scripts
    )
    token = f'/{token_hex(16)}/'
    payloads = {
        '': ('text/html', page.encode()),
        'config.json': ('application/json', json.dumps({'projects': configs}).encode()),
        'parity_oracle.js': ('text/javascript', (HERE / 'parity_oracle.js').read_bytes()),
    }
    payloads.update((name, ('text/javascript', data)) for name, data in browser_bundles())
    for path, config in zip(fixtures, configs, strict=True):
        payloads[config['path']] = ('application/octet-stream', path.read_bytes())
    received = Queue()

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            item = payloads.get(self.path.removeprefix(token)) if self.path.startswith(token) else None
            if item is None:
                return self.send_error(404)
            mime, content = item
            self.send_response(200)
            self.send_header('Content-Type', mime)
            self.send_header('Content-Length', str(len(content)))
            self.send_header('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-eval'; img-src 'self' blob: data:; style-src 'unsafe-inline'; font-src data:; object-src 'none'")
            self.end_headers()
            self.wfile.write(content)

        def do_POST(self):
            if self.path != token + 'result' or self.headers.get('Origin') != origin:
                return self.send_error(403)
            received.put(self.rfile.read(int(self.headers['Content-Length'])))
            self.send_response(204)
            self.end_headers()

        def log_message(self, *_args):
            pass

    with ThreadingHTTPServer(('127.0.0.1', 0), Handler) as server, TemporaryDirectory() as profile:
        origin = f'http://127.0.0.1:{server.server_port}'
        worker = Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            with subprocess.Popen(
                [chrome, '--headless', '--disable-background-networking', '--no-first-run',
                 '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
                 f'--user-data-dir={profile}', origin + token],
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            ) as browser:
                try:
                    import time
                    from queue import Empty
                    deadline = time.monotonic() + 60
                    while True:
                        try:
                            result = json.loads(received.get(timeout=1))
                            break
                        except Empty:
                            if browser.poll() is not None or time.monotonic() >= deadline:
                                raise RuntimeError('Chrome exited or timed out before returning the Scratch replay') from None
                finally:
                    if browser.poll() is None:
                        browser.terminate()
        finally:
            server.shutdown()
            worker.join()
    if 'error' in result:
        raise RuntimeError(result['error'])
    return result['results']


def canonical(value):
    if isinstance(value, dict):
        return {key: canonical(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [canonical(item) for item in value]
    if isinstance(value, float):
        return round(value, 6) if math.isfinite(value) else None
    return value


def trace_bytes(trace):
    return json.dumps(trace, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()


def engine_replay(path, config):
    state = config['seed']

    def pick(low, high):
        nonlocal state
        state = state * 16807 % 2147483647
        return low + ((state - 1) * (high - low + 1) // 2147483646)

    inputs = InputState()
    project = load(path)
    engine = Engine(project, inputs)
    rows, frames = [], []
    sound_starts = []
    play_sound = engine.play_sound

    def trace_sound(thread, sound, *, wait=False):
        if sound is not None:
            sound_starts.append([thread.target.name, sound.name])
        return play_sound(thread, sound, wait=wait)

    engine.play_sound = trace_sound
    engine.green_flag()
    old_pick = values.random.randint
    values.random.randint = pick
    try:
        for tick in range(1, config['ticks'] + 1):
            event = config['inputs'].get(tick, {'x': 0, 'y': 0, 'down': False})
            inputs.pointer = (event['x'], event['y'])
            inputs.mouse_down = event['down']
            frames.append(engine.tick()[:STAGE_HEIGHT * STAGE_WIDTH * 3])
            rows.append(canonical({
                'targets': [{
                    'name': target.name, 'clone': target.is_clone, 'x': target.x, 'y': target.y,
                    'direction': target.direction, 'size': target.size, 'visible': target.visible,
                    'costume': target.current_costume, 'effects': target.effects,
                    'variables': {key: pair[1] for key, pair in (target.variables | target.lists).items()},
                } for target in project.targets()],
                'soundStarts': sound_starts,
            }))
            sound_starts.clear()
    finally:
        values.random.randint = old_pick
    return rows, frames


def reference_replay(rows):
    states, frames = [], []
    for row in rows:
        png = base64.b64decode(row.pop('pixels'))
        states.append(canonical(row))
        image = skia.Image.MakeFromEncoded(png)
        rgba = image.toarray(colorType=skia.ColorType.kRGBA_8888_ColorType)
        frames.append(rgba[:, :, :3].tobytes())
    return states, frames


def index_targets(targets):
    result = {}
    for target in targets:
        state = dict(target)
        name = state.pop('name') or '(unnamed)'
        clone = state.pop('clone')
        state['effects'] = {key: value for key, value in state['effects'].items() if value != 0}
        label = f'{name} (clone)' if clone else name
        key, occurrence = label, 1
        while key in result:
            occurrence += 1
            key = f'{label} [{occurrence}]'
        result[key] = state
    return result


def changes(reference, engine):
    fields = ['soundStarts'] if reference['soundStarts'] != engine['soundStarts'] else []
    reference, engine = index_targets(reference['targets']), index_targets(engine['targets'])
    for name in sorted(reference.keys() | engine.keys()):
        if name not in reference or name not in engine:
            fields.append(f'{name}.presence')
        else:
            fields.extend(f'{name}.{field}' for field, value in reference[name].items() if engine[name][field] != value)
    return fields


def pixel_changes(reference, engine):
    if len(reference) != len(engine) or len(reference) != STAGE_HEIGHT * STAGE_WIDTH * 3:
        raise ValueError('Replay returned the wrong stage size')
    expected = np.frombuffer(reference, dtype=np.uint8).reshape(-1, 3)
    actual = np.frombuffer(engine, dtype=np.uint8).reshape(-1, 3)
    return int(np.count_nonzero((expected != actual).any(axis=1)))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--chrome', required=True, help='Chrome or Chromium executable')
    parser.add_argument('--ticks', default=240, type=int)
    parser.add_argument('--seed', default=1, type=int)
    parser.add_argument('--out', type=Path, help='Directory for traces and RGB frame goldens')
    args = parser.parse_args()
    if not (1 <= args.seed < 2147483647) or args.ticks <= 0:
        parser.error('Use a positive tick count and a seed between 1 and 2147483646')
    fixtures = [FIXTURES / f'{name}.sb3' for name in ('Animate this audio', 'Flappy Bird!')]
    configs = []
    for index, path in enumerate(fixtures):
        # Flappy's menu expects one click on Start, then repeated taps in play.
        inputs = {4: {'x': -75, 'y': -96, 'down': True}} if index == 1 else {}
        if index == 1:
            inputs.update((tick, {'x': 0, 'y': 0, 'down': True}) for tick in range(20, args.ticks + 1, 10))
        with ZipFile(path) as project:
            manifest = json.loads(project.read('project.json'))
        for target in manifest['targets']:
            for block in target['blocks'].values():
                if isinstance(block, dict) and block['opcode'] in ('sensing_current', 'sensing_dayssince2000'):
                    raise ValueError(f'{path.name} uses wall-clock reporters outside this corpus comparison')
        configs.append({'path': f'{index}.sb3', 'seed': args.seed, 'ticks': args.ticks, 'inputs': inputs})

    replayed = browser_replay(args.chrome, fixtures, configs)
    for path, config, runs in zip(fixtures, configs, replayed, strict=True):
        scratch, engine = reference_replay(runs[0]), engine_replay(path, config)
        for label, first, second in (
            ('scratch-vm', scratch, reference_replay(runs[1])),
            ('Dartsnut', engine, engine_replay(path, config)),
        ):
            if trace_bytes(first[0]) != trace_bytes(second[0]) or first[1] != second[1]:
                raise RuntimeError(f'{path.name}: {label} replay differed with the same seed')
        print(f'{path.name} | seed {args.seed} | {args.ticks} ticks | both replays byte-identical')
        state_total = pixel_total = 0
        for tick, (reference, actual, expected_pixels, actual_pixels) in enumerate(
            zip(scratch[0], engine[0], scratch[1], engine[1], strict=True), start=1,
        ):
            fields = changes(reference, actual)
            pixels = pixel_changes(expected_pixels, actual_pixels)
            state_total += bool(fields)
            pixel_total += bool(pixels)
            print(f'  {tick:03d} | state {len(fields):3} fields | pixels {pixels:5}', end='')
            print(f' | {", ".join(fields[:4])}' if fields else '')
        print(f'  State differed on {state_total} ticks. Pixels differed on {pixel_total} ticks.')
        if args.out:
            args.out.mkdir(parents=True, exist_ok=True)
            with ZipFile(args.out / f'{path.stem}.zip', 'w', compression=ZIP_DEFLATED) as archive:
                for label, (states, frames) in (('scratch', scratch), ('dartsnut', engine)):
                    archive.writestr(f'{label}.json', trace_bytes(states))
                    archive.writestr(f'{label}.rgb', b''.join(frames))


if __name__ == '__main__':
    main()
