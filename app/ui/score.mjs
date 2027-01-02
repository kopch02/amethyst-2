// The desktop owns the state. OBS pages only interpolate a clock or request a change.
const names = Array.from({ length: 7 }, (_, i) => 'name' + (i + 1))
const counters = ['generators', 'hooks', 'escapes']
export const scoreIds = [...names, ...counters, 'timer']
export const scoreFonts = ['Segoe UI', 'Arial', 'Arial Black', 'Calibri', 'Consolas', 'Georgia', 'Impact', 'Tahoma', 'Trebuchet MS', 'Verdana']
const inRange = (x, min, max) => Number.isInteger(x) && x >= min && x <= max
const color = x => typeof x === 'string' && (x === '' || /^#[0-9a-f]{6}$/i.test(x))
const bool = x => typeof x === 'boolean'
const isPatch = value => value && typeof value === 'object' && !Array.isArray(value)
const clamp = (n, low, high) => Math.min(high, Math.max(low, n))

// Coordinates belong to the stream canvas, independent of the current window size.
// Each slot keeps its own place, even when it is hidden or waiting for a name.
export function maxScale(item, { width, height }) {
  return Math.floor(Math.min(width / item.width, height / item.height, 8) * 100) / 100
}
export function fitPosition(item, layout, position) {
  const scale = clamp(Math.round(position.scale * 100) / 100, .1, maxScale(item, layout))
  const x = clamp(Math.round(position.x), 0, Math.floor(layout.width - item.width * scale))
  const y = clamp(Math.round(position.y), 0, Math.floor(layout.height - item.height * scale))
  return { x, y, scale }
}
export function scoreLayout(items, data) {
  const width = inRange(data?.width, 640, 7680) ? data.width : 1920
  const height = inRange(data?.height, 360, 4320) ? data.height : 1080
  const layout = { width, height, positions: {} }
  const step = width * .98 / 8
  for (const id of scoreIds) {
    const item = items[id]
    const counter = counters.indexOf(id)
    const saved = data?.positions?.[id]
    const size = counter >= 0 ? .58 : .96
    const scale = Math.min(step * size / item.width, height * .066 / item.height)
    const slot = counter >= 0 ? counter * .63 : id === 'timer' ? 7 : names.indexOf(id)
    const x = width * .01 + slot * step
    const y = height * (counter >= 0 ? .094 : .018)
    const valid = saved && [saved.x, saved.y, saved.scale].every(Number.isFinite)
    layout.positions[id] = fitPosition(item, layout, valid ? saved : { x, y, scale })
  }
  return layout
}
export function resizeLayout(items, layout, width, height) {
  const positions = {}
  const sx = width / layout.width, sy = height / layout.height
  for (const id of scoreIds) {
    const { x, y, scale } = layout.positions[id]
    positions[id] = { x: x * sx, y: y * sy, scale: scale * Math.min(sx, sy) }
  }
  return scoreLayout(items, { width, height, positions })
}
const style = {
  theme: x => inRange(x, 1, 7), animated: bool, font: x => x === '' || scoreFonts.includes(x),
  color, background: color, opacity: x => inRange(x, 0, 100),
  size: x => inRange(x, 10, 120), width: x => inRange(x, 100, 900), height: x => inRange(x, 40, 240),
}
const settings = {
  duration: x => inRange(x, 1, 359999), mode: x => x === 'stop' || x === 'overtime',
  self: bool, obs: bool, warning: bool, zero: bool, volume: x => inRange(x, 0, 100),
  tone: x => ['bell', 'beep', 'soft'].includes(x),
}
function apply(target, patch, schema) {
  for (const [key, valid] of Object.entries(schema)) {
    if (valid(patch?.[key])) target[key] = patch[key]
  }
}
function defaultItem(id) {
  const index = names.indexOf(id)
  const name = index >= 0
  const timer = id === 'timer'
  return {
    id, active: !name || index < 3, visible: name && index < 3, killer: false,
    text: name ? (index < 3 ? 'Игрок ' + (index + 1) : '') : timer ? '' : '0',
    theme: 1, font: '', color: '', background: '', opacity: 100,
    size: 34, width: name ? 300 : timer ? 240 : 150, height: name ? 80 : timer ? 82 : 76,
    animated: true, cat: name ? index + 1 : 1,
  }
}
function edit(item, patch, dock) {
  if (!dock) apply(item, patch, style)
  if (bool(patch.visible)) item.visible = patch.visible
  if (names.includes(item.id)) {
    if (typeof patch.text === 'string' && patch.text.length <= 100 && !/[\r\n\0]/.test(patch.text))
      item.text = patch.text
    if (!dock && bool(patch.killer)) item.killer = patch.killer
  } else if (counters.includes(item.id) && ['string', 'number'].includes(typeof patch.text)
      && /^\d{1,9}$/.test(String(patch.text))) item.text = String(Number(patch.text))
}
function setSettings(timer, patch) {
  apply(timer, patch, settings)
  for (const key of counters)
    if (bool(patch?.reset?.[key])) timer.reset[key] = patch.reset[key]
}
function rewind(timer) {
  Object.assign(timer, { status: 'idle', remaining: timer.duration * 1000, deadline: 0, warned: false, ended: false })
}

export function scoreProfile(saved, now = Date.now()) {
  const items = {}
  const available = new Set([1, 2, 3, 4, 5, 6, 7])
  let killer = false
  for (const id of scoreIds) {
    const item = items[id] = defaultItem(id)
    const data = saved?.items?.[id]
    if (data) edit(item, data, false)
    if (names.includes(id)) {
      if (bool(data?.active)) item.active = data.active
      if (!item.active) Object.assign(item, { text: '', visible: false, killer: false })
      if (killer) item.killer = false
      killer ||= item.killer
      item.cat = available.has(data?.cat) ? data.cat : available.values().next().value
      available.delete(item.cat)
    }
  }
  const timer = {
    duration: 600, mode: 'stop', self: false, obs: false, warning: true, zero: true,
    volume: 60, tone: 'bell', reset: { generators: false, hooks: false, escapes: false },
  }
  const data = saved?.timer
  setSettings(timer, data)
  rewind(timer)
  if (data?.status === 'running' && inRange(data.deadline, 1, now + timer.remaining)) {
    timer.status = 'running'
    timer.deadline = data.deadline
  } else if (data?.status === 'paused' && Number.isSafeInteger(data.remaining) && data.remaining <= timer.remaining) {
    timer.status = 'paused'
    timer.remaining = data.remaining
  } else if (data?.status === 'finished') {
    timer.status = 'finished'
    timer.remaining = 0
  }
  // Closing the window does not change a running deadline. Missed cues stay silent.
  if (timer.status !== 'idle') {
    const left = remaining(timer, now)
    timer.warned = left <= 10000 || data.warned === true
    timer.ended = left <= 0 || data.ended === true
    if (left <= 0 && timer.mode === 'stop') finish(timer)
  }
  return { items, timer, layout: scoreLayout(items, saved?.layout) }
}

function remaining(timer, now) {
  return timer.status === 'running' ? timer.deadline - now : timer.remaining
}
function finish(timer) {
  Object.assign(timer, { status: 'finished', remaining: 0, deadline: 0 })
}
// Return the next edge to the native one-shot timer. Hidden WebViews throttle JS timers.
export function scoreWake(timer) {
  if (timer.status !== 'running' || timer.ended) return 0
  return timer.deadline - (timer.warned ? 0 : 10000)
}
export function scoreAudio({ tone, volume, self, obs }, preview = false) {
  if (!volume || !(preview || self || obs)) return null
  return { tone, volume, self: preview || self, obs: !preview && obs }
}
export function advanceScore(timer, now, sound) {
  if (timer.status !== 'running') return false
  const left = remaining(timer, now)
  let changed = false
  if (left <= 10000 && !timer.warned) {
    timer.warned = changed = true
    if (timer.warning && left > 8000) sound?.('warning')
  }
  if (left <= 0 && !timer.ended) {
    timer.ended = changed = true
    if (timer.zero && left > -2000) sound?.('zero')
  }
  if (left <= 0 && timer.mode === 'stop') {
    finish(timer)
    changed = true
  }
  return changed
}
function transport({ timer, items }, action, now) {
  if (action === 'reset') {
    rewind(timer)
    for (const id of counters) if (timer.reset[id]) items[id].text = '0'
  } else if (action === 'pause' && timer.status === 'running') {
    timer.remaining = remaining(timer, now)
    timer.deadline = 0
    timer.status = 'paused'
  } else if (action === 'resume' && timer.status === 'paused') {
    timer.deadline = now + timer.remaining
    timer.status = 'running'
  } else if (action === 'start' && ['idle', 'finished'].includes(timer.status)) {
    rewind(timer)
    timer.deadline = now + timer.remaining
    timer.warned = timer.duration < 10
    timer.status = 'running'
  } else return false
  return true
}
// Only named actions and validated fields enter the profile, including from paired docks.
export function changeScore(state, command, { now = Date.now(), dock = false, sound } = {}) {
  if (!isPatch(command)) return false
  const { id, op, patch } = command
  const { items, timer } = state
  const item = scoreIds.includes(id) ? items[id] : null
  const crossed = advanceScore(timer, now, sound)
  if (op === 'timer') {
    if (!transport(state, command.action, now)) return crossed
  } else if (op === 'arrange' && !dock && isPatch(command.layout)) {
    state.layout = scoreLayout(items, command.layout)
    // Apply just the visibility toggles changed here. A paired dock can still
    // edit names, scores and visibility while the editor holds its draft.
    for (const key of scoreIds)
      if (items[key].active && bool(command.visibility?.[key])) items[key].visible = command.visibility[key]
  } else if (op === 'visibility' && !dock && bool(command.visible)) {
    for (const target of Object.values(items))
      if (target.active) target.visible = command.visible
  } else if (op === 'settings' && !dock && isPatch(patch)) {
    const duration = timer.duration
    setSettings(timer, patch)
    if (['paused', 'running'].includes(timer.status)) timer.duration = duration
    else if (duration !== timer.duration) rewind(timer)
    if (timer.status === 'paused' && timer.mode === 'stop' && timer.remaining <= 0) finish(timer)
  } else if (op === 'add') {
    const free = names.find(key => !items[key].active)
    if (!free) return crossed
    Object.assign(items[free], { active: true, visible: true })
  } else if (op === 'remove' && !dock && item && names.includes(id)) {
    Object.assign(item, { active: false, visible: false, text: '', killer: false })
  } else if (op === 'edit' && item?.active && isPatch(patch)) {
    if (dock && !Object.keys(patch).every(key => ['text', 'visible'].includes(key))) return crossed
    edit(item, patch, dock)
    if (!dock && ('width' in patch || 'height' in patch)) {
      state.layout.positions[id] = fitPosition(item, state.layout, state.layout.positions[id])
    }
    if (!dock && names.includes(id)) {
      if (item.killer) for (const key of names) if (key !== id) items[key].killer = false
      if (inRange(patch.cat, 1, 7) && patch.cat !== item.cat) {
        const other = names.find(key => items[key].cat === patch.cat)
        items[other].cat = item.cat
        item.cat = patch.cat
      }
    }
  } else if (op === 'step' && counters.includes(id) && [1, -1].includes(command.delta)) {
    item.text = String(Math.max(0, Math.min(999999999, Number(item.text) + command.delta)))
  } else if (op === 'styleAll' && !dock && isPatch(patch)) {
    for (const target of Object.values(items)) apply(target, patch, style)
    state.layout = scoreLayout(items, state.layout)
  } else return crossed
  advanceScore(timer, now, sound)
  return true
}

export function scoreView({ items, timer }, id, now = Date.now()) {
  const item = items[id]
  if (id !== 'timer') return item
  const ms = remaining(timer, now)
  const over = timer.mode === 'overtime' && ms <= -1000
  const seconds = over ? Math.floor(-ms / 1000) : Math.max(0, Math.ceil(ms / 1000))
  const pad = n => String(n).padStart(2, '0')
  const text = (over ? '+' : '') + pad(Math.floor(seconds / 60)) + ':' + pad(seconds % 60)
  const phase = over ? 'overtime' : ms <= 10000 && timer.status !== 'idle' ? 'warning' : 'normal'
  return { ...item, phase, text, progress: Math.max(0, Math.min(1, ms / (timer.duration * 1000))) }
}
export function scorePacket({ items, timer, layout }) {
  const { status, duration, remaining, deadline, mode, reset } = timer
  const clock = { status, duration, remaining, deadline, mode }
  const control = { items: {}, timer: { ...clock, reset } }
  const stage = { width: layout.width, height: layout.height, items: {} }
  const sources = { stage }
  for (const id of scoreIds) {
    const { visible, active, killer, text, ...look } = items[id]
    control.items[id] = { id, active, visible, killer, text }
    if (!visible || !active || (names.includes(id) && !text.trim())) sources[id] = null
    else {
      // Old per-element URLs keep working for existing scenes.
      sources[id] = { ...look, killer, text, ...(id === 'timer' ? { clock } : {}) }
      const { x, y, scale } = layout.positions[id]
      stage.items[id] = { ...sources[id], x, y, scale }
    }
  }
  return { control, sources, wakeAt: scoreWake(timer) }
}
