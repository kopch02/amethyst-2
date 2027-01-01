import test from 'node:test'
import assert from 'node:assert/strict'
import { AlertEvents } from '../app/ui/alert-events.mjs'
import { profile } from '../app/ui/core.mjs'

test('existing settings select native DA audio unless local speech was explicitly on', () => {
  const saved = profile({ readDonation: { dx: true, da: false } })
  assert(saved.daWidget && saved.readDonation.dx && saved.services.follow.enabled)
  assert(!profile({ readDonation: { da: true } }).daWidget)
  saved.daWidget = false
  saved.services.follow.enabled = false
  assert(!profile(saved).daWidget && !profile(saved).services.follow.enabled)
})

test('join DA and Twitch by display name or login, in either order, once per follow', () => {
  const twitch = { op: 'follow', eventId: 'original', name: 'Лиса', login: 'fox' }
  for (const name of ['Лиса', 'FOX']) {
    const widget = { phase: 'activity', kind: 'follow', eventId: '9', name }
    for (const order of [[twitch, widget], [widget, twitch]]) {
      const pairs = new AlertEvents()
      const a = pairs.receive(order[0], 0)
      const b = pairs.receive(order[1], 500)
      assert(a.fresh && !b.fresh && a.record === b.record)
      assert(pairs.receive({ ...twitch, eventId: 'new-follow' }, 1000).fresh)
    }
    const expired = new AlertEvents()
    expired.receive(twitch, 0)
    assert(expired.receive(widget, 121000).fresh)
  }
})

test('late clips survive API delivery and never attach to a different alert or replay', () => {
  const pairs = new AlertEvents()
  const a = { phase: 'activity', kind: 'donation', eventId: '15', name: 'fox' }
  const original = pairs.receive(a).record
  const different = pairs.receive({ ...a, kind: 'follow' }).record
  pairs.receive({ ...a, phase: 'clip', clipRef: 'intro' })
  pairs.receive({ ...a, phase: 'end' })
  const replay = pairs.receive(a)
  assert(replay.repeat && replay.fresh)
  pairs.receive({ ...a, phase: 'clip', clipRef: 'voice' })
  assert(!pairs.receive({ eventId: '15', op: 'donation' }).fresh)
  assert.equal(different.clips.length, 0)
  assert.deepEqual(original.clips.map(c => c.clipRef), ['intro'])
  assert.deepEqual(replay.record.clips.map(c => c.clipRef), ['voice'])
})

test('DA startup backlog stays silent until a matching live delivery, regardless of order', () => {
  for (const kind of ['donation', 'follow']) {
    const widget = { phase: 'activity', eventId: '51', cycle: 'a', startup: true, kind, name: 'Sapphire' }
    const live = { op: kind, eventId: kind === 'follow' ? 'twitch-42' : '51', name: 'sapphire' }
    const pairs = new AlertEvents()
    const early = pairs.receive(widget)
    assert(!early.fresh)
    assert(!pairs.receive({ ...widget, phase: 'clip', clipRef: 'intro' }).fresh)
    const matched = pairs.receive(live)
    assert(matched.fresh && !matched.repeat && matched.record === early.record)
    assert.equal(matched.record.clips[0].clipRef, 'intro')
    assert(!pairs.receive(live).fresh)
    const first = new AlertEvents()
    const actual = first.receive(live)
    const joined = first.receive(widget)
    assert(actual.fresh && !joined.fresh && joined.record === actual.record)
  }
})

test('new DA presentation of the same follow works after a stale startup event or missing end', () => {
  const pairs = new AlertEvents()
  const activity = { kind: 'follow', eventId: '10', name: 'Lime', phase: 'activity' }
  const old = { ...activity, cycle: 'old', startup: true }
  assert(!pairs.receive(old).fresh)
  const live = { ...activity, cycle: 'new' }
  const repeat = pairs.receive(live)
  assert(repeat.fresh && repeat.repeat)
  assert(!pairs.receive(live).fresh)
  pairs.receive({ ...old, phase: 'clip', clipRef: 'stale' })
  pairs.receive({ ...old, phase: 'end' })
  assert(!repeat.record.ended && !repeat.record.clips.length)
  pairs.receive({ ...live, phase: 'clip', clipRef: 'fresh' })
  pairs.receive({ ...live, phase: 'end' })
  assert.deepEqual(repeat.record.clips.map(c => c.clipRef), ['fresh'])
  const twice = pairs.receive({ ...activity, cycle: 'another' })
  assert(twice.fresh && twice.repeat && twice.record !== repeat.record)
})
