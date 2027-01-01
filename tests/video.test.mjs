import test from 'node:test'
import assert from 'node:assert/strict'

const id = 'TEST-id_000'
const origin = 'https://www.youtube.com'
let session = 0

async function setup(t, obs = false) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 10000 })
  const commands = [], sent = [], updates = [], done = [], failures = [], fast = []
  const sockets = [], contexts = [], sources = []
  let listen, frame, socket
  const body = {
    classList: { toggle(name, value) { assert.equal(name, 'audio-only'); body.hidden = value } },
    append(value) { if (value.tag === 'img') body.image = value; else frame = value },
  }
  const globals = {
    performance: { now: () => Date.now() },
    location: { origin: 'http://localhost', host: 'localhost', pathname: obs ? '/video.html' : '/' },
    window: { addEventListener(type, handler) { assert.equal(type, 'message'); listen = handler } },
    document: {
      body,
      createElement(tag) {
        if (tag === 'img') return { tag, remove() { body.image = null } }
        assert.equal(tag, 'iframe')
        return {
          remove() { frame = null },
          contentWindow: {
            postMessage(data, target) {
              assert.equal(target, origin)
              const { func, args, event } = JSON.parse(data)
              sent.push([func ?? event, ...(args ?? [])])
              if (func === 'playVideo' || func === 'pauseVideo') commands.push(func)
            },
          },
        }
      },
    },
    WebSocket: class {
      constructor(url) {
        assert.equal(url, 'ws://localhost/wire?kind=video&clips=1')
        socket = this
        sockets.push(this)
        this.sent = []
      }
      send(data) { this.sent.push(data) }
    },
    AudioContext: class {
      constructor({ sampleRate }) {
        assert.equal(sampleRate, 48000)
        this.currentTime = 0
        this.state = 'suspended'
        this.destination = {}
        contexts.push(this)
      }
      async resume() { this.state = 'running' }
      async close() { this.state = 'closed' }
      createGain() {
        this.output = {
          gain: { value: 1 },
          connect: target => assert.equal(target, this.destination),
          disconnect() { this.disconnected = true },
        }
        return this.output
      }
      createBuffer(count, frames, rate) {
        assert.deepEqual([count, frames, rate], [2, 4096, 48000])
        const channels = [new Float32Array(frames), new Float32Array(frames)]
        return { duration: frames / rate, getChannelData: ch => channels[ch] }
      }
      createBufferSource() {
        const source = {
          connect: target => assert.equal(target, this.output),
          start(at) { this.at = at },
          stop() { this.stopped = true },
          disconnect() { this.disconnected = true },
        }
        sources.push(source)
        return source
      }
    },
  }
  for (const [name, value] of Object.entries(globals)) {
    const saved = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { value, configurable: true })
    t.after(() => saved ? Object.defineProperty(globalThis, name, saved) : delete globalThis[name])
  }
  const { youtube } = await import(obs ? '../app/ui/video.js?obs=' + ++session : '../app/ui/video.js')
  const action = (action, data) => socket.onmessage({ data: JSON.stringify({ action, ...data }) })
  const player = obs ? null : youtube(body, (status, problem) => {
    done.push(status)
    if (problem) failures.push(problem)
  }, (track, state) => updates.push({ ...track, state }), offset => fast.push(offset))
  if (obs) {
    socket.onopen()
    action('start', { video: id, volume: 35, minutes: 1 })
  }
  else player.start(id, 35, 1)
  const emit = (event, info) => listen({ origin, source: frame.contentWindow, data: JSON.stringify({ event, info }) })
  return {
    player, commands, sent, updates, done, failures, fast, action, emit, sockets, contexts, sources,
    frame: () => frame, listen, body,
    state: n => {
      emit('onStateChange', n)
      if (n === 1 && frame) emit('infoDelivery', { volume: sent.findLast(c => c[0] === 'setVolume')?.[1] })
    },
    tick: ms => t.mock.timers.tick(ms),
    active: () => !!frame,
  }
}

test('play stays muted until the active iframe confirms the latest level after startup and each resume', async t => {
  const { player, sent, emit, tick, frame, listen, active } = await setup(t)
  const opens = () => sent.filter(([cmd]) => cmd === 'unMute').length
  assert.equal(new URL(frame().src).searchParams.get('mute'), '1')
  player.level(17)
  emit('initialDelivery', { volume: 100, playerState: -1 })
  assert.deepEqual(sent.slice(-4), [['mute'], ['setPlaybackRate', 1], ['setVolume', 17], ['playVideo']])
  emit('infoDelivery', { volume: 17 })
  assert.equal(opens(), 0)
  emit('onStateChange', 1)
  assert.deepEqual(sent.slice(-4), [['mute'], ['setPlaybackRate', 1], ['setVolume', 17], ['listening']])
  emit('infoDelivery', { volume: 100 })
  tick(950)
  assert.equal(opens(), 0)
  player.level(23)
  emit('infoDelivery', { volume: 17 })
  emit('infoDelivery', { volume: '23' })
  assert.equal(opens(), 0)
  emit('infoDelivery', { volume: 23 })
  emit('infoDelivery', { volume: 23 })
  assert.equal(opens(), 1)
  player.pause()
  player.level(12)
  emit('infoDelivery', { volume: 12 })
  assert.equal(opens(), 1)
  player.pause(false)
  assert.deepEqual(sent.slice(-4), [['mute'], ['setPlaybackRate', 1], ['setVolume', 12], ['playVideo']])
  emit('onStateChange', 1)
  emit('initialDelivery', { playerState: 1, volume: 12 })
  assert.equal(opens(), 2)
  const retired = frame().contentWindow
  player.start('TEST-id_111', 81, 1)
  emit('onReady')
  emit('onStateChange', 1)
  listen({ origin, source: retired, data: JSON.stringify({ event: 'infoDelivery', info: { volume: 81 } }) })
  assert.equal(opens(), 2)
  emit('infoDelivery', { volume: 81 })
  assert.equal(opens(), 3)
  player.level(0)
  emit('infoDelivery', { volume: 0 })
  tick(8000)
  assert(active())
  assert.equal(opens(), 3)
  player.level(67)
  emit('infoDelivery', { volume: 67 })
  assert.equal(opens(), 4)
})

for (const obs of [false, true]) test((obs ? 'OBS' : 'panel') + ' corrects 4x at startup, after resume and during playback', async t => {
  const { player, sent, emit, tick, action, frame, listen, active } = await setup(t, obs)
  const rates = () => sent.filter(([cmd]) => cmd === 'setPlaybackRate').map(([, rate]) => rate)
  const opens = () => sent.filter(([cmd]) => cmd === 'unMute').length
  emit('initialDelivery', { playbackRate: 4, playerState: -1 })
  assert(sent.some(([cmd, event]) => cmd === 'addEventListener' && event === 'onPlaybackRateChange'))
  assert(sent.findIndex(([cmd]) => cmd === 'playVideo') > sent.findIndex(([cmd]) => cmd === 'setPlaybackRate'))
  assert.deepEqual(rates(), [1])
  emit('onStateChange', 1)
  emit('infoDelivery', { volume: 35, playbackRate: 4 })
  emit('infoDelivery', { volume: 35 })
  assert.equal(opens(), 0)
  tick(310)
  assert.deepEqual(rates(), [1, 1, 1])
  emit('onPlaybackRateChange', 1)
  emit('infoDelivery', { volume: 35 })
  assert.equal(opens(), 1)
  const before = rates().length
  emit('onPlaybackRateChange', 1)
  listen({ origin: 'https://other.invalid', source: frame().contentWindow,
    data: JSON.stringify({ event: 'onPlaybackRateChange', info: 4 }) })
  emit('infoDelivery', { playbackRate: 1 })
  tick(1000)
  assert.equal(rates().length, before)
  emit('onPlaybackRateChange', 4)
  assert.equal(rates().length, before + 1)
  assert.equal(sent.findLast(([cmd]) => cmd === 'mute' || cmd === 'unMute')[0], 'mute')
  emit('initialDelivery', { playbackRate: 1, volume: 35 })
  assert.equal(opens(), 2)
  if (obs) action('pause')
  else player.pause()
  emit('onStateChange', 2)
  sent.length = 0
  if (obs) action('resume')
  else player.pause(false)
  assert.deepEqual(rates(), [1])
  emit('onStateChange', 1)
  emit('infoDelivery', { playbackRate: 1, volume: 35 })
  assert.equal(opens(), 1)
  emit('infoDelivery', { playbackRate: 0.5, volume: 35 })
  assert.deepEqual(rates(), [1, 1, 1])
  emit('infoDelivery', { playbackRate: 1, volume: 35 })
  assert.equal(opens(), 2)
  assert(active())
})

test('muted playback still corrects the order clock, including late changes at zero volume', async t => {
  const { player, sent, emit, tick, active } = await setup(t)
  player.level(0)
  emit('onReady')
  emit('onStateChange', 1)
  sent.length = 0
  emit('infoDelivery', { playbackRate: 4 })
  assert(sent.some(([cmd, value]) => cmd === 'setPlaybackRate' && value === 1))
  emit('onPlaybackRateChange', 1)
  tick(8000)
  assert(active())
  assert(!sent.some(([cmd]) => cmd === 'unMute'))
})

for (const obs of [false, true]) test((obs ? 'OBS' : 'panel') + ' corrects the YouTube 5% unmute floor without toggling mute again', async t => {
  const { player, sent, action, emit, tick, active, fast } = await setup(t, obs)
  const level = volume => obs ? action('level', { volume }) : player.level(volume)
  level(1)
  emit('onReady')
  for (const volume of [1, 2, 3, 4]) {
    if (volume > 1) {
      if (obs) action('pause')
      else player.pause()
      emit('onStateChange', 2)
      level(volume)
      if (obs) action('resume')
      else player.pause(false)
    }
    emit('onStateChange', 1)
    sent.length = 0
    emit('infoDelivery', { volume, muted: true })
    assert.deepEqual(sent, [['unMute'], ['setVolume', volume]])
    for (let i = 0; i < 10; i++) emit('infoDelivery', { volume: 5, muted: false })
    assert.deepEqual(sent.at(-1), ['setVolume', volume])
    assert(sent.length <= 3)
    emit('infoDelivery', { volume, muted: false, playbackRate: 1 })
    tick(2100)
    assert(!sent.some(([cmd]) => cmd === 'mute'))
    assert.equal(sent.filter(([cmd]) => cmd === 'unMute').length, 1)
    assert(active())
  }
  assert.deepEqual(fast, [])
  // A large reset still requires a muted volume check.
  emit('infoDelivery', { volume: 100, muted: false })
  assert(sent.some(([cmd]) => cmd === 'mute'))
})

test('real progress of 4x at reported 1x stops the iframe at the last good point, even when silent', async t => {
  const { player, emit, state, tick, fast, active, done } = await setup(t)
  player.level(0)
  emit('onReady')
  state(1)
  for (const currentTime of [0, .8, 1.6, 4.8, 8]) {
    assert(active())
    tick(800)
    emit('infoDelivery', { currentTime, playbackRate: 1, playerState: 1 })
  }
  assert.deepEqual(fast, [1600])
  assert(!active())
  tick(70000)
  assert.deepEqual(done, [])
})

test('a single seek, delayed reports, buffering, pause and switching orders cannot accumulate fast intervals', async t => {
  const { player, emit, tick, fast, active, state } = await setup(t)
  const point = (currentTime, wait = 1000) => {
    tick(wait)
    emit('infoDelivery', { currentTime, playbackRate: 1, playerState: 1 })
  }
  emit('onReady')
  state(1)
  point(0)
  point(100)
  point(101)
  point(105)
  point(115, 8000)
  point(119)
  state(3)
  point(125)
  point(129)
  player.pause()
  state(2)
  player.pause(false)
  point(130)
  point(140)
  point(2)
  point(6)
  player.start(id, 35, 1)
  emit('onReady')
  state(1)
  point(0)
  point(4)
  point(4.5, 500)
  point(5, 500)
  assert(active())
  assert.deepEqual(fast, [])
})

test('OBS independently reports sustained acceleration once and accepts replacement watch audio', async t => {
  const { action, emit, state, tick, sockets, active, contexts } = await setup(t, true)
  action('start', { id: watch, video: id, volume: 51, minutes: 1 })
  emit('onReady')
  state(1)
  for (const currentTime of [0, 4, 8]) {
    tick(1000)
    emit('infoDelivery', { currentTime, playbackRate: 1 })
  }
  assert(!active())
  assert.deepEqual(sockets[0].sent, ['watch-ready', 'fast:' + watch])
  action('watch', { id: watch, volume: 51 })
  assert.equal(contexts[0].output.gain.value, .51)
})

test('unconfirmed volume never unmutes and stops safely for the ordinary page fallback', async t => {
  const { sent, emit, tick, failures, active } = await setup(t)
  emit('onReady')
  emit('onStateChange', 1)
  emit('infoDelivery', { volume: 100 })
  tick(6100)
  assert(!sent.some(([cmd]) => cmd === 'unMute'))
  assert(!active())
  assert.equal(failures[0].unconfirmedPlayback, true)
})

test('a stuck 4x player stays muted, falls back once and does not affect the next order', async t => {
  const { player, sent, emit, tick, failures, active, state } = await setup(t)
  emit('onReady')
  emit('onStateChange', 1)
  for (let i = 0; i < 20; i++) {
    emit('infoDelivery', { playbackRate: 4, volume: 35 })
    tick(300)
  }
  assert(!sent.some(([cmd]) => cmd === 'unMute'))
  assert(!active())
  assert.equal(failures.length, 1)
  assert.equal(failures[0].unconfirmedPlayback, true)
  assert.match(failures[0].text, /1×/)
  player.start('TEST-id_111', 35, 1)
  emit('onReady')
  state(1)
  assert.deepEqual(sent.at(-1), ['unMute'])
})

test('a late OBS confirmation can still open at the right level without restarting the order', async t => {
  const { action, sent, emit, tick, active, commands, frame } = await setup(t, true)
  const current = { id: 'item-1', video: id, volume: 39, offset: 46, paused: true }
  action('start', current)
  const iframe = frame()
  assert.equal(new URL(iframe.src).searchParams.get('start'), '46')
  emit('onReady')
  action('start', current)
  assert.equal(frame(), iframe)
  assert.deepEqual(commands, ['pauseVideo'])
  action('resume')
  emit('onStateChange', 1)
  emit('infoDelivery', { volume: 100, muted: false })
  assert.deepEqual(sent.at(-1), ['mute'])
  tick(8100)
  assert(active() && !sent.some(([cmd]) => cmd === 'unMute'))
  emit('infoDelivery', { volume: 39, muted: true })
  assert.deepEqual(sent.at(-1), ['unMute'])
  assert.deepEqual(commands, ['pauseVideo', 'playVideo'])
})

test('a later player reset and a buffering transition both require a fresh level confirmation', async t => {
  const { player, sent, emit, tick, active, state } = await setup(t)
  emit('onReady')
  state(1)
  player.level(25)
  assert.deepEqual(sent.at(-1), ['setVolume', 25])
  emit('infoDelivery', { volume: 100 })
  assert.deepEqual(sent.slice(-4), [['mute'], ['setPlaybackRate', 1], ['setVolume', 25], ['listening']])
  emit('onStateChange', 3)
  emit('infoDelivery', { volume: 25 })
  tick(8000)
  assert(active())
  assert.equal(sent.filter(([cmd]) => cmd === 'unMute').length, 1)
  emit('onStateChange', 1)
  assert.deepEqual(sent.slice(-4), [['mute'], ['setPlaybackRate', 1], ['setVolume', 25], ['listening']])
  emit('infoDelivery', { volume: 25 })
  assert.equal(sent.filter(([cmd]) => cmd === 'unMute').length, 2)
})

test('OBS applies its own current level after a reconnect, including a zero-volume order', async t => {
  const { action, sent, emit, tick, sockets } = await setup(t, true)
  emit('onReady')
  emit('onStateChange', 1)
  sockets[0].onclose()
  tick(2500)
  sockets[1].onopen()
  action('start', { video: id, volume: 0, minutes: 1 })
  emit('onReady')
  emit('onStateChange', 1)
  emit('infoDelivery', { volume: 0 })
  assert(!sent.some(([cmd]) => cmd === 'unMute'))
  action('level', { volume: 42 })
  emit('infoDelivery', { volume: 35 })
  assert(!sent.some(([cmd]) => cmd === 'unMute'))
  emit('infoDelivery', { volume: 42 })
  assert.deepEqual(sent.at(-1), ['unMute'])
})

test('pause before ready prevents autoplay and preserves the remaining startup timeout', async t => {
  const { player, commands, updates, tick, emit, done } = await setup(t)
  tick(12000)
  player.pause()
  assert.equal(updates.at(-1).paused, true)
  assert.equal(updates.at(-1).state, undefined)
  emit('onReady')
  tick(90000)
  assert.deepEqual(commands, ['pauseVideo'])
  assert.deepEqual(done, [])
  player.pause(false)
  assert.deepEqual(commands, ['pauseVideo', 'playVideo'])
  tick(32999)
  assert.deepEqual(done, [])
  tick(1)
  assert.deepEqual(done, ['Не удалось запустить видео'])
})

test('a late playing event cannot undo a pause requested during startup', async t => {
  const { player, tick, emit, state, done, updates } = await setup(t)
  emit('initialDelivery', { playerState: -1 })
  player.pause()
  state(1)
  assert.equal(updates.at(-1).paused, true)
  state(2)
  tick(120000)
  assert.deepEqual(done, [])
  player.pause(false)
  state(1)
  assert.equal(updates.at(-1).state, 1)
  assert.equal(updates.at(-1).elapsed, 0)
  state(0)
  assert.deepEqual(done, ['Завершено'])
})

test('a cued video paused before ready can still be started in the iframe', async t => {
  const { player, emit, state, updates, commands } = await setup(t)
  player.pause()
  emit('initialDelivery', { playerState: 5 })
  state(1)
  assert.equal(updates.at(-1).state, 1)
  assert.equal(updates.at(-1).paused, false)
  assert.deepEqual(commands, ['pauseVideo'])
})

test('a late pause after a rapid resume cannot pause the queue or OBS again', async t => {
  const { player, tick, emit, state, done, updates } = await setup(t)
  emit('onReady')
  state(1)
  player.pause()
  player.pause(false)
  state(2)
  state(1)
  assert(!updates.some(update => update.state === 2))
  assert.equal(updates.at(-1).paused, false)
  tick(60000)
  assert.deepEqual(done, ['Лимит времени'])
})

test('pause freezes progress immediately and excludes paused time from the order limit', async t => {
  const { player, tick, emit, state, done, updates, commands } = await setup(t)
  emit('onReady')
  emit('infoDelivery', { currentTime: 8, duration: 123, videoData: { title: 'Sample' } })
  state(1)
  tick(8000)
  player.pause()
  player.pause()
  assert.equal(updates.at(-1).elapsed, 16000)
  assert.equal(updates.at(-1).paused, true)
  assert.equal(updates.at(-1).state, undefined)
  state(2)
  tick(75000)
  player.pause(false)
  state(1)
  assert.deepEqual(commands, ['playVideo', 'pauseVideo', 'playVideo'])
  assert.equal(updates.at(-1).elapsed, 16000)
  assert.equal(updates.at(-1).paused, false)
  tick(51999)
  assert.deepEqual(done, [])
  tick(1)
  assert.deepEqual(done, ['Лимит времени'])
})

test('manual pause and play propagate once, buffering freezes only the position', async t => {
  const { tick, emit, state, updates, commands, done } = await setup(t)
  emit('onReady')
  state(1)
  tick(1000)
  state(2)
  emit('infoDelivery', { playerState: 2 })
  tick(90000)
  emit('infoDelivery', { playerState: 1 })
  state(1)
  tick(2000)
  state(3)
  assert.deepEqual(updates.map(x => x.state), [1, 2, 1, undefined])
  assert.equal(updates.at(-1).paused, true)
  assert.equal(updates.at(-1).elapsed, 3000)
  assert.deepEqual(commands, ['playVideo'])
  tick(57000)
  assert.deepEqual(done, ['Лимит времени'])
})

test('stalled startup still times out and player errors stop even a paused order', async t => {
  const { player, tick, emit, state, done } = await setup(t)
  emit('onReady')
  state(2)
  tick(45000)
  assert.deepEqual(done, ['Не удалось запустить видео'])
  player.start(id, 30, 1)
  player.pause()
  emit('onError', 150)
  tick(120000)
  assert.deepEqual(done, ['Не удалось запустить видео', 'YouTube · 150'])
})

test('YouTube reports a specific cause and only offers retry for a recoverable error', async t => {
  const { player, emit, done, failures, active, tick } = await setup(t)
  for (const [info, text, retry] of [
    [150, /встраивание/, false], ['101', /встраивание/, false], [100, /удалён/, false],
    [2, /адрес/, false], [5, /повтор|ещё раз/, true], [153, /Referer/, true],
    [499, /доступ/, true],
  ]) {
    player.start(id, 35, 1)
    emit('initialDelivery', { playerState: -1 })
    emit('onReady')
    emit('onError', info)
    assert.equal(active(), false)
    assert.equal(done.at(-1), 'YouTube · ' + info)
    assert.match(failures.at(-1).text, text)
    assert.equal(failures.at(-1).retry, retry)
  }
  player.start(id, 35, 1)
  emit('onError', '<invalid>')
  assert.equal(done.at(-1), 'Ошибка YouTube')
  player.start(id, 35, 1)
  emit('onReady')
  emit('onAutoplayBlocked')
  tick(120000)
  assert.equal(done.at(-1), 'Автозапуск заблокирован')
  assert.equal(done.length, 9)
})

test('OBS WebSocket controls use the same pause, resume and stop behavior without a progress subscriber', async t => {
  const { action, tick, emit, state, commands, active } = await setup(t, true)
  action('pause')
  emit('onReady')
  tick(90000)
  action('resume')
  state(1)
  action('pause')
  state(2)
  tick(90000)
  action('resume')
  state(1)
  assert.deepEqual(commands, ['pauseVideo', 'playVideo', 'pauseVideo', 'playVideo'])
  assert(active())
  action('stop')
  assert(!active())
})

const watch = 'add6e76b-c27c-4aeb-8177-69ba516cac42'
const other = '89cdb54d-1db2-41af-ae1d-407e09536877'
const packet = { id: watch, data: Buffer.alloc(16384).toString('base64') }

test('OBS hides the player before startup and changes only the picture of the current order', async t => {
  const { action, body, frame, emit, state, sent } = await setup(t, true)
  const item = { id: watch, video: id, volume: 39, showClip: false }
  action('start', item)
  assert(body.hidden)
  const initial = frame()
  emit('onReady')
  state(1)
  assert.deepEqual(sent.at(-1), ['unMute'])
  const count = sent.length
  action('clip', { id: other, showClip: true })
  assert(body.hidden)
  action('clip', { id: watch, showClip: true })
  assert(!body.hidden)
  action('start', item)
  assert(body.hidden)
  assert.equal(frame(), initial)
  assert.equal(sent.length, count)
  action('start', { ...item, id: other, showClip: true })
  assert(!body.hidden)
})

test('watch picture queue clears on hide, pause, timeout and disconnect, with independent sound', async t => {
  const { action, body, tick, sources, sockets } = await setup(t, true)
  const image = { id: watch, data: '/9j/AAAA' }
  action('watch', { id: watch, volume: 50 })
  action('frame', image)
  assert(!body.image)
  action('clip', { id: watch, showClip: true })
  action('pcm', packet)
  action('frame', image)
  tick(45)
  action('clip', { id: watch, showClip: false })
  tick(200)
  assert(!body.image)
  assert(!sources[0].stopped)
  action('clip', { id: watch, showClip: true })
  action('frame', image)
  tick(200)
  assert(body.image.src.endsWith(image.data))
  action('pause')
  tick(2000)
  assert(body.image)
  action('resume')
  tick(2000)
  assert(!body.image)
  action('frame', image)
  assert(body.image)
  sockets[0].onclose()
  assert(!body.image)
})

test('OBS watch replaces the iframe and schedules stereo S16LE with a shared volume control', async t => {
  const { action, active, contexts, sources, tick } = await setup(t, true)
  action('watch', { id: watch, volume: 35 })
  assert(!active())
  const context = contexts[0]
  assert.equal(context.output.gain.value, 0.35)
  const samples = Buffer.alloc(16384)
  samples.writeInt16LE(-32768, 0)
  samples.writeInt16LE(32767, 2)
  samples.writeInt16LE(8192, 4)
  samples.writeInt16LE(-16384, 16382)
  action('pcm', { id: watch, data: samples.toString('base64') })
  const first = sources[0]
  const left = first.buffer.getChannelData(0), right = first.buffer.getChannelData(1)
  assert.deepEqual([left[0], right[0], left[1], right.at(-1)], [-1, 32767 / 32768, 0.25, -0.5])
  assert.equal(first.at, 0.12)
  action('watch', { id: watch, volume: 55 })
  assert.equal(context.output.gain.value, 0.55)
  action('pcm', packet)
  assert.equal(sources[1].at, first.at + 4096 / 48000)
  assert.equal(contexts.length, 1)
  action('level', { volume: 150 })
  assert.equal(context.output.gain.value, 1)
  action('level', { volume: -1 })
  assert.equal(context.output.gain.value, 0)
  first.onended()
  assert(first.disconnected)
  tick(90000)
  action('stop')
  assert(!first.stopped)
  assert(sources[1].stopped && sources[1].disconnected)
  assert(context.output.disconnected)
  assert.equal(context.state, 'closed')
  action('pcm', packet)
  assert.equal(sources.length, 2)
})

test('OBS watch drops malformed, foreign, paused and excess packets and resets its clock after a gap', async t => {
  const { action, contexts, sources, sockets } = await setup(t, true)
  action('watch', { id: watch, volume: 50, paused: true })
  action('pcm', packet)
  assert.equal(sources.length, 0)
  action('resume')
  sockets[0].onmessage({ data: '{' })
  for (const data of [null, 'AA==', '!'.repeat(packet.data.length), Buffer.alloc(16385).toString('base64')])
    action('pcm', { id: watch, data })
  action('pcm', { id: other, data: packet.data })
  assert.equal(sources.length, 0)
  for (let i = 0; i < 50; i++) action('pcm', packet)
  assert(sources.length >= 2 && sources.length <= 5)
  assert(sources.at(-1).at <= 0.45)
  action('pause')
  assert(sources.every(node => node.stopped && node.disconnected))
  const count = sources.length
  action('pcm', packet)
  assert.equal(sources.length, count)
  action('resume')
  action('pcm', packet)
  assert.equal(sources.at(-1).at, 0.12)
  contexts[0].currentTime = 2
  action('pcm', packet)
  assert.equal(sources.at(-1).at, 2.12)
  action('watch', { id: other, volume: 20 })
  assert(sources.every(node => node.stopped && node.disconnected))
  action('pcm', packet)
  assert.equal(sources.length, count + 2)
  action('pcm', { id: other, data: packet.data })
  assert.equal(sources.length, count + 3)
})

test('OBS reconnects once, requests the current watch and rejects packets from a retired socket', async t => {
  const { action, sockets, sources, contexts, active, tick, commands, emit } = await setup(t, true)
  const old = sockets[0]
  assert.deepEqual(old.sent, ['watch-ready'])
  action('watch', { id: watch, volume: 45 })
  action('pcm', packet)
  old.onclose()
  old.onclose()
  assert(sources[0].stopped && sources[0].disconnected)
  assert.equal(contexts[0].state, 'closed')
  tick(2500)
  assert.equal(sockets.length, 2)
  sockets[1].onopen()
  assert.deepEqual(sockets[1].sent, ['watch-ready'])
  action('pcm', packet)
  assert.equal(sources.length, 1)
  action('watch', { id: watch, volume: 45 })
  old.onmessage({ data: JSON.stringify({ action: 'pcm', ...packet }) })
  old.onclose()
  action('pcm', packet)
  assert.equal(sources.length, 2)
  action('start', { video: id, volume: 10, minutes: 1 })
  assert(sources[1].stopped && sources[1].disconnected)
  assert.equal(contexts[1].state, 'closed')
  action('pcm', packet)
  assert.equal(sources.length, 2)
  emit('onReady')
  assert.deepEqual(commands, ['playVideo'])
  assert(active())
  sockets[1].onclose()
  assert(!active())
})
