import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { getEventListeners } from 'node:events'
import { createContext, Script } from 'node:vm'

const script = new Script(readFileSync(new URL('../app/WatchPage.js', import.meta.url), 'utf8') + '(settings)')

class Media extends EventTarget {
  #volume = 1
  #defaultRate = 1
  #rate = 1
  get volume() { return this.#volume }
  set volume(value) { this.#volume = value }
  get defaultPlaybackRate() { return this.#defaultRate }
  set defaultPlaybackRate(value) { this.#defaultRate = value }
  get playbackRate() { return this.#rate }
  set playbackRate(value) { this.#rate = value }
}

function makeMedia() {
  return Object.assign(new Media(), {
    paused: true, isConnected: true, readyState: 4, plays: 0, duration: 12, currentTime: 1.25,
    async play() { this.plays++; this.paused = false; this.atPlay = this.volume; this.rateAtPlay = this.playbackRate },
    pause() { this.paused = true },
  })
}

function setup() {
  const settings = { id: 'b3e876e9-fd39-4612-96ab-7871516e4257', video: 'TEST-id_000', volume: 35, command: 0, paused: false, relay: false }
  const location = { hostname: 'www.youtube.com', pathname: '/watch', search: '?v=' + settings.video }
  const media = makeMedia()
  const player = { media, classList: { contains: () => player.ad }, querySelector: () => player.media }
  const packets = []
  const context = createContext({
    settings, location, URLSearchParams, btoa,
    document: Object.assign(new EventTarget(), { getElementById: () => player, querySelector: () => null }),
    window: { HTMLMediaElement: Media, chrome: { webview: { postMessage: value => packets.push(value) } } },
  })
  return { settings, location, media, player, context, packets, tick: () => script.runInContext(context) }
}

test('only controls the requested watch page, applies commands once and respects manual pause', () => {
  const { tick, media, location, settings } = setup()
  location.search = '?v=TEST-id_111'
  assert.equal(tick().state, 'blocked')
  assert.equal(media.plays, 0)
  location.search = '?v=' + settings.video
  media.readyState = 0
  assert.equal(tick().state, 'loading')
  media.readyState = 4
  const status = tick()
  assert.deepEqual({ ...status }, { state: 'playing', elapsed: 1250, duration: 12000, audio: 'off', ad: false, levelReady: true })
  assert.equal(media.volume, .35)
  media.seeking = true
  const seek = tick()
  assert.equal(seek.state, 'buffering')
  assert.equal(seek.seeking, true)
  media.seeking = false
  assert.equal('seeking' in tick(), false)
  media.pause()
  assert.equal(tick().state, 'paused')
  assert.equal(media.plays, 1)
  settings.command++
  assert.equal(tick().state, 'playing')
  settings.command++
  settings.paused = true
  assert.equal(tick().state, 'paused')
  media.paused = false
  assert.equal(tick().state, 'playing')
})

test('only the current video keeps the saved level through late page writes, replacement, mute and resume', () => {
  const { tick, media, player, settings, context, location } = setup()
  settings.volume = 17
  assert.equal(tick().levelReady, true)
  assert.equal(media.atPlay, .17)
  media.volume = 1 // The page restores its own value before the next 350 ms desktop poll.
  assert.equal(media.volume, .17)
  const replacement = player.media = makeMedia()
  context.document.dispatchEvent(new Event('play'))
  assert.equal(replacement.volume, .17)
  replacement.volume = .98
  assert.equal(replacement.volume, .17)
  media.volume = .87
  assert.equal(media.volume, .87)
  settings.volume = 0
  tick()
  assert.equal(replacement.atPlay, 0)
  replacement.volume = 1
  assert.equal(replacement.volume, 0)
  settings.paused = true
  settings.command++
  tick()
  settings.volume = 61
  settings.paused = false
  settings.command++
  tick()
  assert.equal(replacement.atPlay, .61)
  assert.equal(getEventListeners(context.document, 'play').length, 1)
  location.search = '?v=TEST-id_111'
  assert.equal(tick().state, 'blocked')
  assert.equal(getEventListeners(context.document, 'play').length, 0)
  replacement.volume = .91
  assert.equal(replacement.volume, .91)
})

test('the watch page clears saved and late 4x speeds only on the current order, including silent playback', () => {
  const { tick, media, player, settings, context, location } = setup()
  settings.volume = 0
  media.defaultPlaybackRate = media.playbackRate = 4
  tick()
  assert.equal(media.rateAtPlay, 1)
  assert.equal(media.defaultPlaybackRate, 1)
  media.defaultPlaybackRate = media.playbackRate = 4
  assert.equal(media.playbackRate, 1)
  assert.equal(media.defaultPlaybackRate, 1)
  // The browser can still update the native property without using the JS setter.
  Object.getOwnPropertyDescriptor(Media.prototype, 'playbackRate').set.call(media, 4)
  assert.equal(media.playbackRate, 4)
  context.document.dispatchEvent(new Event('ratechange'))
  assert.equal(media.playbackRate, 1)
  media.pause()
  media.playbackRate = .5
  assert.equal(tick().state, 'paused')
  assert.equal(media.playbackRate, 1)
  assert.equal(media.plays, 1)
  const next = player.media = makeMedia()
  next.defaultPlaybackRate = next.playbackRate = 4
  media.playbackRate = 2
  assert.equal(media.playbackRate, 2)
  context.document.dispatchEvent(new Event('play'))
  assert.equal(next.playbackRate, 1)
  assert.equal(next.defaultPlaybackRate, 1)
  for (const key of ['volume', 'playbackRate', 'defaultPlaybackRate']) assert(!Object.hasOwn(media, key))
  tick()
  assert.equal(getEventListeners(context.document, 'ratechange').length, 1)
  location.search = '?v=TEST-id_111'
  next.playbackRate = 2
  assert.equal(next.playbackRate, 2)
  context.document.dispatchEvent(new Event('ratechange'))
  assert.equal(next.playbackRate, 2)
  assert.equal(tick().state, 'blocked')
  assert.equal(getEventListeners(context.document, 'ratechange').length, 0)
  for (const key of ['volume', 'playbackRate', 'defaultPlaybackRate']) assert(!Object.hasOwn(next, key))
})

test('a page-owned property still gets event correction and survives cleanup', () => {
  const { tick, media, context } = setup()
  Object.defineProperty(media, 'playbackRate', { value: 4, writable: true })
  tick()
  assert.equal(media.playbackRate, 1)
  media.playbackRate = 3
  context.document.dispatchEvent(new Event('ratechange'))
  assert.equal(media.playbackRate, 1)
  const setter = () => {}
  Object.defineProperty(media, 'defaultPlaybackRate', { set: setter })
  media.error = {}
  assert.equal(tick().state, 'error')
  assert(Object.hasOwn(media, 'playbackRate'))
  assert.equal(Object.getOwnPropertyDescriptor(media, 'defaultPlaybackRate').set, setter)
  assert(!Object.hasOwn(media, 'volume'))
})

test('ads do not advance the item or change its playback time', () => {
  const { tick, media, player } = setup()
  tick()
  player.ad = true
  media.currentTime = 3
  media.defaultPlaybackRate = media.playbackRate = 2
  assert.equal(tick().elapsed, 1250)
  assert.equal(media.playbackRate, 2)
  assert.equal(media.defaultPlaybackRate, 2)
  media.ended = true
  assert.equal(tick().ad, true)
  player.ad = false
  assert.equal(tick().state, 'loading')
  assert.equal(media.playbackRate, 1)
  assert.equal(media.defaultPlaybackRate, 1)
  media.ended = false
  media.readyState = 2
  assert.equal(tick().state, 'buffering')
  media.readyState = 4
  assert.equal(tick().state, 'playing')
  media.ended = true
  assert.equal(tick().state, 'ended')
  for (const key of ['volume', 'playbackRate', 'defaultPlaybackRate']) assert(!Object.hasOwn(media, key))
})

test('natural end survives a reset or replacement between polls, but a pause at the end stays paused', () => {
  for (const replace of [false, true]) {
    const { tick, media, player } = setup()
    assert.equal(tick().state, 'playing')
    media.currentTime = media.duration
    media.pause()
    assert.equal(tick().state, 'paused')
    assert.equal(getEventListeners(media, 'ended').length, 1)
    media.ended = true
    media.dispatchEvent(new Event('ended'))
    media.ended = false
    media.currentTime = 0
    const next = makeMedia()
    if (replace) {
      media.isConnected = false
      player.media = next
    }
    assert.equal(tick().state, 'ended')
    assert.equal(next.plays, 0)
    assert.equal(getEventListeners(media, 'ended').length, 0)
  }
})

test('an ad ending between polls or on the same element cannot finish the order', () => {
  const { tick, media, player } = setup()
  tick()
  player.ad = true
  media.ended = true
  media.dispatchEvent(new Event('ended'))
  player.ad = false
  assert.equal(tick().state, 'loading')
  media.ended = false
  assert.equal(tick().state, 'playing')
  player.ad = true
  tick()
  media.dispatchEvent(new Event('ended'))
  player.ad = false
  assert.equal(tick().state, 'playing')
  media.dispatchEvent(new Event('ended'))
  assert.equal(tick().state, 'ended')
})

test('completion belongs only to the current element, order ID and watch URL', () => {
  const { tick, settings, media, player, location } = setup()
  tick()
  media.dispatchEvent(new Event('ended'))
  settings.id = '7c9f9528-7b11-4567-821d-1e9abf573a1c'
  assert.equal(tick().state, 'playing')
  assert.equal(getEventListeners(media, 'ended').length, 1)
  player.media = makeMedia()
  media.dispatchEvent(new Event('ended'))
  assert.equal(tick().state, 'playing')
  assert.equal(getEventListeners(media, 'ended').length, 0)
  location.search = '?v=TEST-id_111'
  player.media.dispatchEvent(new Event('ended'))
  location.search = '?v=' + settings.video
  assert.equal(tick().state, 'playing')
  location.pathname = '/'
  assert.equal(tick().state, 'blocked')
  assert.equal(getEventListeners(player.media, 'ended').length, 0)
})

test('blocked autoplay waits for a new command and unsupported capture never prevents playback', async () => {
  const { tick, media, settings } = setup()
  settings.relay = true
  const play = media.play
  media.play = async () => { throw Object.assign(Error(), { name: 'NotAllowedError' }) }
  assert.equal(tick().state, 'loading')
  await new Promise(resolve => setImmediate(resolve))
  media.play = play
  assert.equal(tick().state, 'blocked')
  settings.command++
  assert.equal(tick().state, 'playing')
  assert.equal(tick().audio, 'unavailable')
  media.error = {}
  assert.equal(tick().state, 'error')
})

test('synthetic stereo packets use S16LE and independent local volume, stop at a protected source', () => {
  const { tick, context, media, packets, settings, location } = setup()
  const processor = { connect() {}, disconnect() {} }
  let captures = 0, stops = 0
  const track = { stop() { stops++ } }
  media.captureStream = () => {
    captures++
    return { getAudioTracks: () => [track], getTracks: () => [track] }
  }
  context.MediaStream = class {}
  context.AudioContext = class {
    constructor({ sampleRate }) { this.sampleRate = sampleRate }
    createMediaStreamSource() { return { connect() {}, disconnect() {} } }
    createScriptProcessor(...args) { assert.deepEqual(args, [4096, 2, 1]); return processor }
    async close() {}
    async resume() {}
  }
  settings.volume = 0
  assert.equal(tick().audio, 'off')
  assert.equal(captures, 0)
  settings.relay = true
  assert.equal(tick().audio, 'waiting')
  const frame = { inputBuffer: { getChannelData: ch => new Float32Array(4096).fill(ch ? -.25 : .5) } }
  const first = processor.onaudioprocess
  first(frame)
  assert.equal(tick().audio, 'ok')
  assert.deepEqual(Object.keys(packets[0]), ['id', 'data'])
  assert.equal(packets[0].id, settings.id)
  const pcm = Buffer.from(packets[0].data, 'base64')
  assert.equal(pcm.length, 16384)
  assert.equal(pcm.readInt16LE(0), 16384)
  assert.equal(pcm.readInt16LE(2), -8192)
  assert.equal(media.volume, 0)
  Object.getOwnPropertyDescriptor(Media.prototype, 'playbackRate').set.call(media, 4)
  first(frame)
  assert.equal(packets.length, 1)
  settings.volume = 90
  tick()
  assert.equal(media.playbackRate, 1)
  assert.equal(captures, 1)
  assert.equal(media.volume, .9)
  media.mediaKeys = {}
  assert.equal(tick().audio, 'unavailable')
  first(frame)
  assert.equal(stops, 1)
  assert.equal(packets.length, 1)
  media.mediaKeys = null
  settings.relay = false
  tick()
  settings.relay = true
  tick()
  location.pathname = '/'
  processor.onaudioprocess(frame)
  assert.equal(stops, 2)
  assert.equal(packets.length, 1)
})

function clipFixture() {
  const session = setup()
  const { media, context, settings } = session
  const tracks = [], draws = []
  let time = 0
  settings.volume = 0
  context.performance = { now: () => time }
  const canvas = {
    frame: '/9j/2Q==',
    getContext(type) {
      assert.equal(type, '2d')
      return {
        fillRect(...rect) { assert.deepEqual(rect, [0, 0, 640, 360]) },
        drawImage(...args) { draws.push(args) },
      }
    },
    toDataURL(type) { return 'data:' + type + ';base64,' + this.frame },
  }
  context.document.createElement = name => { assert.equal(name, 'canvas'); return canvas }
  Object.assign(media, {
    currentSrc: 'blob:test', videoWidth: 480, videoHeight: 640,
    captureStream() {
      const track = { stop() { this.stopped = true } }
      tracks.push(track)
      return { getVideoTracks: () => [track], getTracks: () => [track] }
    },
  })
  context.MediaStreamTrackProcessor = class {
    constructor({ track, maxBufferSize }) {
      assert.equal(maxBufferSize, 1)
      this.readable = { getReader: () => ({
        read() { return new Promise(resolve => { track.deliver = resolve }) },
        async cancel() { track.deliver({ done: true }) },
      }) }
    }
  }
  const frame = async (delta = 50) => {
    time += delta
    let closed = false
    tracks.at(-1).deliver({ value: { close() { closed = true } } })
    await new Promise(resolve => setImmediate(resolve))
    assert(closed)
  }
  return { ...session, tracks, draws, canvas, frame }
}

test('clips require explicit opt-in, fit the video only and stop independently of local playback', async () => {
  const { tick, settings, media, tracks, draws, canvas, frame, packets } = clipFixture()
  tick()
  settings.showClip = 'true'
  tick()
  assert.equal(tracks.length, 0)
  settings.showClip = true
  assert.equal(tick().audio, 'off')
  assert.equal(tick().state, 'playing')
  assert.equal(tracks.length, 1)
  assert.equal(media.volume, 0)
  await frame()
  assert.deepEqual([canvas.width, canvas.height], [640, 360])
  assert.deepEqual(draws, [[media, 185, 0, 270, 360]])
  assert.deepEqual({ ...packets[0] }, { id: settings.id, frame: canvas.frame })
  await frame(5)
  assert.equal(draws.length, 1)
  canvas.frame = 'x'.repeat(196609)
  await frame()
  assert.equal(packets.length, 1)
  const pending = frame()
  settings.showClip = false
  assert.equal(tick().state, 'playing')
  await pending
  assert.equal(packets.length, 1)
  assert(tracks[0].stopped)
  settings.showClip = true
  tick()
  assert.equal(tracks.length, 2)
  assert.equal(media.plays, 1)
  settings.command++
  settings.paused = true
  assert.equal(tick().state, 'paused')
  assert(tracks[1].stopped)
})

test('a late frame cannot show an ad, another video, a different order or protected content', async () => {
  for (const change of [
    ({ player }) => { player.ad = true },
    ({ player }) => { player.media = makeMedia() },
    ({ player }) => { player.getVideoData = () => ({ video_id: 'TEST-id_111' }) },
    ({ media }) => { media.currentSrc = 'blob:other' },
    ({ media }) => { media.mediaKeys = {} },
    ({ media }) => { media.dispatchEvent(new Event('encrypted')) },
    ({ media }) => { media.pause() },
    ({ media }) => { media.ended = true },
    ({ location }) => { location.search = '?v=TEST-id_111' },
    ({ settings, tick }) => { settings.id = 'other-id'; tick() },
  ]) {
    const f = clipFixture()
    f.settings.showClip = true
    f.tick()
    const pending = f.frame()
    change(f)
    await pending
    assert(f.tracks[0].stopped, String(change))
    assert.equal(f.packets.length, 0, String(change))
    assert.equal(f.draws.length, 0, String(change))
  }
})

test('denied canvas access and encrypted media leave local playback intact without repeated captures', async () => {
  const { tick, settings, media, tracks, canvas, frame, packets } = clipFixture()
  settings.showClip = true
  canvas.toDataURL = () => { throw Error('SecurityError') }
  tick()
  await frame()
  assert.equal(tick().clip, 'unavailable')
  assert.equal(tick().state, 'playing')
  assert.equal(tracks.length, 1)
  assert(tracks[0].stopped)
  settings.showClip = false
  tick()
  media.currentSrc = 'blob:encrypted'
  media.dispatchEvent(new Event('encrypted'))
  settings.showClip = true
  assert.equal(tick().clip, 'unavailable')
  assert.equal(tracks.length, 1)
  assert.equal(packets.length, 0)
})
