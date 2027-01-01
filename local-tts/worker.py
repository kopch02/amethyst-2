"""One offline model process. PCM frames are returned immediately through standard output."""
import base64
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
import time

ROOT = Path(__file__).resolve().parent
# Sampling temperature, fixed output gain and seed. The model weights are shared.
VOICES = {
    "donkey": (.36, 2.4, 5727),
    "geralt": (.43, 3.3, 5727),
    "witch": (.58, 1.5, 321),
    "li": (.47, 2.25, 321),
    "valera": (0.65, 1.51, 43),
    "zina": (0.58, 2.35, 412),
    "nerd": (0.59, 2.42, 43),
    "succubus": (0.53, 1.71, 271),
    "demon": (0.44, 1.38, 13),
    "commentator": (0.57, 1.90, 764),
    "support": (0.51, 1.8, 412),
}
RATE = 24000
MAX_SECONDS = 60


def stress(text, lookup):
    accent = "\N{COMBINING ACUTE ACCENT}"
    text = re.sub(r"\+([аеёиоуыэюя])", r"\1" + accent, text, flags=re.I)

    def mark(match):
        word = match[0]
        if accent in word or "ё" in word.lower():
            return word
        idx = lookup(word.lower())
        if idx is None:
            return word
        if idx < 0:  # Negative positions encode an unambiguous ё.
            i = -idx - 1
            return word[:i] + ("Ё" if word[i].isupper() else "ё") + word[i+1:]
        return word[:idx+1] + accent + word[idx+1:]

    return re.sub("[а-яА-ЯёЁ" + accent + "]+", mark, text)


def prepare(text, number, lookup=lambda _: None):
    text = re.sub(r"[0-9]+", lambda m: number(int(m[0])) if len(m[0]) <= 6 else
                  " ".join(number(int(c)) for c in m[0]), text)
    return stress(" ".join(text.split()), lookup)


def li_pronunciation(text):
    """Character-specific spelling for the model, after moderation and stress lookup."""
    def pronounce(match):
        source = match[0]
        word = re.sub(r"([вдлмнпткг])е", r"\1э", source.lower())
        word = re.sub(r"([дтмлн])я", r"\1а", word)
        word = word.replace("ы", "и").replace("щ", "ш").replace("ь", "").replace("р", "л")
        word = re.sub(r"([нмл])ю", r"\1у", word)
        word = word.replace("чт", "шт").replace("ж", "з").replace("ч", "ц")
        word = re.sub(r"([птк])$", r"\1ы", word)
        return word.capitalize() if source[0].isupper() else word

    return re.sub(r"[а-яА-ЯёЁ\u0301]+", pronounce, text)


def valera_pronunciation(text):
    """Draw out one stressed vowel and soften common endings for the character."""
    text = re.sub(r"([аеёиоуыэюя]\u0301)(?=[а-яё])", lambda m: m[1]+m[1][0], text, count=1, flags=re.I)
    text = re.sub(r"(?<=\w)ть?ся\b", "ца", text)
    return re.sub(r"\bсейча́?с\b", "щас", text, flags=re.I)


def delivery(voice, frames):
    """Resample only the characters with a stylized speaking rate, without lookahead."""
    if voice not in ("valera", "demon", "nerd"):
        yield from frames
        return

    import numpy as np
    # Position is measured against the original audio, so the contour is independent
    # of frame sizes. Keep one previous sample to interpolate across a frame boundary.
    step = {"valera": .90, "demon": .865, "nerd": 1.075}[voice]
    total, produced, last = 0, 0, None
    for frame in frames:
        end = total + len(frame) - 1
        limit = int((end + (75 if voice == "valera" else 0)) / step) + 2
        t = np.arange(produced, limit, dtype=np.float64)
        positions = t * step
        if voice == "valera":
            seconds = t / RATE
            positions += 310 * (1 - np.cos(7.7 * seconds)) + 75 * np.sin(15.7 * seconds)
        positions = positions[:np.searchsorted(positions, end, side="right")]
        if positions.size:
            y = frame if last is None else np.concatenate(([last], frame))
            start = end + 1 - len(y)
            yield np.interp(positions - start, np.arange(y.size), y).astype(np.float32)
        last = frame[-1]
        total += len(frame)
        produced += positions.size


def split_text(text, *, prefer_commas=False):
    chunks = []
    while len(text) > 120:
        ends = [m.end() for m in re.finditer(r"[.?!:;]\s+", text[:121])]
        cut = ends[-1] if ends else 0
        if cut < 40 and prefer_commas:
            cut = text.rfind(", ", 0, 121) + 1
        if cut < 40:
            cut = text.rfind(" ", 0, 121)
        if cut < 1:
            cut = 120
        chunks.append(text[:cut].strip())
        text = text[cut:].lstrip()
    if text:
        chunks.append(text)
    return chunks


def cpu_masks(allowed):
    """Keep the original logical processor. Prefer a nonadjacent second one for SMT."""
    if allowed <= 0:
        raise ValueError()
    single = 1 << (allowed.bit_length() - 1)
    remaining = allowed ^ single
    if not remaining:
        return single, single
    other = (remaining & ~(single >> 1)) or remaining
    return single, single | (1 << (other.bit_length() - 1))


def cpu_control():
    # Capture the inherited mask before narrowing it. Subsequent requests may
    # run Pocket's generator and decoder in parallel without reloading weights.
    if sys.platform != "win32":
        return None
    import ctypes as ct
    kernel = ct.WinDLL("kernel32", use_last_error=True)
    process = ct.c_void_p(-1)
    allowed, system = ct.c_size_t(), ct.c_size_t()
    if not kernel.GetProcessAffinityMask(process, ct.byref(allowed), ct.byref(system)) or not allowed.value:
        raise ct.WinError(ct.get_last_error())
    masks = cpu_masks(allowed.value)
    current = None

    def select(fast):
        nonlocal current
        target = masks[int(fast)]
        if target != current:
            if not kernel.SetProcessAffinityMask(process, ct.c_size_t(target)):
                raise ct.WinError(ct.get_last_error())
            current = target

    select(False)
    return select


class Synthesizer:
    def __init__(self, device):
        if device not in ("cpu", "cuda"):
            raise ValueError()
        sys.path.insert(0, str(ROOT / "packages"))
        self.select_cpu = None
        # Keep CPU mode entirely independent of the CUDA build and graphics driver.
        if device == "cuda":
            sys.path.insert(0, str(ROOT / "cuda"))
        else:
            os.environ["CUDA_VISIBLE_DEVICES"] = "-1"
            self.select_cpu = cpu_control()
        os.environ.update(HF_HUB_OFFLINE="1", POCKET_TTS_NO_BEARTYPE="1",
                          OMP_WAIT_POLICY="PASSIVE", KMP_BLOCKTIME="0",
                          OMP_NUM_THREADS="1", MKL_NUM_THREADS="1", OPENBLAS_NUM_THREADS="1")
        import torch
        if torch.backends.cuda.is_built() != (device == "cuda"):
            raise RuntimeError("Unexpected torch package")
        torch.set_num_threads(1)
        torch.set_num_interop_threads(1)
        if device == "cuda":
            if not torch.cuda.is_available():
                raise RuntimeError("CUDA unavailable")
            torch.backends.cudnn.allow_tf32 = True
            torch.set_float32_matmul_precision("high")
        from pocket_tts import TTSModel
        self.dict = sqlite3.connect((ROOT / "ru-dict.sqlite").as_uri() + "?mode=ro&immutable=1", uri=True)
        self.net = TTSModel.load_model(config=str(ROOT / "config.yaml"), temp=.43, eos_threshold=-1.).to(device)
        if self.net.device.type != device or self.net.sample_rate != RATE:
            raise RuntimeError("Unexpected speech engine")
        self.states = {}
        self.ready = False

    def voice_state(self, voice):
        if voice not in VOICES:
            raise ValueError()
        if voice not in self.states:
            self.states[voice] = self.net.get_state_for_audio_prompt(ROOT / (voice + ".safetensors"))
        return self.states[voice]

    def lookup(self, word):
        row = self.dict.execute("SELECT position FROM stresses WHERE word=?", (word,)).fetchone()
        return row[0] if row else None

    def warm(self, voice):
        self.voice_state(voice)
        if not self.ready:
            for _ in self(voice, "Да."):
                pass

    def __call__(self, voice, text, fast=False):
        if self.select_cpu is not None:
            self.select_cpu(fast)
        elif fast:
            raise ValueError()
        import numpy as np
        import torch
        from num2words import num2words
        text = prepare(text, lambda n: num2words(n, lang="ru"), self.lookup)
        if voice == "li":
            text = li_pronunciation(text)
        elif voice == "valera":
            text = valera_pronunciation(text)
        if not text or len(text) > 600:
            raise ValueError()
        state = self.voice_state(voice)
        self.net.temp, gain, seed = VOICES[voice]
        start = time.monotonic()
        connected = voice not in ("donkey", "geralt")
        chunks = split_text(text, prefer_commas=connected)
        for i, chunk in enumerate(chunks):
            # The model already pauses at a comma. Keep the extra gap for sentence breaks.
            if i and not (connected and chunks[i-1].endswith(",")):
                yield bytes(RATE * 2 // 8)
            torch.manual_seed(seed)
            # Fixed gain prevents pumping and keeps the first frames independent of future peaks.
            with torch.no_grad():
                frames = self.net.generate_audio_stream(state, chunk)
                for audio in delivery(voice, (f.cpu().numpy().reshape(-1) for f in frames)):
                    if not np.all(np.isfinite(audio)) or time.monotonic() - start > 75:
                        raise ValueError()
                    scaled = audio * gain
                    peak = np.abs(scaled)
                    over = peak > .82
                    scaled[over] = np.sign(scaled[over]) * (.82 + .16 * np.tanh((peak[over] - .82) / .16))
                    yield np.rint(scaled * 32767).astype("<i2").tobytes()
        self.ready = True


def replies(packet, render):
    if not isinstance(packet, dict) or set(packet) - {"fast"} != {"voice", "text", "warm"}:
        raise ValueError()
    fast = packet.get("fast", False)
    voice, text, warm = packet["voice"], packet["text"], packet["warm"]
    if (voice not in VOICES or type(warm) is not bool or type(fast) is not bool or not isinstance(text, str)
            or len(text) > 500 or not text.isprintable()):
        raise ValueError()
    if warm and not text:
        render.warm(voice)
        yield {"warmed": True}
        return
    if warm or not text.strip():
        raise ValueError()
    total = 0
    frames = render(voice, text, fast=True) if fast else render(voice, text)
    for pcm in frames:
        total += len(pcm)
        if not pcm or len(pcm) % 2 or total > MAX_SECONDS * RATE * 2:
            raise ValueError()
        yield {"pcm": base64.b64encode(pcm).decode("ascii")}
    if not total:
        raise ValueError()
    yield {"done": True}


def serve(source, output, render):
    for line in source:
        try:
            if len(line) > 8192 or not line.endswith(b"\n"):
                raise ValueError()
            for item in replies(json.loads(line.decode("utf-8")), render):
                print(json.dumps(item, separators=(",", ":")), file=output, flush=True)
        except Exception:
            # Never include message content in diagnostics.
            print('{"error":true}', file=output, flush=True)


if __name__ == "__main__":
    output, sys.stdout = sys.stdout, sys.stderr
    serve(sys.stdin.buffer, output, Synthesizer(sys.argv[1]))
