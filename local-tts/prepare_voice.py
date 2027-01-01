"""Rebuild a local Pocket voice from the selected 24 kHz mono reference clips."""
import argparse
import os
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import worker

LAB = Path(__file__).resolve().parents[1] / "artifacts" / "voice-lab"

# Paths relative to LAB, in playback order. The recordings stay on the local PC.
RECIPES = {
    "witch": (
        ("witch-flow/guide.wav", 8.88, 12.58),
        ("witch-talk/guide.wav", 7.88, 12.48),
        ("witch-talk/guide.wav", .015, 3.88),
        ("witch-talk/guide.wav", 4.00, 7.83),
    ),
    "li": (
        ("li/third.wav", 19.26, 21.7),
        ("li/third.wav", 14.64, 19.04),
        ("li/third.wav", 4.98, 9.24),
        ("li/third.wav", 9.36, 14.4),
    ),
    "valera": (
        ("crew/valera/guide.wav", 4.72, 10.05),
        ("crew/valera/guide.wav", 10.14, 15.48),
        ("crew/valera/guide.wav", 15.65, 21.04),
    ),
    "zina": (
        ("crew/zina/guide.wav", 19.85, 24.97),
        ("crew/zina/guide.wav", 4.86, 9.17),
        ("crew/zina/guide.wav", 9.27, 14.3),
    ),
    "nerd": (
        ("crew/nerd/guide.wav", 13.62, 18.05),
        ("crew/nerd/guide.wav", 0.02, 4.6),
        ("crew/nerd/guide.wav", 4.77, 9.05),
    ),
    "succubus": (
        ("crew/succubus/guide.wav", 14.2, 19.05),
        ("crew/succubus/guide.wav", 9.56, 13.85),
        ("crew/succubus/guide.wav", 4.5, 9.12),
        ("crew/succubus/guide.wav", 0.02, 4.35),
    ),
    "demon": (
        ("crew/demon/guide.wav", 0.04, 4.44),
        ("crew/demon/guide.wav", 15.67, 20.56),
        ("crew/demon/guide.wav", 10.23, 15.59),
    ),
    "commentator": (
        ("crew/commentator/guide.wav", 8.73, 13.43),
        ("crew/commentator/guide.wav", 17.55, 22.43),
        ("crew/commentator/guide.wav", 13.47, 17.42),
    ),
    "support": (
        ("crew/support/guide.wav", 19.01, 23.72),
        ("crew/support/guide.wav", 4.51, 9.21),
        ("crew/support/guide.wav", 9.29, 14.18),
    ),
}


def clip(path, start, end):
    import numpy as np
    import soundfile as sf
    samples, rate = sf.read(path, dtype="float32")
    left, right = round(start * rate), round(end * rate)
    if samples.ndim != 1 or rate != worker.RATE or not (0 <= left < right <= len(samples)):
        raise ValueError(f"Check mono 24 kHz audio and clip boundaries for {path.name}")
    x = samples[left:right].copy()
    if x.size < 288 or not np.isfinite(x).all():
        raise ValueError("Invalid reference clip")
    x[:144] *= np.linspace(0, 1, 144)
    x[-144:] *= np.linspace(1, 0, 144)
    peak = np.max(np.abs(x))
    if peak == 0:
        raise ValueError("Silent reference clip")
    return np.append(x * .77 / peak, np.zeros(2400, dtype=np.float32))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("voice", choices=RECIPES)
    args = parser.parse_args()
    worker.ROOT = Path(os.environ["LOCALAPPDATA"]) / "Amethyst" / "Voices" / "pocket-ru"
    sources = RECIPES[args.voice]
    for path, _, _ in sources:
        if not (LAB / path).is_file():
            parser.error(f"Missing local reference {path}")
    synth = worker.Synthesizer("cpu")
    import numpy as np
    import torch
    from pocket_tts import export_model_state
    audio = np.concatenate([clip(LAB / path, a, b) for path, a, b in sources])
    with torch.no_grad():
        state = synth.net.get_state_for_audio_prompt(torch.from_numpy(audio[None]))
    # Keep rebuilt voices separate from both the runtime and the reference takes.
    output = LAB / "rebuilt" / (args.voice + ".safetensors")
    output.parent.mkdir(exist_ok=True)
    export_model_state(state, output)
    print(output)


if __name__ == "__main__":
    main()
