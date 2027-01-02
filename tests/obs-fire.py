"""Run py -3 tests/obs-fire.py on Windows x64 with OBS Studio installed.

A disposable child hosts the filter and renders synthetic textures with libobs.
No OBS application, camera, user profile, or network connection is required.
"""
import argparse
import ctypes as C
from ctypes import (
    POINTER as Ptr, byref, c_bool as B, c_char_p as S, c_float as F,
    c_int as I, c_uint32 as U, c_void_p as P,
)
from contextlib import ExitStack
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile


SCRIPT = Path(__file__).resolve()
FILTER = SCRIPT.parents[1] / "obs" / "Amethyst-Fire.lua"
GS_RGBA = 3
GS_CLEAR_COLOR = 1
GS_NEITHER = 2


def api(library, name, result, *args):
    function = getattr(library, name)
    function.argtypes, function.restype = args, result
    return function


# The Lua host supplies a synthetic source and timer. Shader creation, parameter
# bindings, file parsing, rendering decisions and clock use the installed runtime.
LUA_TEST = rb"""
local mod = assert(package.loadlib(os.getenv('TEST_OBSLUA'), "luaopen_obslua"))
local real = mod('obslua')
local recording, registered, read_timer, skipped, completed, width = {}, nil, nil, 0, 0, 320
local mock_source = {}
local env = os.getenv('LOCALAPPDATA')
assert(env == os.getenv('TEST_LOCAL'), 'Expected isolated LOCALAPPDATA')
local signal = env .. '\\Amethyst\\Preview\\pet-fire.txt'
local function write_signal(text)
    local f = assert(io.open(signal,'wb'))
    assert(f:write(text))
    f:close()
end
-- No real OBS core or camera. Only effect functions use native bindings.
obslua = {
    gs_effect_create = real.gs_effect_create,
    gs_effect_destroy = real.gs_effect_destroy,
    gs_effect_get_param_by_name = real.gs_effect_get_param_by_name,
    gs_effect_set_float = function(handle,value)
        recording[#recording+1] = value
        real.gs_effect_set_float(handle,value)
    end,
    OBS_SOURCE_TYPE_FILTER = real.OBS_SOURCE_TYPE_FILTER, OBS_SOURCE_VIDEO = real.OBS_SOURCE_VIDEO,
    GS_RGBA = real.GS_RGBA, OBS_NO_DIRECT_RENDERING = real.OBS_NO_DIRECT_RENDERING,
    obs_enter_graphics = function() end, obs_leave_graphics = function() end,
    obs_register_source = function(def) registered=def end,
    timer_add = function(callback,period) assert(period==100) read_timer=callback end,
    timer_remove = function(callback) assert(callback==read_timer) read_timer=nil end,
    obs_source_skip_video_filter = function(source) assert(source==mock_source) skipped=skipped+1 end,
    obs_filter_get_target = function(source) return source end,
    obs_source_get_base_width = function(source) return width end,
    obs_source_get_base_height = function(source) return 180 end,
    obs_source_process_filter_begin = function(source,format,direct)
        assert(source==mock_source and format==real.GS_RGBA and direct==real.OBS_NO_DIRECT_RENDERING)
        return true
    end,
    obs_source_process_filter_end = function(source,effect,w,h)
        assert(source==mock_source and effect and w==320 and h==180)
        completed=completed+1
    end,
}

filter_module()
assert(registered and registered.type==real.OBS_SOURCE_TYPE_FILTER)
local d = registered.create(nil,mock_source)
assert(d.effect and d.aspect and d.phase,'Native effect creation via obslua failed')
print('Lua: real obslua gs_effect_create + parameter binding OK')
script_load(nil)
local function check_skip()
    local before = skipped
    registered.video_render(d,nil)
    assert(skipped==before+1)
end
check_skip()
local t = os.time()*1000
for _,bad in ipairs({'broken',(t+3000)..' '..(t+4000),(t-9000)..' '..(t-2500),(t-1000)..' '..(t+6000)}) do
    write_signal(bad)
    read_timer()
    check_skip()
end
write_signal((t-2000)..' '..(t+4500))
read_timer()
registered.video_render(d,nil)
assert(completed==1 and #recording==2)
assert(recording[1]>=0.30 and recording[1]<=0.65)
assert(math.abs(recording[2] - 16/9)<0.0001)
print('Lua: isolated signal active, normalized phase and 16:9 aspect OK')
width=0
check_skip()
width=320
script_unload()
assert(not read_timer)
check_skip()
registered.destroy(d)
print('Lua: empty, malformed, future, stale, oversized, zero-width and unloaded states bypass OK')
"""


def check_signal(lua, code):
    state = api(lua, "luaL_newstate", P)()
    assert state, "Lua initialization failed"
    try:
        api(lua, "luaL_openlibs", None, P)(state)
        load = api(lua, "luaL_loadbuffer", I, P, S, C.c_size_t, S)
        call = api(lua, "lua_pcall", I, P, I, I, I)
        error = api(lua, "lua_tolstring", S, P, I, P)

        # Compile the actual filter file and hand the chunk to the test host.
        if load(state, code, len(code), FILTER.name.encode()):
            raise RuntimeError(error(state, -1, None).decode(errors="replace"))
        api(lua, "lua_setfield", None, P, I, S)(state, -10002, b"filter_module")
        print("Lua syntax OK")
        if load(state, LUA_TEST, len(LUA_TEST), b"filter-host-test") or call(state, 0, 0, 0):
            raise RuntimeError(error(state, -1, None).decode(errors="replace"))
    finally:
        api(lua, "lua_close", None, P)(state)


def compile_effect(gs, cleanup, code, ref):
    error = S()
    effect = gs("gs_effect_create", P, S, S, Ptr(S))(code, ref, byref(error))
    if error.value:
        print(error.value.decode(errors="replace"))
        gs("bfree", None, P)(error)
    assert effect, f"Could not compile {ref.decode()}"
    cleanup.callback(gs("gs_effect_destroy", None, P), effect)
    assert gs("gs_effect_get_technique", P, P, S)(effect, b"Draw"), "Missing Draw technique"
    print("Compiled", Path(ref.decode()).name)
    return effect


def frame(gs, effect, source, target, stage, width, height):
    gs("gs_texrender_reset", None, P)(target)
    gs("gs_begin_scene", None)()
    try:
        if not gs("gs_texrender_begin", B, P, U, U)(target, width, height):
            raise RuntimeError("Could not begin off-screen rendering")
        try:
            clear = (F * 4)(0, 0, 0, 0)
            gs("gs_clear", None, U, P, F, C.c_uint8)(GS_CLEAR_COLOR, clear, 1, 0)
            gs("gs_ortho", None, F, F, F, F, F, F)(0, width, 0, height, -100, 100)
            gs("gs_set_cull_mode", None, I)(GS_NEITHER)
            gs("gs_enable_blending", None, B)(False)
            draw = gs("gs_draw_sprite", None, P, U, U, U)
            loop = gs("gs_effect_loop", B, P, S)
            passes = 0
            while loop(effect, b"Draw"):
                draw(source, 0, width, height)
                passes += 1
            assert passes == 1, f"Draw ran {passes} passes"
        finally:
            gs("gs_texrender_end", None, P)(target)
    finally:
        gs("gs_end_scene", None)()
    rendered = gs("gs_texrender_get_texture", P, P)(target)
    assert rendered, "No rendered texture"
    gs("gs_stage_texture", None, P, P)(stage, rendered)
    gs("gs_flush", None)()
    data, pitch = P(), U()
    if not gs("gs_stagesurface_map", B, P, Ptr(P), Ptr(U))(stage, byref(data), byref(pitch)):
        raise RuntimeError("Could not map D3D11 texture")
    try:
        return b"".join(C.string_at(data.value + y * pitch.value, width * 4) for y in range(height))
    finally:
        gs("gs_stagesurface_unmap", None, P)(stage)


def check_pixels(gs, effect, width, height, control=False):
    # A patterned, completely opaque image catches both alpha and RGB errors.
    pattern = bytes(
        c for y in range(height) for x in range(width)
        for c in (21 + x % 89, 50 + y % 118, 245 if (x + y) % 11 > 3 else 195, 255)
    )
    pixels = (C.c_uint8 * len(pattern)).from_buffer_copy(pattern)
    ptr = C.cast(pixels, P)
    with ExitStack() as cleanup:
        create = gs("gs_texture_create", P, U, U, I, U, Ptr(P), U)
        source = create(width, height, GS_RGBA, 1, byref(ptr), 0)
        assert source, "Texture allocation failed"
        cleanup.callback(gs("gs_texture_destroy", None, P), source)
        target = gs("gs_texrender_create", P, I, I)(GS_RGBA, 0)
        assert target, "Render target allocation failed"
        cleanup.callback(gs("gs_texrender_destroy", None, P), target)
        stage = gs("gs_stagesurface_create", P, U, U, I)(width, height, GS_RGBA)
        assert stage, "Readback surface allocation failed"
        cleanup.callback(gs("gs_stagesurface_destroy", None, P), stage)

        param = gs("gs_effect_get_param_by_name", P, P, S)
        image = param(effect, b"image")
        assert image, "Missing image uniform"
        if not control:
            phase, aspect = param(effect, b"phase"), param(effect, b"aspect")
            assert phase and aspect, "Missing phase or aspect uniform"
        alphas = []
        for t in ([0] if control else [0, .1, .2, .3, .4, .5, .6, .7, .78, .85, .9, .95, 1]):
            gs("gs_effect_set_texture", None, P, P)(image, source)
            if not control:
                set_float = gs("gs_effect_set_float", None, P, F)
                set_float(phase, t)
                set_float(aspect, width / height)
            rgba = frame(gs, effect, source, target, stage, width, height)
            alpha = sum(rgba[3::4]) / (255 * width * height)
            alphas.append(alpha)
            if t in (0, 1):
                assert rgba == pattern, f"Input changed at phase {t}"
            elif t == .4:
                assert 0 < alpha < 1 and max(rgba[0::4]) > 200, "Missing glowing fire front"
            elif t == .7:
                assert not any(rgba), "Burned texture should have zero RGBA"
            elif t == .9:
                assert 0 < alpha < 1, "Missing gradual recovery"
        if not control:
            assert alphas[:8] == sorted(alphas[:8], reverse=True), "Unexpected opacity increase"
            assert alphas[8:] == sorted(alphas[8:]), "Unexpected opacity loss"
        print(f"{width}x{height} alpha", " ".join(f"{alpha:.1%}" for alpha in alphas))


def check_filter(installation):
    # This function only runs inside the isolated process. Refuse to touch the
    # signal path if called directly from a regular environment.
    local = Path.cwd() / "Local"
    if Path(os.environ["LOCALAPPDATA"]) != local or not Path.cwd().name.startswith("amethyst-obs-fire-"):
        raise RuntimeError("Expected disposable profile")
    (local / "Amethyst/Preview").mkdir(parents=True)
    os.environ["TEST_LOCAL"] = str(local)
    os.environ["TEST_OBSLUA"] = str(installation / "data/obs-scripting/64bit/obslua.dll")
    C.windll.kernel32.SetErrorMode(0x0001 | 0x0002)
    binary = installation / "bin/64bit"
    code = FILTER.read_text(encoding="utf-8-sig").encode()
    shader = re.search(rb"local\s+shader\s*=\s*\[\[(.*?)\]\]", code, re.S)
    assert shader, "No embedded shader found"
    with ExitStack() as cleanup:
        cleanup.enter_context(os.add_dll_directory(str(binary)))
        obs = C.CDLL(str(binary / "obs.dll"))
        lua = C.CDLL(str(binary / "lua51.dll"))
        C.CDLL(str(binary / "obs-scripting.dll"))

        def gs(name, result, *args):
            return api(obs, name, result, *args)

        context = P()
        driver = (binary / "libobs-d3d11.dll").as_posix().encode()
        status = gs("gs_create", I, Ptr(P), S, U)(byref(context), driver, 0)
        if status or not context:
            raise RuntimeError(f"Unable to create libobs D3D11 context ({status})")
        cleanup.callback(gs("gs_destroy", None, P), context)
        gs("gs_enter_context", None, P)(context)
        cleanup.callback(gs("gs_leave_context", None))

        default = installation / "data/libobs/default.effect"
        control = compile_effect(gs, cleanup, default.read_bytes(), default.as_posix().encode())
        check_pixels(gs, control, 320, 180, control=True)
        fire = compile_effect(gs, cleanup, shader[1], b"Amethyst-Fire.effect")
        check_pixels(gs, fire, 320, 180)
        check_pixels(gs, fire, 180, 320)
        check_signal(lua, code)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--obs-root", type=Path, default=Path(os.environ.get("ProgramFiles", "")) / "obs-studio")
    installation = parser.parse_args().obs_root.resolve()
    if sys.platform != "win32" or C.sizeof(P) != 8:
        parser.error("Use 64-bit Python on Windows")
    if not (installation / "bin/64bit/obs.dll").is_file():
        parser.error("OBS Studio not found. Set --obs-root to the OBS installation directory.")

    # Keep cleanup in the parent so even a failed native graphics call cannot
    # leave files behind. The working directory and all profile roots are fresh.
    with tempfile.TemporaryDirectory(prefix="amethyst-obs-fire-") as directory:
        env = os.environ.copy()
        for key, name in (("LOCALAPPDATA", "Local"), ("APPDATA", "Roaming"),
                          ("USERPROFILE", "Profile"), ("TEMP", "Temp"), ("TMP", "Temp")):
            folder = Path(directory) / name
            folder.mkdir(exist_ok=True)
            env[key] = str(folder)
        command = [sys.executable, "-I", "-B", "-u", "-X", "faulthandler", SCRIPT, "--worker", installation]
        result = subprocess.run(command, cwd=directory, env=env, stdout=subprocess.PIPE, timeout=60)
        # Native INFO messages contain display identifiers. Keep them out of test reports.
        for line in result.stdout.splitlines():
            if not line.startswith((b"info:", b"\t", b"debug:")):
                print(line.decode(errors="replace"))
        if result.returncode:
            raise SystemExit(f"OBS filter check failed (exit {result.returncode})")
    print("PASS: Amethyst-Fire off-screen test")


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--worker":
        check_filter(Path(sys.argv[2]))
    else:
        main()
