"""Exercise the local worker's input and output pipes in memory, without models."""
import base64
import io
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "local-tts"))
import worker


class Renderer:
    def __init__(self):
        self.calls = []
        self.warms = []
        self.frames = (b"\x00\x80\xff\x7f", b"\x01\x00")

    def warm(self, voice):
        self.warms.append(voice)

    def __call__(self, voice, text):
        self.calls.append((voice, text))
        return iter(self.frames)


def line(packet):
    return json.dumps(packet, ensure_ascii=False).encode("utf-8") + b"\n"


def frame(data):
    return {"pcm": base64.b64encode(data).decode("ascii")}


class Service(unittest.TestCase):
    def test_cpu_masks_respect_available_processors(self):
        self.assertEqual(worker.cpu_masks(0xffff), (0x8000, 0xa000))
        self.assertEqual(worker.cpu_masks(0b110), (0b100, 0b110))
        self.assertEqual(worker.cpu_masks(0b100010), (0b100000, 0b100010))
        self.assertEqual(worker.cpu_masks(0b10), (0b10, 0b10))
        with self.assertRaises(ValueError):
            worker.cpu_masks(0)

    def test_fast_is_per_request_and_boolean_only(self):
        calls = []
        def fake(voice, text, fast=False):
            calls.append(fast)
            yield bytes(4)
        self.render = fake
        out = self.query(dict(self.request, fast=True), dict(self.request, fast=1), self.request)
        self.assertEqual(calls, [True, False])
        self.assertEqual(out[2], {"error": True})

    def setUp(self):
        self.render = Renderer()
        self.request = dict(voice="donkey", text="Погоди, чат!", warm=False)

    def query(self, *packets):
        source = io.BytesIO(b"".join(p if isinstance(p, bytes) else line(p) for p in packets))
        output = io.StringIO()
        worker.serve(source, output, self.render)
        return [json.loads(row) for row in output.getvalue().splitlines()]

    def test_warm_and_voices(self):
        voices = ("geralt", "donkey", "witch", "li", "valera", "zina", "nerd",
                  "succubus", "demon", "commentator", "support")
        for voice in voices:
            warm = dict(voice=voice, text="", warm=True)
            spoken = dict(self.request, voice=voice)
            self.assertEqual(self.query(warm, spoken, warm),
                             [{"warmed": True}, *map(frame, self.render.frames),
                              {"done": True}, {"warmed": True}])
            self.assertEqual(self.render.calls[-1], (voice, "Погоди, чат!"))
        self.assertEqual(self.render.warms, [v for v in voices for _ in range(2)])
        self.assertEqual(len(self.render.calls), len(voices))

    def test_li_has_own_prompt_and_reuses_it_independently_of_witch(self):
        model = worker.Synthesizer.__new__(worker.Synthesizer)
        model.net = Mock()
        model.net.get_state_for_audio_prompt.side_effect = [OSError(), 4]
        model.states = {"witch": 3}
        model.ready = True
        self.render = model
        warm = dict(voice="li", text="", warm=True)
        self.assertEqual(self.query(warm, dict(warm, voice="witch"), warm, warm),
                         [{"error": True}, {"warmed": True}, {"warmed": True}, {"warmed": True}])
        self.assertEqual(model.states, {"witch": 3, "li": 4})
        self.assertEqual(model.net.get_state_for_audio_prompt.call_count, 2)
        self.assertEqual(model.net.get_state_for_audio_prompt.call_args.args[0].name, "li.safetensors")

    def test_expanded_catalog_keeps_only_the_selected_prompts_loaded(self):
        model = worker.Synthesizer.__new__(worker.Synthesizer)
        model.net = Mock()
        model.net.get_state_for_audio_prompt.side_effect = lambda path: path.name
        model.states = {}
        self.assertEqual(model.voice_state("support"), "support.safetensors")
        self.assertEqual(model.voice_state("valera"), "valera.safetensors")
        self.assertEqual(model.voice_state("support"), "support.safetensors")
        self.assertEqual(set(model.states), {"valera", "support"})
        self.assertEqual(model.net.get_state_for_audio_prompt.call_count, 2)

    def test_optional_voice_is_loaded_on_demand_and_isolated_from_existing_voices(self):
        model = worker.Synthesizer.__new__(worker.Synthesizer)
        model.net = Mock()
        model.states = {"donkey": 1, "geralt": 2}
        model.ready = True
        model.net.get_state_for_audio_prompt.side_effect = [OSError(), 3]
        self.render = model
        warm = dict(voice="witch", text="", warm=True)
        self.assertEqual(self.query(warm, dict(warm, voice="donkey"), warm, warm),
                         [{"error": True}, {"warmed": True}, {"warmed": True}, {"warmed": True}])
        self.assertEqual(model.states, {"donkey": 1, "geralt": 2, "witch": 3})
        self.assertEqual(model.net.get_state_for_audio_prompt.call_count, 2)
        self.assertEqual(model.net.get_state_for_audio_prompt.call_args.args[0].name, "witch.safetensors")

    def test_warm_consumes_a_short_utterance_once_without_emitting_audio(self):
        class FakeSynthesizer(worker.Synthesizer):
            def __init__(self):
                self.ready = False
                self.calls = []
                self.states = {"donkey": 1, "geralt": 2}

            def __call__(self, voice, text):
                self.calls.append((voice, text))
                yield bytes(4)
                self.ready = True

        self.render = FakeSynthesizer()
        warm = dict(voice="donkey", text="", warm=True)
        self.assertEqual(self.query(warm, dict(warm, voice="geralt")), [{"warmed": True}] * 2)
        self.assertTrue(self.render.ready)
        self.assertEqual(self.render.calls, [("donkey", "Да.")])

    def test_each_frame_is_flushed_before_rendering_the_next(self):
        class Pipe(io.StringIO):
            def flush(self):
                flushed.append(json.loads(self.getvalue().splitlines()[-1]))

        flushed, observed = [], []
        def render(voice, text):
            for pcm in self.render.frames:
                yield pcm
                observed.append(list(flushed))

        worker.serve(io.BytesIO(line(self.request)), Pipe(), render)
        first, second = map(frame, self.render.frames)
        self.assertEqual(observed, [[first], [first, second]])
        self.assertEqual(flushed, [first, second, {"done": True}])

    def test_bad_requests_and_recovery(self):
        default = self.request
        bad = (b'{\n', b'\xff\n', b' ' * 8192 + line(default), [0], {}, dict(default, voice="../model"),
               dict(default, warm=1), dict(default, warm=True), dict(default, text=None),
               dict(default, text=" "), dict(default, text="Я" * 501), dict(default, path="user.wav"),
               dict(default, text="a\x00b"), dict(default, device="cuda"))
        self.assertEqual(self.query(*bad, default, line(default).rstrip(b"\n")),
                         [{"error": True}] * len(bad) + [*map(frame, self.render.frames),
                                                         {"done": True}, {"error": True}])
        self.assertEqual(self.render.calls, [("donkey", default["text"])])
        self.assertFalse(self.render.warms)

    def test_worker_failure_is_private(self):
        class Failing(Renderer):
            def warm(self, voice):
                raise RuntimeError("private model path")

            def __call__(self, voice, text):
                yield b"\x01\x00"
                if voice == "geralt":
                    raise RuntimeError("private text: " + text)

        self.render = Failing()
        pcm = frame(b"\x01\x00")
        self.assertEqual(self.query(dict(voice="geralt", text="", warm=True),
                                    dict(self.request, voice="geralt"), self.request),
                         [{"error": True}, pcm, {"error": True}, pcm, {"done": True}])

    def test_empty_or_misaligned_pcm_is_not_sent(self):
        for frames in ((), (b"",), (b"\x01",), (None,)):
            with self.subTest(frames=frames):
                self.render.frames = frames
                self.assertEqual(self.query(self.request), [{"error": True}])

    def test_duration_limit(self):
        second = bytes(24000 * 2)
        self.render.frames = [second] * 60
        replies = self.query(self.request)
        self.assertEqual(len(replies), 61)
        self.assertTrue(all(item == frame(second) for item in replies[:-1]))
        self.assertEqual(replies[-1], {"done": True})
        self.render.frames.append(bytes(2))
        overflow = self.query(self.request)
        self.assertEqual(overflow[:-1], replies[:-1])
        self.assertEqual(overflow[-1], {"error": True})

    def test_text_prep_and_chunks(self):
        self.assertEqual(worker.prepare("Шрек,  2 раза!  ", lambda n: {2: "два"}[n]), "Шрек, два раза!")
        self.assertEqual(worker.prepare("за+мок и з+амок", str), "за+мок и за́мок")
        text = "Сейчас увидим, кто здесь главный! " * 9
        parts = worker.split_text(text.strip())
        self.assertTrue(all(0 < len(s) <= 120 for s in parts))
        self.assertEqual(" ".join(parts), text.strip())

    def test_connected_speech_keeps_the_next_clause_together(self):
        first = ("Сколько раз я тебе говорила, что если на двери нарисован череп, "
                 "то сначала надо проверить ловушки,")
        tail = "а уж потом бежать туда за сокровищами?"
        phrase = first + " " + tail
        self.assertFalse(worker.split_text(phrase)[0].endswith(","))
        self.assertEqual(worker.split_text(phrase, prefer_commas=True), [first, tail])
        sentence = "А я ведь тебе сразу говорила, что это не просто так!"
        text = sentence + " " + phrase
        self.assertEqual(worker.split_text(text, prefer_commas=True), [sentence, first, tail])
        for plain in ("Слушай, " + "привет " * 34, "слово " * 35, "а" * 250):
            self.assertEqual(worker.split_text(plain, prefer_commas=True), worker.split_text(plain))

    def test_dictionary_preserves_case_yo_and_manual_stress(self):
        lookup = {"видели": 1, "ведьмак": 5, "актер": -4, "замок": 1}.get
        self.assertEqual(worker.stress("ВЕДЬМАК, вы видели? Актёр! Актер? Зам+ок, стрим!", lookup),
                         "ВЕДЬМА́К, вы ви́дели? Актёр! Актёр? Замо́к, стрим!")
        self.assertEqual(worker.stress("Замок, замо́к.", lookup), "За́мок, замо́к.")

    def test_li_pronunciation_is_limited_to_the_synthesized_russian_text(self):
        original = "Игла? Игр+а!  Аметист, Hello 5!"
        lookup = {"аметист": 4}.get
        prepared = worker.prepare(original, lambda _: "пять", lookup)
        self.assertEqual(prepared, "Игла? Игра́! Амети́ст, Hello пять!")
        spoken = worker.li_pronunciation(prepared)
        self.assertTrue(spoken.startswith("Игла? Игла́!"))
        self.assertIn("Hello ", spoken)
        self.assertEqual(spoken.count("́"), 2)
        self.assertEqual(worker.li_pronunciation("Всё. 2026! 🔊"), "Всё. 2026! 🔊")
        self.assertEqual(worker.li_pronunciation("!  ?"), "!  ?")

    def test_valera_drawls_one_vowel_and_honors_stress(self):
        self.assertEqual(worker.valera_pronunciation("Я тре́звый, слы́шишь?"), "Я тре́езвый, слы́шишь?")
        self.assertEqual(worker.valera_pronunciation("Сейчас он вернётся!"), "щас он вернёца!")

    def test_character_delivery_is_independent_of_pcm_frame_size(self):
        import numpy as np
        x = np.sin(np.arange(24711) * .047).astype("float32")
        for voice in ("valera", "demon", "nerd", "witch", "li", "support"):
            whole = np.concatenate(list(worker.delivery(voice, [x])))
            streamed = np.concatenate(list(worker.delivery(voice, np.array_split(x, 29))))
            self.assertTrue(np.array_equal(whole, streamed), voice)
            self.assertTrue(np.all(np.isfinite(whole)))
            if voice in ("valera", "demon"):
                self.assertGreater(len(whole), len(x))
            elif voice == "nerd":
                self.assertLess(len(whole), len(x))
            else:
                self.assertTrue(np.array_equal(whole, x))


if __name__ == "__main__":
    unittest.main()
