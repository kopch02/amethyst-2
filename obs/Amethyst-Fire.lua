-- OBS Studio on Windows. The source remains enabled. Only its rendered pixels are affected.
local obs = obslua
local file = (os.getenv("LOCALAPPDATA") or "") .. "\\Amethyst\\Preview\\pet-fire.txt"
local start_ms, end_ms = 0, 0
local function clock()
    -- Use the wall clock from the same PC as Amethyst, including fractional seconds.
    -- OBS ships with LuaJIT on Windows. Keep a coarse fallback for other Lua runtimes.
    local ffi = require("ffi")
    ffi.cdef[[
        void __stdcall GetSystemTimeAsFileTime(void *time);
    ]]
    local value = ffi.new("unsigned int[2]")
    return function()
        ffi.C.GetSystemTimeAsFileTime(value)
        return math.floor((value[1] * 4294967296 + value[0]) / 10000 - 11644473600000)
    end
end
local precise, now = pcall(clock)
if not precise then now = function() return os.time() * 1000 end end

local function read_signal()
    local handle = io.open(file, "rb")
    if not handle then return end
    local text = handle:read(48) or ""
    handle:close()
    local a, b = text:match("^(%d+) (%d+)%s*$")
    a, b = tonumber(a), tonumber(b)
    local time = now()
    if a and b and b > a and b - a <= 6500 and a <= time and b > time then
        start_ms, end_ms = a, b
    else
        start_ms, end_ms = 0, 0
    end
end

local shader = [[
uniform float4x4 ViewProj;
uniform texture2d image;
uniform float phase;
uniform float aspect;

sampler_state layerSampler {
    Filter = Linear;
    AddressU = Clamp;
    AddressV = Clamp;
};

struct VertData {
    float4 pos : POSITION;
    float2 uv : TEXCOORD0;
};

VertData VSFire(VertData v)
{
    v.pos = mul(float4(v.pos.xyz, 1.0), ViewProj);
    return v;
}

float ember(float2 cell)
{
    float3 q = frac(cell.xyx * float3(0.1031, 0.1030, 0.0973));
    q += dot(q, q.yzx + 33.33);
    return frac((q.x + q.y) * q.z);
}

float soot(float2 p)
{
    float2 tile = floor(p);
    float2 mixval = frac(p);
    mixval = mixval * mixval * (3.0 - 2.0 * mixval);
    float upper = lerp(ember(tile), ember(tile + float2(1.0, 0.0)), mixval.x);
    float lower = lerp(ember(tile + float2(0.0, 1.0)), ember(tile + float2(1.0, 1.0)), mixval.x);
    return lerp(upper, lower, mixval.y);
}

float4 PSFire(VertData v) : TARGET
{
    float4 color = image.Sample(layerSampler, v.uv);
    float2 grid = float2(96.0 * aspect, 96.0);
    float2 cell = floor(v.uv * grid);
    float2 uv = (cell + 0.5) / grid;
    float border = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
    float field = 0.31 * (1.0 - uv.y) + 0.41 * border;
    field += 0.34 * soot(cell * 0.066) + 0.11 * soot(cell * 0.24) + 0.04 * ember(cell);
    float front = field - (phase * 2.1 - 0.27);
    float heat = 1.0 - smoothstep(0.06, 0.26, front);
    float flicker = ember(cell + float2(0.0, floor(phase * 78.0)));
    float3 coal = float3(0.16, 0.035, 0.03);
    float3 fire = float3(0.94, 0.20, 0.035);
    float3 hot = float3(1.0, 0.72, 0.12);
    float3 edge = front < 0.037 ? hot : fire;
    if (front < 0.018) edge = float3(1.0, 0.97, 0.65);
    if (front > 0.092 - 0.032 * flicker) edge = coal;
    float4 burned = float4(lerp(color.rgb, edge * color.a, heat), color.a);
    if (front < 0.0) burned = float4(0.0, 0.0, 0.0, 0.0);
    return lerp(burned, color, smoothstep(0.78, 0.99, phase));
}

technique Draw {
    pass {
        vertex_shader = VSFire(v);
        pixel_shader = PSFire(v);
    }
}
]]

local filter = {
    id = "amethyst_pixel_fire_v1",
    type = obs.OBS_SOURCE_TYPE_FILTER,
    output_flags = obs.OBS_SOURCE_VIDEO
}
function filter.get_name() return "Аметист · Пиксельный огонь" end

function filter.create(settings, source)
    local data = { source = source }
    obs.obs_enter_graphics()
    data.effect = obs.gs_effect_create(shader, "Amethyst-Fire.effect", nil)
    if data.effect then
        data.phase = obs.gs_effect_get_param_by_name(data.effect, "phase")
        data.aspect = obs.gs_effect_get_param_by_name(data.effect, "aspect")
    end
    obs.obs_leave_graphics()
    return data
end

function filter.destroy(data)
    if not data.effect then return end
    obs.obs_enter_graphics()
    obs.gs_effect_destroy(data.effect)
    obs.obs_leave_graphics()
end

function filter.video_render(data, effect)
    local time = now()
    if not data.effect or not data.phase or not data.aspect or time < start_ms or time >= end_ms then
        obs.obs_source_skip_video_filter(data.source)
        return
    end
    local target = obs.obs_filter_get_target(data.source)
    local width = target and obs.obs_source_get_base_width(target) or 0
    local height = target and obs.obs_source_get_base_height(target) or 0
    if width == 0 or height == 0 then
        obs.obs_source_skip_video_filter(data.source)
        return
    end
    if obs.obs_source_process_filter_begin(data.source, obs.GS_RGBA, obs.OBS_NO_DIRECT_RENDERING) then
        obs.gs_effect_set_float(data.phase, (time - start_ms) / (end_ms - start_ms))
        obs.gs_effect_set_float(data.aspect, width / height)
        obs.obs_source_process_filter_end(data.source, data.effect, width, height)
    end
end

function script_description()
    return "Добавляет фильтр «Аметист · Пиксельный огонь». Добавьте его в фильтры эффектов веб-камеры. Подключите «Питомцы» в Аметисте."
end
function script_load(settings)
    read_signal()
    obs.timer_add(read_signal, 100)
end
function script_unload()
    obs.timer_remove(read_signal)
    start_ms, end_ms = 0, 0
end
obs.obs_register_source(filter)
