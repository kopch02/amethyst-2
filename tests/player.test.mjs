import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const script = readFileSync(new URL('../app/ui/player.js', import.meta.url), 'utf8')
const bytes = Buffer.alloc(2400 * 2)
;[-32768, -1, 0, 1, 32767].forEach((value, i) => bytes.writeInt16LE(value, i * 2))
const pcm = bytes.toString('base64')

function player() {
  let socket
  const clips = [], nodes = [], gains = []
  const clock = { currentTime: 1, state: 'suspended' }
  class WebSocket { constructor() { socket = this } }
  class Audio {
    constructor(url) { this.url = url; clips.push(this) }
    play() { this.playing = true; return Promise.resolve() }
    pause() { this.playing = false }
    removeAttribute() {}
    load() {}
  }
  class Node {
    connect(output) { this.output = output }
    disconnect() { this.output = null }
    start(time) { this.time = time }
    stop() { this.stopped = true }
  }
  class AudioContext {
    destination = {}
    get currentTime() { return clock.currentTime }
    get state() { return clock.state }
    async resume() { clock.state = 'running' }
    async suspend() { clock.state = 'suspended' }
    createGain() {
      const gain = Object.assign(new Node(), { gain: { value: 1 } })
      gains.push(gain)
      return gain
    }
    createBuffer(channels, length, sampleRate) {
      const samples = new Float32Array(length)
      return { channels, sampleRate, length, duration: length / sampleRate, getChannelData: () => samples }
    }
    createBufferSource() {
      const source = new Node()
      nodes.push(source)
      return source
    }
  }
  vm.runInNewContext(script, { Audio, AudioContext, WebSocket, atob, location: { host: 'test' }, setTimeout() {} })
  const send = (op, id, fields) => socket.onmessage({ data: JSON.stringify({ op, id, ...fields }) })
  return { send, clock, nodes, gains, clips, close: () => socket.onclose() }
}

test('PCM16 is scheduled contiguously, with one short lead-in and no cut at pcmEnd', () => {
  const { send, clock, nodes, gains } = player()
  send('pcmStart', 'voice', { volume: 60 })
  send('pcm', 'voice', { pcm })
  clock.currentTime += 0.02
  send('pcm', 'voice', { pcm })
  send('pcmEnd', 'voice')
  send('pcm', 'voice', { pcm })
  assert.equal(nodes.length, 2)
  const [a, b] = nodes
  assert.equal(a.buffer.channels, 1)
  assert.equal(a.buffer.sampleRate, 24000)
  assert.deepEqual([...a.buffer.getChannelData(0).slice(0, 5)], [-1, -1/32768, 0, 1/32768, 32767/32768])
  assert.ok(a.time >= 1.025 && a.time <= 1.040)
  assert.ok(Math.abs(b.time - a.time - 0.1) < 1e-8)
  assert.equal(a.output, gains[0])
  assert.equal(b.output, gains[0])
  assert.equal(gains[0].gain.value, 0.6)
  send('levels', null, { obs: 15 })
  assert.equal(gains[0].gain.value, 0.15)
  a.onended()
  assert.ok(!b.stopped && gains[0].output)
  b.onended()
  assert.equal(gains[0].output, null)
  assert.equal(clock.state, 'suspended')
})

test('stop, source replacement and socket loss cancel queued speech but preserve independent scores until close', () => {
  const { send, clips, nodes, close } = player()
  send('play', 'clip', { url: 'clip', volume: 80 })
  send('scoreSound', 'cue', { url: 'cue', volume: 30 })
  send('pcmStart', 'a', { volume: 20 })
  assert.equal(clips[0].playing, false)
  send('pcm', 'a', { pcm })
  send('pcmStart', 'b', { volume: 60 })
  send('pcm', 'a', { pcm })
  send('pcmEnd', 'a')
  send('pcm', 'b', { pcm })
  assert.equal(nodes.length, 2)
  assert.equal(nodes[0].stopped, true)
  send('play', 'next', { url: 'next', volume: 60 })
  assert.equal(nodes[1].stopped, true)
  assert.equal(clips[2].playing, true)
  send('pcmStart', 'c', { volume: 70 })
  send('pcm', 'c', { pcm })
  send('pcm', 'c', { pcm })
  send('stop')
  send('pcm', 'c', { pcm })
  assert.equal(nodes.length, 4)
  assert.ok(nodes.every(n => n.stopped))
  assert.equal(clips[1].playing, true)
  send('pcmStart', 'd', { volume: 60 })
  send('pcm', 'd', { pcm })
  close()
  assert.equal(nodes[4].stopped, true)
  assert.equal(clips[1].playing, false)
})

test('a late chunk restarts near current audio time and bad packets do not break playback', () => {
  const { send, nodes, clock } = player()
  send('pcmStart', 'a', { volume: 50 })
  send('pcm', 'a', { pcm })
  nodes[0].onended()
  clock.currentTime = 3
  send('pcm', 'a', { pcm: '!' })
  send('pcm', 'a', { pcm: 'AA==' })
  send('pcm', 'a', { pcm })
  assert.equal(nodes.length, 2)
  assert.ok(nodes[1].time >= 3 && nodes[1].time <= 3.04)
  nodes[1].onended()
  send('pcmEnd', 'a')
  assert.equal(clock.state, 'suspended')
})
