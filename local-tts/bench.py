"""Run with the tts-twitch Python on Windows. Local fixtures only, no playback."""
import base64
import ctypes as ct
from ctypes import wintypes as wt
import io
import json
import os
from pathlib import Path
import runpy
import sys
import tempfile
import threading
import time
import wave
from unittest.mock import patch
import statistics as st

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "local-tts"))
sys.path.insert(0, str(ROOT.parent / "tts-twitch"))
from telemetry import GpuMeter

OUT = ROOT / "artifacts" / "voice-lab" / "local-bench"
OUT.mkdir(exist_ok=True, parents=True)
VOICES = ("Осёл (локально)", "Геральт (локально)")
TEXTS = (
    "Чат, вы тоже это видели? Он сам спрыгнул с моста.",
    "Погоди, а вот эту кнопку точно можно нажимать?",
    "Ведьмак за работу берёт монетой. Но сегодня сойдёт и подписка.",
    "Я не ору! Я очень спокойно объясняю, что мы сейчас упадём!",
    "Проверка голоса. Раз, два, три.",
    "На этот раз я точно знаю, куда мы идём!",
)
clock = time.perf_counter
lib = ct.WinDLL("nvml.dll")
dev = ct.c_void_p()
assert lib.nvmlInit_v2() == 0
assert lib.nvmlDeviceGetHandleByIndex_v2(0, ct.byref(dev)) == 0


def card():
    mem, util = (ct.c_uint64 * 3)(), (ct.c_uint32 * 2)()
    assert lib.nvmlDeviceGetMemoryInfo(dev, ct.byref(mem)) == 0
    assert lib.nvmlDeviceGetUtilizationRates(dev, ct.byref(util)) == 0
    return util[0], mem[2] / 2**20


def cpu(handle):
    times = [ct.c_uint64() for _ in range(4)]
    assert ct.windll.kernel32.GetProcessTimes(handle, *(ct.byref(t) for t in times))
    return (times[2].value + times[3].value) * 1e-7 + time.process_time()


def ram(handle):
    class Memory(ct.Structure):
        _fields_ = [('size', wt.DWORD), ('faults', wt.DWORD), ('peak', ct.c_size_t),
                    ('working', ct.c_size_t), ('other', ct.c_size_t * 6)]
    m = Memory()
    assert ct.windll.psapi.GetProcessMemoryInfo(handle, ct.byref(m), ct.sizeof(m))
    return m.working / 2**20


def run(handle, device):
    engine = handle.__globals__['pocket']
    req = dict(device=device, voice=VOICES[0], warm=True)
    before = card()
    t = clock()
    assert handle(req)['warmed']
    warm = clock()-t
    assert handle(dict(req,voice=VOICES[1]))['warmed']
    proc = engine.process
    child = wt.HANDLE(int(proc._handle))
    meter = GpuMeter(proc.pid)
    print(device, 'warm',round(warm,3),'baseline',before,'after',card(),'RAM',round(ram(child)))
    rows, samples = [], []
    stop = threading.Event()
    def sample():
        while not stop.wait(.165):
            samples.append((clock(),cpu(child),*meter.read(),*card(),ram(child)))
    monitor = threading.Thread(target=sample, daemon=True)
    monitor.start()
    try:
        time.sleep(1.2)
        idle = samples[:]
        start, ticks = clock(), cpu(child)
        for i, text in enumerate(TEXTS):
            for voice in VOICES:
                name = handle.__globals__['POCKET_VOICES'][voice]
                frames, audio = [], bytearray()
                def consume(item):
                    audio.extend(base64.b64decode(item['pcm'],validate=True))
                    frames.append((clock()-ts, len(audio)/48000))
                handle.__globals__['send'] = consume
                ts = clock()
                result = handle(dict(device=device, voice=voice, text=text, stream=True))
                end = clock()-ts
                assert result == {'done':True}, result
                preroll = next(t for t,sec in frames if sec >= .240)
                gap = max(0.,max(t-preroll-frames[k-1][1] for k,(t,sec) in enumerate(frames) if k))
                row = [name, i, 1000*frames[0][0], 1000*preroll, end, len(audio)/48000, gap]
                rows.append(row)
                print(*[round(v,3) if isinstance(v,float) else v for v in row])
                with wave.open(str(OUT / f'{device}-{name}-{i}.wav'),'wb') as f:
                    f.setparams((1,2,24000,0,'NONE',''))
                    f.writeframes(audio)
        load = 100*(cpu(child)-ticks)/(clock()-start)/os.cpu_count()
        active = samples[len(idle)+1:]
        costs = [100*(b[1]-a[1])/(b[0]-a[0])/os.cpu_count() for a,b in zip(active,active[1:])]
        def stats(data, i):
            q=[s[i] for s in data if s[i] is not None]
            return [round(f(q),2) for f in (min, st.mean, max)] if q else []
        report = dict(warm=warm,cpu=load,cpuPeak=max(costs),idleCpu=100*(idle[-1][1]-idle[0][1])/(idle[-1][0]-idle[0][0])/os.cpu_count(),
            msMedianFirst=st.median(r[2] for r in rows), msMedianBuffer=st.median(r[3] for r in rows),
            msMaxBuffer=max(r[3] for r in rows), secMedianAll=st.median(r[4] for r in rows),
            gpu=stats(active,2),vram=stats(active,3),globalGPU=stats(active,4),globalUsed=stats(active,5),
            ram=stats(active,6),idleGpu=stats(idle,2),idleVram=stats(idle,3),before=before)
        print(json.dumps(report),flush=True)
        (OUT/f'{device}.json').write_text(json.dumps(dict(report=report, rows=rows, samples=samples),indent=2))
    finally:
        stop.set()
        monitor.join()
        meter.close()


if __name__ == '__main__':
    devices = sys.argv[1:] or ['cpu','cuda']
    with tempfile.TemporaryDirectory() as d:
        (Path(d)/'config.toml').write_text('volume=1.0\n', encoding='utf-8')
        with patch.object(sys,'argv',['speech.py',d]),patch.object(sys,'stdin',io.StringIO()),patch.object(sys,'stdout',io.StringIO()):
            handle = runpy.run_path(str(ROOT/'app'/'speech.py'))['handle']
        assert set(VOICES).issubset(handle({})['voices'])
        try:
            for device in devices:
                run(handle, device)
        finally:
            handle.__globals__['pocket'].close()
        time.sleep(.5)
        print('after close', card())
