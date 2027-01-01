"""Run with ../tts-twitch/.venv/Scripts/python.exe -I -B tests/test_speech_voices.py."""
import base64
import io
import json
import os
from pathlib import Path
import runpy
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch
import wave


ROOT = Path(__file__).resolve().parents[1]
LIBRARY = ROOT.parent / "tts-twitch"
DENIS = LIBRARY / "models" / "ru_RU-denis-medium.onnx"
DONKEY = "Осёл (локально)"
GERALT = "Геральт (локально)"
WITCH = "Ведьма (локально)"
LI = "Ли (локально)"
ADDONS = {
    WITCH: "witch",
    LI: "li",
    "Дядя Валера (локально)": "valera",
    "Баба Зина (локально)": "zina",
    "Задрот (локально)": "nerd",
    "Суккуб (локально)": "succubus",
    "Демон (локально)": "demon",
    "Футбольный комментатор (локально)": "commentator",
    "Оператор техподдержки (локально)": "support",
}
RUNTIME = "cpython-3.11.18-windows-x86_64-none"


def pcm(*samples):
    data = struct.pack(f"<{len(samples)}h", *samples)
    return {"pcm": base64.b64encode(data).decode()}


def worker(*responses):
    child = Mock()
    child.poll.return_value = None
    child.stdout = io.BytesIO(b"".join(json.dumps(item).encode() + b"\n" for item in responses))
    return child


class ExtraVoices(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.local = Path(temp.name) / "Проверка голосов"
        self.catalog = self.local / "Amethyst" / "Voices"
        self.models = self.local / "models"
        self.models.mkdir(parents=True)
        (self.local / "config.toml").write_text(
            'banned_words = ["запрет"]\n[[voices]]\nname = "Основной"\nmodel = "base"\n',
            encoding="utf-8",
        )
        for ext in (".onnx", ".onnx.json"):
            (self.models / ("base" + ext)).touch()
        self.enterContext(patch.dict(os.environ, LOCALAPPDATA=str(self.local)))
        self.launch = self.enterContext(patch("subprocess.Popen", side_effect=AssertionError("Unexpected process")))

    def start(self, requests=()):
        # Use the real code and packages with fixture paths, no OAuth or output device.
        messages = "".join(json.dumps(message) + "\n" for message in requests)
        with patch.object(sys, "path", [str(LIBRARY), *sys.path]), \
                patch.object(sys, "argv", ["speech.py", str(self.local)]), \
                patch.object(sys, "stdin", io.StringIO(messages)), patch.object(sys, "stdout", io.StringIO()) as pipe:
            self.handle = runpy.run_path(str(ROOT / "app" / "speech.py"))["handle"]
        return [json.loads(line) for line in pipe.getvalue().splitlines()]

    def install(self, folder="осёл", name="Осёл (тест)", speed=1.0):
        path = self.catalog / folder
        path.mkdir(parents=True)
        (path / "voice.json").write_text(
            json.dumps(dict(name=name, speed=speed), ensure_ascii=False), encoding="utf-8-sig",
        )
        (path / "model.onnx").write_bytes(b"fixture")
        (path / "model.onnx.json").write_text(json.dumps({
            "audio": {"sample_rate": 22050}, "phoneme_type": "espeak", "espeak": {"voice": "ru"},
            "num_symbols": 1, "num_speakers": 1, "phoneme_id_map": {"_": [0]},
        }))
        return path

    def test_refresh_and_filter(self):
        self.start()
        self.assertEqual(self.handle({})["voices"], ["Основной"])
        added = self.install()
        self.assertEqual(self.handle({"refresh": True})["voices"], ["Основной", "Осёл (тест)"])
        self.assertEqual(self.handle({"voice": "Осёл (тест)", "text": "запрет"}), {"blocked": True})
        (added / "model.onnx").unlink()
        self.assertEqual(self.handle({})["voices"], ["Основной"])
        from tts_twitch.config import ConfigError
        with self.assertRaises(ConfigError):
            self.handle({"voice": "Осёл (тест)", "warm": True})

    def test_pipe_survives_invalid_onnx(self):
        self.install()
        answers = self.start([{"voice": "Осёл (тест)", "warm": True}, {"refresh": True}])
        self.assertEqual(answers, [{"error": True}, {"voices": ["Основной", "Осёл (тест)"]}])

    def test_ignores_invalid_and_duplicate_packs(self):
        self.install()
        self.install("same", "ОСНОВНОЙ")
        self.install("also", "Осёл (тест)")
        self.install("newline", "bad\nname")
        self.install("bad-speed", "bad", False)
        self.install("too-fast", "bad", 200)
        self.install("incomplete", "bad").joinpath("model.onnx.json").unlink()
        self.install("broken", "bad").joinpath("voice.json").write_bytes(b"!")
        self.install("bad-config", "bad").joinpath("model.onnx.json").write_bytes(b"{}")
        self.start()
        self.assertEqual(self.handle({})["voices"], ["Основной", "Осёл (тест)"])

    def test_default_and_old_pool_include_installed_piper_but_not_pocket(self):
        self.install()
        self.install_pocket()
        self.start()
        with patch("tts_twitch.voice.Speaker.synthesize") as synth, \
                patch("random.choice", side_effect=lambda voices: voices[0]) as choose:
            self.handle({"warm": True})
            choose.assert_called_once_with(["Основной", "Осёл (тест)"])
            self.assertEqual(synth.call_args.args[1].name, "Основной")
            (self.models / "base.onnx").unlink()
            self.handle({"warm": True, "pool": "old"})
            self.assertEqual(synth.call_args.args[1].name, "Осёл (тест)")
        self.launch.assert_not_called()

    def install_pocket(self):
        pack = self.catalog / "pocket-ru"
        (pack / "packages").mkdir(parents=True)
        (pack / RUNTIME).mkdir()
        for filename in ["worker.py", f"{RUNTIME}/python.exe", "config.yaml", "model.safetensors",
                         "tokenizer.model", "ru-dict.sqlite", "donkey.safetensors", "geralt.safetensors"]:
            (pack / filename).write_bytes(b"fixture")
        return pack

    def test_pocket_requires_whole_local_pack_and_refreshes(self):
        self.install(name=DONKEY)
        self.start()
        self.assertEqual(self.handle({})["voices"], ["Основной"])
        pack = self.install_pocket()
        self.assertEqual(self.handle({"refresh": True})["voices"], ["Основной", DONKEY, GERALT])
        (pack / "geralt.safetensors").unlink()
        with self.assertRaises(ValueError):
            self.handle({"voice": DONKEY, "text": "Привет"})
        self.assertEqual(self.handle({})["voices"], ["Основной"])
        self.launch.assert_not_called()

    def test_default_random_excludes_pocket_and_blocked_text_does_not_start_worker(self):
        self.install_pocket()
        (self.models / "base.onnx").unlink()
        answers = self.start([{}, {"warm": True}, {"text": "Привет"}, {"voice": GERALT, "text": "запрет"}])
        self.assertEqual(answers, [{"voices": [DONKEY, GERALT]}, {"error": True},
                                   {"error": True}, {"blocked": True}])
        self.launch.assert_not_called()

    def test_witch_requires_an_optional_regular_file_and_is_excluded_from_old(self):
        self.install(name=WITCH.upper())
        state = self.install_pocket() / "witch.safetensors"
        (self.models / "base.onnx").unlink()
        self.start()
        self.assertEqual(self.handle({})["voices"], [DONKEY, GERALT])
        state.touch()
        self.assertEqual(self.handle({})["voices"], [DONKEY, GERALT])
        state.write_bytes(b"fixture")
        self.assertEqual(self.handle({"refresh": True})["voices"], [DONKEY, GERALT, WITCH])
        self.assertEqual(self.handle({"voice": WITCH, "text": "запрет"}), {"blocked": True})
        with self.assertRaises(ValueError):
            self.handle({"text": "Случайный"})
        state.unlink()
        state.mkdir()
        self.assertEqual(self.handle({})["voices"], [DONKEY, GERALT])
        with self.assertRaises(ValueError):
            self.handle({"voice": WITCH, "warm": True})
        self.launch.assert_not_called()

    def test_li_and_witch_can_be_installed_independently_and_are_excluded_from_old(self):
        self.install(name=LI.upper())
        pack = self.install_pocket()
        li, witch = pack / "li.safetensors", pack / "witch.safetensors"
        (self.models / "base.onnx").unlink()
        self.start()
        li.touch()
        self.assertEqual(self.handle({})["voices"], [DONKEY, GERALT])
        li.write_bytes(b"fixture")
        self.assertEqual(self.handle({"refresh": True})["voices"], [DONKEY, GERALT, LI])
        witch.write_bytes(b"fixture")
        self.assertEqual(self.handle({})["voices"], [DONKEY, GERALT, WITCH, LI])
        self.assertEqual(self.handle({"voice": LI, "text": "запрет"}), {"blocked": True})
        with self.assertRaises(ValueError):
            self.handle({"text": "Случайный"})
        li.unlink()
        li.mkdir()
        self.assertEqual(self.handle({})["voices"], [DONKEY, GERALT, WITCH])
        with self.assertRaises(ValueError):
            self.handle({"voice": LI, "warm": True})
        self.launch.assert_not_called()

    def test_addons_keep_catalog_order_and_do_not_depend_on_each_other(self):
        pack = self.install_pocket()
        (self.models / "base.onnx").unlink()
        for name, key in reversed(ADDONS.items()):
            self.install(folder=key, name=name.upper())
            (pack / f"{key}.safetensors").write_bytes(b"fixture")
        self.start()
        expected = [DONKEY, GERALT, *ADDONS]
        self.assertEqual(self.handle({})["voices"], expected)
        with self.assertRaises(ValueError):
            self.handle({"text": "Случайный"})
        for name, key in ADDONS.items():
            with self.subTest(voice=name):
                state = pack / f"{key}.safetensors"
                state.write_bytes(b"")
                self.assertEqual(self.handle({"refresh": True})["voices"], [v for v in expected if v != name])
                with self.assertRaises(ValueError):
                    self.handle({"voice": name, "warm": True})
                state.write_bytes(b"fixture")
        self.launch.assert_not_called()

    def test_new_draws_once_from_all_pocket_names_and_retains_first_voice_through_filter(self):
        pack = self.install_pocket()
        for key in ADDONS.values():
            (pack / f"{key}.safetensors").write_bytes(b"fixture")
        self.install()
        config = self.local / "config.toml"
        config.write_text("read_username = true\n" + config.read_text(encoding="utf-8"), encoding="utf-8")
        child = worker({"warmed": True}, pcm(100), {"done": True}, pcm(200), {"done": True})
        self.launch.side_effect = [child]
        with patch("random.choice", side_effect=[LI, GERALT]) as choose:
            replies = self.start([
                {"pool": "new", "warm": True, "text": "Этого нет в прогреве"},
                {"pool": "new", "text": "запрет"},
                {"pool": "new", "stream": True, "text": "Чат!", "name": "Кот", "device": "cpu_fast"},
                {"pool": "new", "text": "Два"},
            ])
        self.assertEqual([c.args[0] for c in choose.call_args_list], [[DONKEY, GERALT, *ADDONS]] * 2)
        self.assertEqual([list(reply) for reply in replies], [["warmed"], ["blocked"], ["pcm"], ["done"], ["wav"]])
        self.assertEqual([json.loads(call.args[0]) for call in child.stdin.write.call_args_list], [
            {"voice": "li", "text": "", "warm": True},
            {"voice": "li", "text": "Кот говорит: Чат!", "warm": False, "fast": True},
            {"voice": "geralt", "text": "Два", "warm": False},
        ])
        self.launch.assert_called_once()

    def test_all_is_one_draw_per_name_and_warms_both_models_in_either_order(self):
        self.install()
        self.install_pocket()
        choices = ["Основной", "Осёл (тест)", DONKEY, GERALT]
        for first, second in [("Основной", GERALT), (GERALT, "Осёл (тест)")]:
            with self.subTest(first=first):
                child = worker({"warmed": True}, pcm(100), {"done": True})
                self.launch.side_effect = [child]
                with patch("random.choice", side_effect=[first, second]) as choose, \
                        patch("tts_twitch.voice.Speaker.synthesize") as synth:
                    import numpy as np
                    synth.return_value = Mock(sample_rate=22050, audio=np.zeros(16))
                    request = {"pool": "all", "device": "cuda", "stream": True}
                    responses = self.start([
                        {**request, "warm": True}, {**request, "text": "Раз"}, {**request, "text": "Два"},
                    ])
                self.assertEqual([c.args[0] for c in choose.call_args_list], [choices, choices])
                expected = [["pcm"], ["done"], ["wav"]] if first == GERALT else [["wav"], ["pcm"], ["done"]]
                self.assertEqual([list(r) for r in responses], [["warmed"], *expected])
                self.assertEqual(synth.call_args_list[0].args[0], "Да.")
                self.assertEqual(synth.call_args_list[1].args[1].name, second if first == GERALT else first)
                self.assertEqual(self.launch.call_args.args[0][-1], "cuda")
                warm, speech = [json.loads(c.args[0]) for c in child.stdin.write.call_args_list]
                self.assertTrue(warm["warm"])
                self.assertEqual(speech["voice"], "geralt")
                if first == GERALT:
                    self.assertEqual(warm["voice"], speech["voice"])

    def test_pool_switch_keeps_separate_pending_choices_and_manual_voice_wins(self):
        self.install_pocket()
        child = worker({"warmed": True}, {"warmed": True}, *([pcm(20), {"done": True}] * 3))
        self.launch.side_effect = [child]
        with patch("random.choice", side_effect=[GERALT, DONKEY]) as choose, \
                patch("tts_twitch.voice.Speaker.synthesize") as synth:
            replies = self.start([
                {"pool": "new", "warm": True}, {"pool": "all", "warm": True},
                {"pool": "new", "voice": "Основной", "warm": True},
                {"pool": "old", "voice": DONKEY, "text": "Раз"},
                {"pool": "new", "text": "Два"}, {"pool": "all", "text": "Три"},
            ])
        self.assertEqual([list(r) for r in replies], [["warmed"]] * 3 + [["wav"]] * 3)
        self.assertEqual(choose.call_count, 2)
        self.assertEqual(synth.call_args.args[1].name, "Основной")
        self.assertEqual([json.loads(c.args[0])["voice"] for c in child.stdin.write.call_args_list],
                         ["geralt", "donkey", "donkey", "geralt", "donkey"])

    def test_new_rechecks_pending_voice_and_skips_removed_state(self):
        state = self.install_pocket() / "witch.safetensors"
        state.write_bytes(b"fixture")
        child = worker({"warmed": True}, pcm(20), {"done": True})
        self.launch.side_effect = [child]
        self.start()
        self.addCleanup(self.handle.__globals__["pocket"].close)
        with patch("random.choice", side_effect=lambda voices: voices[-1]):
            self.assertEqual(self.handle({"pool": "new", "warm": True}), {"warmed": True})
            state.unlink()
            self.assertIn("wav", self.handle({"pool": "new", "text": "Раз"}))
        self.assertEqual([json.loads(c.args[0])["voice"] for c in child.stdin.write.call_args_list],
                         ["witch", "geralt"])

    def test_empty_new_never_uses_old_and_all_accepts_either_available_group(self):
        with patch("tts_twitch.voice.Speaker.synthesize") as synth:
            replies = self.start([
                {"pool": "new", "warm": True}, {"pool": "new", "text": "Один"},
                {"pool": "new", "text": "запрет"}, {"pool": "all", "warm": True},
            ])
            self.assertEqual(replies, [{"error": True}, {"error": True}, {"blocked": True}, {"warmed": True}])
            self.assertEqual(synth.call_count, 1)
            self.launch.assert_not_called()
        self.install_pocket()
        (self.models / "base.onnx").unlink()
        self.launch.side_effect = [worker({"warmed": True})]
        self.assertEqual(self.start([{"pool": "old", "warm": True}, {"pool": "all", "warm": True}]),
                         [{"error": True}, {"warmed": True}])

    def test_addons_share_pocket_worker_and_device_modes(self):
        pack = self.install_pocket()
        for name, key in ADDONS.items():
            with self.subTest(voice=name):
                state = pack / f"{key}.safetensors"
                state.write_bytes(b"fixture")
                self.launch.reset_mock()
                self.check_device_modes(name, key)
                state.unlink()

    def check_device_modes(self, name, key):
        cpu = worker({"warmed": True}, pcm(100), {"done": True}, pcm(200), {"done": True})
        gpu = worker(pcm(300), {"done": True})
        self.launch.side_effect = [cpu, gpu]
        replies = self.start([{"voice": DONKEY, "warm": True},
                              {"voice": name, "text": "Раз", "device": "cpu"},
                              {"voice": name, "text": "Два", "device": "cpu_fast"},
                              {"voice": name, "text": "Три", "device": "cuda", "stream": True}])
        self.assertEqual([call.args[0][-1] for call in self.launch.call_args_list], ["cpu", "cuda"])
        self.assertEqual([json.loads(call.args[0]) for call in cpu.stdin.write.call_args_list[1:]], [
            {"voice": key, "text": "Раз", "warm": False},
            {"voice": key, "text": "Два", "warm": False, "fast": True},
        ])
        self.assertEqual(json.loads(gpu.stdin.write.call_args.args[0]),
                         {"voice": key, "text": "Три", "warm": False})
        self.assertEqual([list(reply) for reply in replies], [["warmed"], ["wav"], ["wav"], ["pcm"], ["done"]])

    def test_pocket_reuses_process_and_outputs_scaled_wav(self):
        self.install()
        pack = self.install_pocket()
        config = self.local / "config.toml"
        config.write_text("volume = 0.5\nread_username = true\n" + config.read_text(encoding="utf-8"), encoding="utf-8")
        child = worker({"warmed": True}, pcm(-12000, 0), pcm(18000), {"done": True})
        self.launch.side_effect = [child]
        with patch.dict(sys.modules, {"piper": None, "piper.config": None, "onnxruntime": None, "torch": None}):
            warm, listing, answer = self.start([{"voice": DONKEY, "warm": True, "text": "не передавать"},
                                                {}, {"voice": GERALT, "name": "Кот", "text": "Привет! https://example.com"}])
        self.assertIn("Осёл (тест)", listing["voices"])
        self.assertEqual(warm, {"warmed": True})
        with wave.open(io.BytesIO(base64.b64decode(answer["wav"]))) as wav:
            self.assertEqual((wav.getframerate(), wav.getnchannels(), wav.getsampwidth()), (24000, 1, 2))
            self.assertEqual(struct.unpack("<3h", wav.readframes(3)), (-6000, 0, 9000))
        self.launch.assert_called_once()
        launch = self.launch.call_args
        self.assertEqual(launch.args[0], [str(pack / RUNTIME / "python.exe"), "-I", "-B", "-u",
                                          "-X", "utf8", "worker.py", "cpu"])
        self.assertEqual(Path(launch.kwargs["cwd"]), pack)
        self.assertEqual(launch.kwargs["stderr"], subprocess.DEVNULL)
        self.assertFalse(launch.kwargs.get("shell", False))
        if os.name == "nt":
            self.assertEqual(launch.kwargs["creationflags"],
                             subprocess.CREATE_NO_WINDOW | subprocess.BELOW_NORMAL_PRIORITY_CLASS)
        self.assertEqual([json.loads(call.args[0]) for call in child.stdin.write.call_args_list], [
            {"voice": "donkey", "text": "", "warm": True},
            {"voice": "geralt", "text": "Кот говорит: Привет! ссылка", "warm": False},
        ])
        self.assertEqual(child.stdin.flush.call_count, 2)
        child.stdin.close.assert_called_once()
        child.wait.assert_called_once()
        self.assertTrue(child.stdout.closed)

    def test_cpu_speed_uses_the_same_process(self):
        self.install_pocket()
        child = worker({"warmed": True}, pcm(100), {"done": True}, pcm(200), {"done": True})
        self.launch.side_effect = [child]
        result = self.start([{"voice": DONKEY, "warm": True, "device": "cpu_fast"},
                             {"voice": GERALT, "text": "Первая", "device": "cpu_fast"},
                             {"voice": DONKEY, "text": "Вторая", "device": "cpu"}])
        self.assertEqual(self.launch.call_count, 1)
        self.assertEqual(self.launch.call_args.args[0][-1], "cpu")
        self.assertEqual([json.loads(call.args[0]).get("fast", False)
                          for call in child.stdin.write.call_args_list], [False, True, False])
        self.assertEqual([list(reply) for reply in result], [["warmed"], ["wav"], ["wav"]])

    def test_pocket_streams_each_chunk_before_reading_the_next(self):
        self.install_pocket()
        child = worker(pcm(100, -500), pcm(2000), {"done": True})
        self.launch.side_effect = [child]
        self.start()
        pipe = self.handle.__globals__["pipe"]
        self.addCleanup(self.handle.__globals__["pocket"].close)
        observed = []
        source = child.stdout
        def read(*args):
            observed.append(len(pipe.getvalue().splitlines()))
            return source.readline(*args)
        child.stdout = Mock()
        child.stdout.readline.side_effect = read
        result = self.handle({"voice": GERALT, "text": "Привет!", "stream": True})
        self.assertEqual(observed, [0, 1, 2])
        self.assertEqual([json.loads(line) for line in pipe.getvalue().splitlines()], [pcm(90, -450), pcm(1800)])
        self.assertEqual(result, {"done": True})

    def test_pocket_restarts_on_device_change_without_fallback(self):
        self.install_pocket()
        cpu, gpu = worker({"warmed": True}), worker({"error": True})
        self.launch.side_effect = [cpu, gpu]
        answers = self.start([{"voice": DONKEY, "warm": True},
                              {"voice": DONKEY, "warm": True, "device": "cuda"},
                              {"voice": DONKEY, "warm": True, "device": "bogus"}])
        self.assertEqual(answers, [{"warmed": True}, {"error": True}, {"error": True}])
        self.assertEqual([call.args[0][-1] for call in self.launch.call_args_list], ["cpu", "cuda"])
        cpu.stdin.close.assert_called_once()
        gpu.stdin.close.assert_called_once()

    def test_pocket_rejects_bad_frames_and_restarts_after_eof(self):
        self.install_pocket()
        broken = [worker(), worker({"pcm": "!"}), worker({"pcm": "YQ=="}), worker({"done": True})]
        self.launch.side_effect = broken + [worker(pcm(1000), {"done": True})]
        answers = self.start([{"voice": DONKEY, "text": "Проверка", "stream": True}] * (len(broken) + 1))
        self.assertEqual(answers, [{"error": True}] * len(broken) + [pcm(900), {"done": True}])
        for child in broken:
            child.stdin.close.assert_called_once()

    @unittest.skipUnless(DENIS.is_file() and Path(str(DENIS) + ".json").is_file(), "Local Denis model required")
    def test_local_piper_in_memory(self):
        folder = self.install()
        for ext in ("", ".json"):
            shutil.copyfile(str(DENIS) + ext, folder / ("model.onnx" + ext))
        self.start()
        self.assertEqual(self.handle({"voice": "Осёл (тест)", "warm": True}), {"warmed": True})
        worker = self.handle.__globals__["extra_speaker"]
        session = worker._load(str(folder / "model.onnx")).session
        self.assertEqual(session.get_providers(), ["CPUExecutionProvider"])
        self.assertIn(session.get_session_options().intra_op_num_threads, (1, 2))
        self.assertIn("Осёл (тест)", self.handle({})["voices"])
        refreshed = self.handle.__globals__["extra_speaker"]
        self.assertIs(refreshed._load(str(folder / "model.onnx")).session, session)
        result = self.handle({"voice": "Осёл (тест)", "text": "Привет, чат!"})
        with wave.open(io.BytesIO(base64.b64decode(result["wav"]))) as wav:
            self.assertEqual((wav.getframerate(), wav.getnchannels(), wav.getsampwidth()), (22050, 1, 2))
            self.assertGreater(wav.getnframes(), 2000)
            self.assertTrue(any(wav.readframes(wav.getnframes())))


if __name__ == "__main__":
    unittest.main()
