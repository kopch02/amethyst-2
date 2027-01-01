import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { profile } from '../app/ui/core.mjs'
import { advanceScore, changeScore, resizeLayout, scoreAudio, scoreIds, scorePacket, scoreProfile, scoreView, scoreWake } from '../app/ui/score.mjs'

const start = 1730000000000
const copy = value => JSON.parse(JSON.stringify(value))
const names = scoreIds.slice(0, 7)
const counters = scoreIds.slice(7, 10)
const edit = (state, id, patch) => changeScore(state, { op: 'edit', id, patch })
const settings = (state, patch) => changeScore(state, { op: 'settings', patch }, { now: start })
const transport = (state, action, ms, sound) =>
  changeScore(state, { op: 'timer', action }, { now: start + ms, sound })

test('one transparent OBS browser contains the whole picture and timer sound', () => {
  const scene = JSON.parse(readFileSync(new URL('../obs/Amethyst-Overlay.json', import.meta.url)))
  const layer = scene.sources.find(s => s.id === 'scene')
  const entry = scene.sources.find(s => s.id === 'browser_source')
  assert.equal(layer.name, scene.current_scene)
  assert.equal(scene.sources.length, 2)
  assert.equal(layer.settings.items.length, 1)
  assert.equal(entry.uuid, layer.settings.items[0].source_uuid)
  assert.equal(entry.settings.url, 'http://127.0.0.1:17847/score.html')
  assert.equal(entry.settings.reroute_audio, true)
  assert.equal(entry.monitoring_type, 0)
  assert.equal(entry.mixers, 3)
  const { width, height } = scoreProfile().layout
  assert.deepEqual([entry.settings.width, entry.settings.height], [width, height])
  assert.deepEqual([scene.resolution.x, scene.resolution.y], [width, height])
})

test('older profiles get positions without losing their names, counters, styles or visibility', () => {
  const old = scoreProfile()
  edit(old, 'name2', { text: 'Луна', killer: true, theme: 4, color: '#cfb761' })
  edit(old, 'hooks', { text: '7', visible: true })
  delete old.layout
  const state = scoreProfile(copy(old))
  assert.deepEqual(state.items, old.items)
  const { sources, control } = scorePacket(state)
  assert.deepEqual(Object.keys(sources.stage.items), ['name1', 'name2', 'name3', 'hooks'])
  assert.equal(sources.stage.items.name2.text, 'Луна')
  assert(!('layout' in control))
  assert(!('x' in sources.name2))
  assert.deepEqual(Object.keys(state.layout.positions), scoreIds)
})

test('saving only geometry preserves concurrent dock edits and discards editor-only data', () => {
  const state = scoreProfile()
  const draft = copy(state.layout)
  const initial = copy(scorePacket(state).sources.stage.items.name2)
  draft.positions.name2 = { x: 750, y: 430, scale: 1.25, screenshot: 'never sent' }
  draft.screenshot = 'never sent'
  const arrange = { op: 'arrange', layout: draft, visibility: { timer: true } }
  assert(!changeScore(state, arrange, { dock: true }))
  assert.deepEqual(scorePacket(state).sources.stage.items.name2, initial)
  changeScore(state, { op: 'step', id: 'hooks', delta: 1 }, { dock: true })
  changeScore(state, { op: 'edit', id: 'name2', patch: { text: 'Игрок 42' } }, { dock: true })
  assert(changeScore(state, arrange))
  assert(!JSON.stringify(state).includes('never sent'))
  assert(!JSON.stringify(scorePacket(state)).includes('never sent'))
  assert.equal(state.items.hooks.text, '1')
  assert.equal(state.items.timer.visible, true)
  assert.deepEqual(scorePacket(state).sources.stage.items.name2,
    { ...initial, x: 750, y: 430, scale: 1.25, text: 'Игрок 42' })
  draft.positions.name2.x = 1
  edit(state, 'name2', { visible: false })
  assert(!scorePacket(state).sources.stage.items.name2)
  const reopened = scoreProfile(copy(state))
  edit(reopened, 'name2', { visible: true })
  assert.equal(scorePacket(reopened).sources.stage.items.name2.x, 750)
})

test('canvas scaling, invalid data and resizing art keep every layer in bounds', () => {
  const state = scoreProfile()
  const small = resizeLayout(state.items, state.layout, 1280, 720)
  assert.equal(small.positions.name2.x, Math.round(state.layout.positions.name2.x * 2 / 3))
  const large = resizeLayout(state.items, state.layout, 3840, 2160)
  assert.equal(large.positions.name3.scale, state.layout.positions.name3.scale * 2)
  small.positions.name1 = { x: -9, y: Infinity, scale: 1 }
  small.positions.name2 = { x: 1280, y: 720, scale: 8 }
  changeScore(state, { op: 'arrange', layout: small })
  edit(state, 'name2', { width: 900, height: 240 })
  for (const key of scoreIds) {
    const { x, y, scale } = state.layout.positions[key]
    assert(x >= 0 && y >= 0 && scale > 0)
    assert(x + state.items[key].width * scale <= 1280)
    assert(y + state.items[key].height * scale <= 720)
  }
})

test('three initial slots, seven different cats, stable slots and profile migration', () => {
  const s = profile({ looks: { overlay: { limit: 6 } } })
  const { score } = s
  assert.deepEqual(scoreIds.filter(k => scorePacket(score).sources[k]), names.slice(0, 3))
  for (let i = 0; i < 4; i++) assert(changeScore(score, { op: 'add' }))
  assert.equal(changeScore(score, { op: 'add' }), false)
  changeScore(score, { op: 'styleAll', patch: { theme: 7 } })
  edit(score, 'name2', { text: 'Участник 2', cat: 1 })
  edit(score, 'name4', { text: 'Мята', killer: true })
  edit(score, 'name7', { text: 'Имя 7', killer: true, color: '#010203', size: 31, opacity: 60 })
  assert.equal(score.items.name4.killer, false)
  assert.equal(score.items.name7.killer, true)
  assert.equal(new Set(names.map(id => score.items[id].cat)).size, 7)
  assert.equal(score.items.name1.cat, 2)
  const last = copy(score.items.name7)
  changeScore(score, { op: 'remove', id: 'name2' })
  assert.equal(scorePacket(score).sources.name2, null)
  changeScore(score, { op: 'add' })
  assert.equal(score.items.name2.text, '')
  assert.deepEqual(score.items.name7, last)
  edit(score, 'name4', { visible: false })
  assert.equal(scorePacket(score).sources.name4, null)
  const restored = profile(copy(s))
  assert.equal(restored.looks.overlay.limit, 6)
  assert.deepEqual(restored.score, score)
  assert.equal(restored.score.items.name4.text, 'Мята')
})

test('a dock cannot change settings or share private data with a source', () => {
  const score = scoreProfile()
  const dock = cmd => changeScore(score, cmd, { dock: true })
  assert(!dock({ op: 'remove', id: 'name1' }))
  assert(!dock({ op: 'settings', patch: { obs: true } }))
  assert(!dock({ op: 'edit', id: 'name1', patch: { theme: 3 } }))
  assert(!dock({ op: 'edit', id: '__proto__', patch: { visible: false } }))
  assert(!dock({ op: 'styleAll', patch: { width: 10 } }))
  assert(!dock({ op: 'step', id: 'timer', delta: 1 }))
  assert(dock({ op: 'edit', id: 'hooks', patch: { text: { toString: null } } }))
  assert.equal(score.items.hooks.text, '0')
  assert(dock({ op: 'edit', id: 'name1', patch: { text: 'Ник <b>текст</b>' } }))
  edit(score, 'timer', { visible: true })
  const { sources, control } = scorePacket(score)
  assert.equal(control.items.name1.theme, undefined)
  assert.equal(sources.name1.text, 'Ник <b>текст</b>')
  assert.equal(sources.name1.id, 'name1')
  assert.equal(sources.name1.theme, 1)
  assert(!('reset' in sources.timer.clock))
  assert(!('obs' in sources.timer.clock))
  assert(!('volume' in control.timer))
})

test('manual values, +/- and every combination of selective resets', () => {
  for (let bits = 0; bits < 8; bits++) {
    const state = scoreProfile()
    const reset = {}
    counters.forEach((id, i) => {
      edit(state, id, { text: '27' })
      changeScore(state, { op: 'step', id, delta: -1 })
      assert.equal(state.items[id].text, '26')
      changeScore(state, { op: 'step', id, delta: 1 })
      reset[id] = !!(bits & (1 << i))
    })
    settings(state, { reset })
    transport(state, 'start', 0)
    transport(state, 'reset', 8000)
    for (const id of counters) assert.equal(state.items[id].text, reset[id] ? '0' : '27')
    assert.equal(state.timer.status, 'idle')
  }
})

for (const mode of ['stop', 'overtime']) {
  test('one deadline across clocks and duplicate wakeups · ' + mode, () => {
    const state = scoreProfile()
    const sounds = []
    const signal = e => sounds.push(e)
    const view = ms => scoreView(state, 'timer', start + ms)
    settings(state, { mode, duration: 11 })
    assert(transport(state, 'start', 0, signal))
    assert.equal(scoreWake(state.timer), start + 1000)
    assert.equal(view(999).text, '00:11')
    assert.equal(view(999).phase, 'normal')
    for (const ms of [1000, 1000, 1100, 10100, 11000, 11001, 12000])
      advanceScore(state.timer, start + ms, signal)
    assert.deepEqual(sounds, ['warning', 'zero'])
    assert.equal(scoreWake(state.timer), 0)
    if (mode === 'stop') {
      assert.equal(view(30000).text, '00:00')
      assert.equal(state.timer.status, 'finished')
    } else {
      assert.equal(view(1000).text, '00:10')
      assert.equal(view(1000).phase, 'warning')
      assert.equal(view(10001).text, '00:01')
      assert.equal(view(11000).text, '00:00')
      assert.equal(view(12000).text, '+00:01')
      assert.equal(view(26000).text, '+00:15')
      assert.equal(view(26000).phase, 'overtime')
      transport(state, 'pause', 26500, signal)
      assert.equal(view(80000).text, '+00:15')
      const restored = scoreProfile(copy(state), start + 90000)
      assert.equal(scoreView(restored, 'timer', start + 90000).text, '+00:15')
      transport(state, 'resume', 90000, signal)
      assert.equal(view(90500).text, '+00:16')
      assert.deepEqual(sounds, ['warning', 'zero'])
    }
    transport(state, 'reset', 91000)
    assert.equal(view(91500).text, '00:11')
    assert.equal(view(91500).phase, 'normal')
  })
}

test('pause before the warning, resume, restore, do not replay missed alerts', () => {
  const s = scoreProfile()
  const cues = []
  const signal = value => cues.push(value)
  settings(s, { duration: 20 })
  transport(s, 'start', 0)
  transport(s, 'pause', 7500)
  assert.equal(scoreWake(s.timer), 0)
  transport(s, 'resume', 14500)
  assert.equal(scoreWake(s.timer), start + 17000)
  const restored = scoreProfile(copy(s), start + 18000)
  assert.equal(scoreWake(restored.timer), start + 27000)
  assert.equal(scoreView(restored, 'timer', start + 18000).text, '00:09')
  advanceScore(restored.timer, start + 27000, signal)
  assert.deepEqual(cues, ['zero'])
  const closed = scoreProfile(copy(s), start + 30000)
  assert.equal(closed.timer.status, 'finished')
  assert.equal(scoreWake(closed.timer), 0)
})

test('both sound edges and both destinations are independently selectable', () => {
  for (let bits = 0; bits < 16; bits++) {
    const state = scoreProfile()
    const warning = !!(bits & 1), zero = !!(bits & 2), self = !!(bits & 4), obs = !!(bits & 8)
    settings(state, { duration: 10, warning, zero, self, obs, tone: 'soft', volume: 39 })
    const received = []
    const signal = edge => received.push(edge)
    transport(state, 'start', 0, signal)
    transport(state, 'pause', 1000, signal)
    transport(state, 'resume', 2000, signal)
    advanceScore(state.timer, start + 11000, signal)
    assert.deepEqual(received, [warning && 'warning', zero && 'zero'].filter(Boolean))
    assert.deepEqual(scoreAudio(state.timer), self || obs ? { tone: 'soft', volume: 39, self, obs } : null)
    assert.deepEqual(scoreAudio(state.timer, true), { tone: 'soft', volume: 39, self: true, obs: false })
  }
})
