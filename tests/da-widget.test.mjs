import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { webcrypto } from 'node:crypto'
import vm from 'node:vm'
import { setTimeout as wait } from 'node:timers/promises'

const script = readFileSync(new URL('../app/DonationAlertsWidget.js', import.meta.url), 'utf8')
const origin = 'https://www.donationalerts.com'
const sound = 'https://cdn.donationalerts.com/audio/bell.mp3'
const donation = () => ({
  id: 101, alert_type: 1, username: ' Зритель ', amount: '150,50', currency: 'rub',
  message: 'Спасибо!', message_type: 'text', privateField: 'not-for-desktop',
})

function fixture({ address = origin + '/widget/alerts', frame = false } = {}) {
  const packets = [], reads = []
  let now = Date.now()
  let poll
  const page = {
    chrome: { webview: { postMessage: value => packets.push(structuredClone(value)) } },
    available_alert_types_map: { 1: 'donation', 2: 'twitch_follow', 3: 'twitch_subscription' },
  }
  page.top = frame ? {} : page
  class Media {
    volume = 0.6
    playbackRate = 1.25
    play() { return this.fail ? Promise.reject(new Error('play failed')) : Promise.resolve('played') }
  }
  class Audio extends Media {}
  class FileReader {
    async readAsDataURL(blob) {
      this.result = 'data:' + blob.type + ';base64,' + Buffer.from(await blob.arrayBuffer()).toString('base64')
      this.onload()
    }
  }
  const play = (src, options) => Object.assign(new Audio(), { src }, options).play()
  vm.runInNewContext(script, {
    window: page, location: new URL(address), document: { querySelector: () => null },
    Date: { now: () => now, parse: Date.parse },
    URL, HTMLMediaElement: Media, HTMLAudioElement: Audio, FileReader, crypto: webcrypto,
    setInterval: callback => { poll = callback }, setTimeout, clearTimeout,
    fetch: async src => {
      reads.push(src)
      if (src.endsWith('oversize')) return { blob: () => ({ size: 8 * 1024 * 1024 + 1 }) }
      return { blob: () => new Blob([Uint8Array.of(1, 2, 3)], { type: 'audio/wav' }) }
    },
  })
  return {
    page, packets, reads, play, poll: () => poll?.(), advance(ms) { now += ms },
    begin(raw) { page.is_alerting = true; page.current_alert = raw; poll?.() },
    end() { page.is_alerting = false; poll?.() },
    async completed(count = 1) {
      for (let i = 0; i < 100 && packets.filter(x => x.op === 'end').length < count; i++) await wait(5)
      assert.equal(packets.filter(x => x.op === 'end').length, count)
    },
  }
}

test('DA widget emits activity, sound and one voice in order, and accepts an explicit rerun', async () => {
  const f = fixture()
  f.begin(donation())
  f.poll()
  assert.equal(await f.play(sound), 'played')
  await f.play(sound)
  await f.play('blob:' + origin + '/one')
  await f.play('blob:' + origin + '/duplicate')
  f.end()
  f.begin(donation())
  await f.play(sound)
  f.end()
  await f.completed(2)
  assert.deepEqual(f.packets.map(x => x.op), ['ready', 'activity', 'clip', 'clip', 'end', 'activity', 'clip', 'end'])
  const info = { eventId: '101', kind: 'donation', name: 'Зритель', amount: 150.5, currency: 'RUB', text: 'Спасибо!' }
  assert.deepEqual(f.packets[1], { op: 'activity', ...info, startup: true })
  assert.equal(f.packets[5].startup, false)
  const track = { op: 'clip', ...info, volume: .6, rate: 1.25 }
  assert.deepEqual(f.packets[2], { ...track, source: sound, voice: false })
  assert.deepEqual(f.packets[3], { ...track, source: 'data:audio/wav;base64,AQID', voice: true })
  assert.deepEqual(f.packets[6], f.packets[2])
  assert(!JSON.stringify(f.packets).includes('not-for-desktop'))
})

test('DA widget preserves the alert ID for long speech and hides the recorded message URL from text', async () => {
  const f = fixture()
  const recording = 'https://www.donationalerts.com/recording.wav'
  let args
  f.page.playTts = (...input) => { args = input; return f.play(recording) }
  f.begin({ ...donation(), message_type: 'audio', message: recording })
  await f.page.playTts(true)
  assert.deepEqual(args, [true, undefined, 101, 1])
  f.page.is_speaking = true
  f.end()
  await wait(5)
  assert.equal(f.packets.at(-1).op, 'clip')
  assert(f.packets.at(-1).voice)
  assert(f.packets.slice(1).every(p => p.text === ''))
  f.page.is_speaking = false
  f.poll()
  await f.completed()
})

test('DA widget forwards a follow with no amount and excludes unrelated activity', async () => {
  const f = fixture()
  f.begin({ id: 22, alert_type: 3, username: 'sub', amount: 5, currency: 'USD' })
  f.begin({ id: 23, alert_type: 2, username: 'follower' })
  await f.play(sound)
  f.end()
  await f.completed()
  assert.deepEqual(f.packets.map(x => x.op), ['ready', 'activity', 'clip', 'end'])
  assert.deepEqual(f.packets[1], {
    op: 'activity', eventId: '23', kind: 'follow', name: 'follower', amount: 0, currency: '', text: '', startup: true,
  })
  assert.equal(f.packets[2].kind, 'follow')
})

test('DA ignores unsafe sources, oversized blobs, muted and failed tracks and still relays the next clip', async () => {
  const f = fixture()
  f.begin(donation())
  for (const url of [
    'http://www.donationalerts.com/x', 'https://donationalerts.com.invalid/x', 'https://other.invalid/x',
    'https://x@www.donationalerts.com/x', origin + ':8888/x', origin + '/widget/alerts?token=sample',
    origin + '/api/v1/foo', 'blob:https://other.invalid/audio', 'data:text/html;base64,QQ==',
    'blob:' + origin + '/oversize',
  ]) await f.play(url)
  await f.play(sound, { muted: true })
  await f.play(sound, { volume: 0 })
  await assert.rejects(f.play(sound + '?bad', { fail: true }))
  await f.play(sound, { playbackRate: 10 })
  f.end()
  await f.completed()
  assert.deepEqual(f.reads, ['blob:' + origin + '/oversize'])
  assert.deepEqual(f.packets.map(x => x.op), ['ready', 'activity', 'clip', 'end'])
  assert.equal(f.packets[2].rate, 4)
})

test('DA filters the first queued alert at startup but not a fresh follow or later replay', async () => {
  const f = fixture()
  const old = { id: 57, alert_type: 2, username: 'test', created_at: '2021-08-03T11:24:52Z' }
  f.begin(old)
  f.end()
  f.begin({ ...old })
  f.end()
  f.begin({ ...old, id: 58, created_at: new Date().toISOString() })
  f.end()
  f.advance(5000)
  f.begin({ ...old, id: 59 })
  f.end()
  await f.completed(4)
  assert.deepEqual(f.packets.filter(m => m.op === 'activity').map(m => m.startup), [true, false, false, false])
})

test('DA ignores frames and untrusted pages', async () => {
  for (const settings of [{ frame: true }, { address: 'https://other.invalid/widget/alerts' }, { address: origin + '/other' }]) {
    const f = fixture(settings)
    f.begin(donation())
    await f.play(sound)
    f.end()
    assert.deepEqual(f.packets, [])
  }
})
