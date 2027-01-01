"""Private UTF-8 pipe. Do not start a second Twitch client or download models."""
import base64, io, json, os, random, stat, subprocess, sys, wave
from pathlib import Path

pipe = sys.stdout
sys.stdout = sys.stderr
base = Path(sys.argv[1])
sys.path.insert(0, str(base))
from tts_twitch.config import EffectSettings, VoiceSettings, load_config
from tts_twitch.text import clean, find_banned
from tts_twitch.voice import Speaker
import numpy as np

cfg = load_config(base / 'config.toml')
speaker = Speaker(cfg)
pending_random = {}  # One first utterance per warmed pool, matching the desktop cache.
POCKET_VOICES = {
    'Осёл (локально)': 'donkey',
    'Геральт (локально)': 'geralt',
    'Ведьма (локально)': 'witch',
    'Ли (локально)': 'li',
    'Дядя Валера (локально)': 'valera',
    'Баба Зина (локально)': 'zina',
    'Задрот (локально)': 'nerd',
    'Суккуб (локально)': 'succubus',
    'Демон (локально)': 'demon',
    'Футбольный комментатор (локально)': 'commentator',
    'Оператор техподдержки (локально)': 'support',
}
RUNTIME = 'cpython-3.11.18-windows-x86_64-none'
RESERVED = {name.casefold() for name in POCKET_VOICES}

def local_item(path, directory=False):
    info = path.lstat()
    if getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        raise ValueError()
    check = stat.S_ISDIR if directory else stat.S_ISREG
    if not check(info.st_mode):
        raise ValueError()
    return info

def voices_root():
    local = Path(os.environ.get('LOCALAPPDATA', ''))
    if not local.is_absolute() or local.drive.startswith('\\\\'):
        raise ValueError()
    root = local / 'Amethyst' / 'Voices'
    for folder in (local, root.parent, root):
        local_item(folder, directory=True)
    return root

def pocket_pack():
    try:
        folder = voices_root() / 'pocket-ru'
        for directory in (folder, folder / RUNTIME, folder / 'packages'):
            local_item(directory, directory=True)
        for file in ('worker.py', RUNTIME + '/python.exe', 'config.yaml', 'model.safetensors',
                     'tokenizer.model', 'ru-dict.sqlite', 'donkey.safetensors', 'geralt.safetensors'):
            if not local_item(folder / file).st_size:
                return None
        return folder
    except (OSError, ValueError):
        return None

def pocket_voice_present(pack, name):
    # pocket_pack already checked the two base voices. Add-ons are independent.
    key = POCKET_VOICES[name]
    if key in ('donkey', 'geralt'):
        return True
    try:
        return local_item(pack / f'{key}.safetensors').st_size > 0
    except (OSError, ValueError):
        return False

def extra_voices():
    # Keep these opt-in voices out of the legacy panel's shared config and models.
    result = {}
    try:
        folders = sorted(voices_root().iterdir())
    except (OSError, ValueError):
        return result
    taken = RESERVED | {s.casefold() for v in cfg.voices for s in (v.name, v.model)}
    taken.add('случайный из библиотеки')
    for folder in folders:
        try:
            local_item(folder, directory=True)
            manifest = folder / 'voice.json'
            model = folder / 'model.onnx'
            config = folder / 'model.onnx.json'
            if (local_item(manifest).st_size > 4096 or local_item(config).st_size > 2**20
                    or not local_item(model).st_size):
                continue
            data = json.loads(manifest.read_text(encoding='utf-8-sig'))
            name, speed = data['name'].strip(), data.get('speed', 1.0)
            if (not name or len(name) > 80 or not name.isprintable() or name.casefold() in taken
                    or type(speed) not in (int, float) or not 0.5 <= speed <= 2):
                continue
            # Avoid loading ONNX Runtime just to list the installed voices.
            meta = json.loads(config.read_text(encoding='utf-8'))
            if (meta.get('phoneme_type', 'espeak') not in ('espeak', 'text')
                    or not 8000 <= meta['audio']['sample_rate'] <= 96000
                    or not isinstance(meta['espeak']['voice'], str)
                    or not isinstance(meta['phoneme_id_map'], dict)
                    or not isinstance(meta.get('inference', {}), dict)
                    or meta['num_symbols'] < 1 or meta['num_speakers'] < 1):
                continue
            result[name] = VoiceSettings(name, str(model), EffectSettings(enabled=False), speed)
            taken.add(name.casefold())
        except (OSError, ImportError, ValueError, TypeError, KeyError, AttributeError, RecursionError):
            continue  # An incomplete pack must not disable the main library.
    return result

class InstalledPiper(Speaker):
    """Local-only models. Keep warmed sessions across catalog refreshes."""
    def _load(self, model):
        import onnxruntime as ort
        from piper import PiperVoice
        from piper.config import PiperConfig
        config = Path(model + '.json')
        stamp = (local_item(Path(model)).st_mtime_ns, local_item(config).st_mtime_ns)
        if model not in self._models or self._models[model][0] != stamp:
            meta = PiperConfig.from_dict(json.loads(config.read_text(encoding='utf-8')))
            if meta.phoneme_type not in ('espeak', 'text'):
                raise ValueError()
            # Leave CPU time for the game and OBS, including between messages.
            options = ort.SessionOptions()
            options.intra_op_num_threads = 2
            options.add_session_config_entry('session.intra_op.allow_spinning', '0')
            session = ort.InferenceSession(model, sess_options=options, providers=['CPUExecutionProvider'])
            self._models[model] = (stamp, PiperVoice(session=session, config=meta, use_tashkeel=False))
        return self._models[model][1]

    def retain(self, voices):
        self._models = {v.model: self._models[v.model] for v in voices if v.model in self._models}

extras = None
extra_speaker = InstalledPiper(cfg)

def present(v):
    if v.model.startswith("silero:"):
        return (cfg.models_dir / 'silero/v5_cis_base.pt').is_file()
    return all((cfg.models_dir / (v.model + ext)).is_file() for ext in ('.onnx', '.onnx.json'))

def wav_reply(rate, pcm):
    buf = io.BytesIO()
    with wave.open(buf, 'wb') as wav:
        wav.setparams((1, 2, rate, 0, 'NONE', ''))
        wav.writeframes(pcm)
    return {'wav': base64.b64encode(buf.getvalue()).decode()}

def send(record):
    print(json.dumps(record), file=pipe, flush=True)

class PocketWorker:
    """One local model process for all Pocket voices. The desktop serializes and times out requests."""
    process = None
    device = None

    def close(self):
        child, self.process = self.process, None
        if child is None:
            return
        try:
            child.stdin.close()
        except OSError:
            pass
        try:
            child.wait(timeout=1)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait()
        finally:
            child.stdout.close()

    def request(self, name, text, warm, stream, device):
        pack = pocket_pack()
        fast = device == 'cpu_fast'
        if fast:
            device = 'cpu'
        if pack is None or device not in ('cpu', 'cuda'):
            self.close()
            raise ValueError()
        if not pocket_voice_present(pack, name):
            raise ValueError()
        if self.process and (device != self.device or self.process.poll() is not None):
            self.close()
        if not self.process:
            flags = subprocess.CREATE_NO_WINDOW | subprocess.BELOW_NORMAL_PRIORITY_CLASS if os.name == 'nt' else 0
            self.process = subprocess.Popen(
                [str(pack / RUNTIME / 'python.exe'), '-I', '-B', '-u', '-X', 'utf8', 'worker.py', device],
                cwd=pack, creationflags=flags, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            )
            self.device = device
        try:
            packet = {'voice': POCKET_VOICES[name], 'text': text, 'warm': warm}
            if fast and not warm:
                packet['fast'] = True
            payload = json.dumps(packet, ensure_ascii=False)
            self.process.stdin.write((payload + '\n').encode('utf-8'))
            self.process.stdin.flush()
            return self.receive(warm, stream)
        except Exception:
            # Never let a partial reply become the next utterance.
            self.close()
            raise

    def receive(self, warm, stream):
        chunks = bytearray()
        total = 0
        while True:
            line = self.process.stdout.readline(65536)
            if not line.endswith(b'\n'):
                raise ValueError()
            data = json.loads(line.decode('utf-8'))
            if not isinstance(data, dict) or len(data) != 1:
                raise ValueError()
            if warm:
                if data.get('warmed') is not True:
                    raise ValueError()
                return {'warmed': True}
            if data.get('done') is True and total:
                return {'done': True} if stream else wav_reply(24000, chunks)
            if 'pcm' not in data:
                raise ValueError()
            raw = base64.b64decode(data['pcm'], validate=True)
            total += len(raw)
            if not raw or len(raw) % 2 or total > 24000 * 2 * 60:
                raise ValueError()
            samples = np.frombuffer(raw, dtype='<i2') * float(cfg.volume)
            pcm = np.clip(np.rint(samples), -32768, 32767).astype('<i2').tobytes()
            if stream:
                send({'pcm': base64.b64encode(pcm).decode()})
            else:
                chunks.extend(pcm)

pocket = PocketWorker()

def old_voices(refresh=False):
    global extras
    if extras is None or refresh:
        extras = extra_voices()
        extra_speaker.retain(extras.values())
    return {v.name: v for v in cfg.voices if v.name.casefold() not in RESERVED and present(v)} | extras

def new_voices():
    pack = pocket_pack()
    if not pack:
        pocket.close()
        return []
    return [name for name in POCKET_VOICES if pocket_voice_present(pack, name)]

def request_old(voice, text, warm):
    engine = extra_speaker if voice.name in extras else speaker
    if warm:
        engine.synthesize('Да.', voice)
        return {'warmed': True}
    audio = engine.synthesize(text, voice)
    return wav_reply(audio.sample_rate, (np.clip(audio.audio * cfg.volume, -1, 1) * 32767).astype('<i2').tobytes())

def handle(req):
    warm = bool(req.get('warm'))
    if not req.get('text') and not warm:
        return {'voices': [*old_voices(refresh=True), *new_voices()]}
    text = ''
    if not warm:
        text = clean(req['text'], cfg.max_chars)
        if not text or find_banned(req['text'], cfg.banned_words):
            return {'blocked': True}
        if cfg.read_username and req.get("name"):
            text = clean(req['name'], 40) + ' говорит: ' + text

    device, stream = req.get('device', 'cpu'), req.get('stream') is True
    name = req.get('voice')
    if name:
        # A fixed voice ignores the pool and only looks at its own engine.
        if name in POCKET_VOICES:
            return pocket.request(name, text, warm, stream, device)
        old = old_voices(req.get('refresh'))
        voice = old.get(name) or speaker.find_voice(name)
        if old.get(voice.name) != voice:
            raise ValueError()
        return request_old(voice, text, warm)

    pool = req.get('pool', 'old')
    if pool not in ('old', 'new', 'all'):
        raise ValueError()
    old = old_voices(req.get('refresh')) if pool != 'new' else {}
    new = new_voices() if pool != 'old' else []
    names = [*old, *new]
    if not names:
        raise ValueError()
    name = pending_random.pop(pool, None)
    if name not in names:
        name = random.choice(names)
    if warm:
        # In a mixed pool prime both engines, without loading every character.
        if old:
            request_old(old[name] if name in old else next(iter(old.values())), '', True)
        if new:
            pocket.request(name if name in new else new[0], '', True, False, device)
        pending_random[pool] = name
        return {'warmed': True}
    if name in old:
        return request_old(old[name], text, False)
    return pocket.request(name, text, False, stream, device)

try:
    for line in sys.stdin:
        try:
            result = handle(json.loads(line))
        except Exception:
            result = {'error': True}
        send(result)
finally:
    pocket.close()
