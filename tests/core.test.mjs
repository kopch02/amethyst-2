import test from 'node:test'
import assert from 'node:assert/strict'
import { Plays, profile, Emotes, active, planSources, pick, visible } from '../app/ui/core.mjs'
import { trackLook, trackSnapshot } from '../app/ui/track-look.mjs'
test('random voice pools default to old and persist separately from a manual voice', () => {
  for (const voicePool of [undefined, 'other', null, 1, ['all']])
    assert.equal(profile({ voicePool }).voicePool, 'old')
  for (const voicePool of ['old', 'new', 'all']) {
    const saved = profile(JSON.parse(JSON.stringify(profile({ voicePool, voice: 'Ли (локально)' }))))
    assert.equal(saved.voicePool, voicePool)
    assert.equal(saved.voice, 'Ли (локально)')
  }
})
test('local speech defaults to CPU and preserves both CPU modes and CUDA', () => {
  assert.equal(profile({}).voiceDevice, 'cpu')
  assert.equal(profile({ voiceDevice: 'other' }).voiceDevice, 'cpu')
  for (const voiceDevice of ['cpu', 'cpu_fast', 'cuda'])
    assert.equal(profile(JSON.parse(JSON.stringify(profile({ voiceDevice })))).voiceDevice, voiceDevice)
  assert.equal(profile({ voice: 'Геральт (сервер)' }).voice, 'Геральт (локально)')
  assert.equal(profile({ voice: 'Осёл (сервер)' }).voice, 'Осёл (локально)')
  assert.equal(profile({ voice: 'Осёл (тест)' }).voice, 'Осёл (тест)')
})
test('OBS clips preserve the existing default and stay independent of watch playback', () => {
  for (const watchFirst of [true, false]) {
    assert.equal(profile({ watchFirst }).obsClip, 'auto')
    for (const obsClip of ['on', 'off', 'auto']) {
      const saved = profile(JSON.parse(JSON.stringify(profile({ watchFirst, obsClip }))))
      assert.equal(saved.obsClip, obsClip)
      assert.equal(saved.watchFirst, watchFirst)
    }
  }
  assert.equal(profile({ obsClip: 'unknown' }).obsClip, 'auto')
})
test('track appearance: migrate missing settings, preserve other looks, publish only display fields', () => {
  const saved = profile({ looks: { dock: { font: 18 }, overlay: { limit: 3 } } })
  const original = trackLook(saved.looks.track)
  assert(original.cover && original.progress && original.artist && original.source && original.requester)
  saved.looks.track = trackLook({
    size: 200, opacity: -1, radius: 32.7, text: 'url(file:)', accent: '#fde890', progress: false,
    blur: 'yes', other: 'ignored',
  })
  const restored = profile(JSON.parse(JSON.stringify(saved))).looks
  assert.deepEqual(restored.track, {
    ...original, size: 120, opacity: 0, radius: 32, accent: '#fde890', progress: false,
  })
  assert.equal(restored.dock.font, 18)
  assert.equal(restored.overlay.limit, 3)
  assert.deepEqual(trackLook({ size: NaN, background: null, cover: 0 }), original)
})
test('track feed excludes hidden metadata and clears while idle', () => {
  const track = {
    source: 'YouTube', artist: 'Band', title: 'Track', by: 'Viewer', cover: 'art',
    elapsed: 900, duration: 123000, at: 123, paused: false, other: 'ignored',
  }
  const look = trackLook({ requester: false, cover: false, artist: false, progress: false, source: false })
  assert.equal(trackSnapshot(null, look), null)
  assert.deepEqual(trackSnapshot(track, look), { title: 'Track', paused: false, look })
  assert.equal(trackSnapshot(track, { ...look, blur: true }).cover, 'art')
  assert.equal(trackSnapshot(track, { ...look, blur: true, opacity: 0 }).cover, undefined)
  assert.equal(trackSnapshot(track).by, 'Viewer')
})
test('DA/DX: network redelivery, explicit repeat, different providers, late skip', () => {
  const q = new Plays()
  const a = { provider: 'da', eventId: '44' },
    b = { provider: 'dx', eventId: '44' }
  const first = q.add(a)
  assert.equal(q.add(a), null)
  const second = q.add(b)
  const replay = q.add(a, { repeat: true })
  assert.notEqual(first.id, replay.id)
  assert(q.finish(first.id))
  assert(!q.finish(first.id))
  assert.equal(q.current.id, second.id)
  q.disable('da')
  assert.equal(q.current.id, second.id)
  assert.equal(q.queue.length, 0)
  assert.equal(replay.state, 'Отменено')
})
test('disable active service cancels its own events only', () => {
  const q = new Plays()
  q.add({ provider: 'da', eventId: 'a' })
  q.add({ provider: 'da', eventId: 'b' })
  const dx = q.add({ provider: 'dx', eventId: 'c' })
  q.disable('da')
  assert.equal(q.current, dx)
})
test('exact, threshold, fallback in kopecks', () => {
  const a = [
    { type: 0, amount: 0 },
    { type: 1, amount: 10000 },
    { type: 2, amount: 50000 },
    { type: 1, amount: 100000 },
  ]
  assert.deepEqual(
    [9900, 10000, 49999, 50000, 50001, 100000].map((n) => a.indexOf(pick(a, n))),
    [0, 1, 1, 2, 1, 3],
  )
})
test('OBS dry run: explicit tracks, direct widgets, duplicate and second run', () => {
  const p = profile()
  p.services.da = { enabled: true, mode: 1 }
  assert(!active(p, 'da'))
  p.services.music.enabled = true
  let plan = planSources(p)
  assert.equal(plan.find((k) => k.key === 'music').mask, 1)
  assert.equal(plan.find((k) => k.key === 'tts').mask, 3)
  assert(!plan.some((k) => k.key === 'alert'))
  p.services.dx.enabled = true
  plan = planSources(p)
  assert(plan.some((k) => k.key === 'alert'))
  assert(planSources(p, plan).every((k) => k.action === 'keep'))
  const changed = planSources(p, [...plan, plan[0]])
  assert.equal(changed[0].action, 'conflict')
  p.levels.tts[2] = 1
  assert.equal(planSources(p, plan).find((k) => k.key === 'tts').action, 'review')
})
test('fresh instances do not share service state or levels', () => {
  const x = profile(),
    y = profile()
  x.services.cat.enabled = true
  x.levels.tts[0] = 0
  assert(!y.services.cat.enabled)
  assert.equal(y.levels.tts[0], 80)
  assert.equal(profile(JSON.parse(JSON.stringify(x))).levels.tts[0], 0)
})
test('BongoCat stays optional and defaults to autostart unless explicitly disabled', () => {
  const fresh = profile()
  assert.equal(active(fresh, 'cat'), false)
  assert.equal(fresh.services.cat.auto, true)
  assert.equal(fresh.services.seven.auto, true)
  assert.equal(fresh.services.music.auto, false)
  const existing = profile({ services: { cat: { enabled: true } } })
  assert.equal(active(existing, 'cat'), true)
  assert.equal(existing.services.cat.auto, true)
  for (const enabled of [false, true]) {
    const saved = profile({ services: { cat: { enabled, auto: false } } })
    const restored = profile(JSON.parse(JSON.stringify(saved)))
    assert.equal(active(restored, 'cat'), enabled)
    assert.equal(restored.services.cat.auto, false)
  }
})
test('7TV add, rename, delete, ignore foreign set', () => {
  const sets = new Emotes(),
    id = '1'.repeat(26),
    a = { name: 'cat', id: '2'.repeat(26) },
    b = { ...a, name: 'wave' }
  sets.snapshot({ id, emotes: [] })
  const delta = (key, value, old_value, owner = id) =>
    sets.delta({
      type: 'emote_set.update',
      body: { id: owner, [key]: [{ key: 'emotes', value, old_value }] },
    })
  assert(delta('pushed', a))
  assert.equal(sets.merged().cat, a.id)
  assert(!delta('pulled', a, null, 'other'))
  assert(delta('updated', b, a))
  assert.deepEqual(sets.merged(), { wave: b.id })
  assert(delta('pulled', null, b))
  assert.deepEqual(sets.merged(), {})
})
test('overlay filters do not touch working chat or regular streamer messages', () => {
  const rows = ['replies', 'commands', 'bots', 'normal'].map((kind) => ({ kind, name: 'same' }))
  assert.deepEqual(visible(rows, { replies: true, commands: true, bots: true }), [rows[3]])
  assert.equal(rows.length, 4)
})
import { videoId, classify, rewardKey, Recent, chatRows } from '../app/ui/events.mjs'
test('wizard defaults and saved opt-outs', () => {
  for (const key of ['seven', 'spotify', 'music']) {
    assert.equal(active(profile(), key), true)
    assert.equal(active(profile({ services: { [key]: { enabled: false } } }), key), false)
  }
  for (const key of ['da', 'dx']) assert.equal(active(profile(), key), false)
})
test('pet server commands, owner replies and bot filters', () => {
  for (const text of ['!накорми', '!питомцы', 'погладить @abc', '!XP', '!Поиграть @cat'])
    assert.equal(classify({ text }), 'commands')
  assert.equal(classify({ login: 'owner', text: 'Личный кабинет питомца: example' }, 'owner'), 'replies')
  assert.equal(classify({ login: 'owner', text: 'мой питомец' }, 'owner'), 'normal')
  assert.equal(classify({ login: 'chatbot' }, 'owner', ['chatbot']), 'bots')
  assert.equal(classify({ text: 'играть буду вечером' }), 'normal')
})
test('route only enabled channel rewards and accept provider IDs once', () => {
  const rules = { tts: 'Озвучка', musicId: 'order-id', music: 'музыка' }
  assert.equal(
    rewardKey({ title: 'ОЗВУЧКА' }, rules, () => true),
    'tts',
  )
  assert.equal(
    rewardKey({ title: 'новое', rewardId: 'order-id' }, rules, () => true),
    'music',
  )
  assert.equal(
    rewardKey({ title: 'музыка', rewardId: 'other' }, rules, () => true),
    '',
  )
  assert.equal(
    rewardKey({ title: 'озвучка' }, rules, () => false),
    '',
  )
  const seen = new Recent()
  assert(seen.accept({ op: 'donation', eventId: '10', key: 'da' }))
  assert(!seen.accept({ op: 'donation', eventId: '10', key: 'da' }))
  assert(seen.accept({ op: 'donation', eventId: '10', key: 'dx' }))
})
test('private chat joins a reward in both arrival orders, preserving chronology and chat details', () => {
  const shared = { userId: '23', rewardId: 'music', text: 'song Kappa' }
  const reward = { ...shared, login: 'user', name: 'user', reward: { title: 'Музыка', cost: 500 } }
  const message = {
    ...shared, login: 'user', name: 'User', badges: ['badge'], color: '#0099ff', twitch: { Kappa: '25' },
  }
  const middle = { name: 'Bird', text: 'Hi', at: 9000, seq: 2 }
  for (const [first, second] of [[message, reward], [reward, message]]) {
    const rows = [
      { ...first, seq: 1, at: 1000, time: '13:15' }, middle,
      { ...second, seq: 3, at: 31000, time: '13:16' },
    ]
    const original = structuredClone(rows)
    assert.deepEqual(chatRows(rows), [
      { ...message, reward: reward.reward, seq: 1, at: 1000, time: '13:15' }, middle,
    ])
    assert.deepEqual(rows, original)
  }
})
test('chat keeps unmatched rewards, unmarked messages, different viewers, different input and late events', () => {
  const msg = { rewardId: 'tts', name: 'Sky', login: 'sky', userId: '4', at: 5000, text: 'hello' }
  const reward = { ...msg, reward: { title: 'Озвучка', cost: 1 } }
  for (const changes of [
    { rewardId: '' }, { rewardId: 'audio' }, { userId: '5' }, { text: 'another' }, { at: 35001 },
    { at: undefined }, { userId: '', login: '' }, { login: 'other', userId: '' },
  ]) {
    const rows = [reward, { ...msg, ...changes }]
    assert.deepEqual(chatRows(rows), rows)
  }
  assert.deepEqual(chatRows([reward]), [reward])
  assert.deepEqual(chatRows([msg]), [msg])
})
test('chat matches each repeated reward once and only fills missing input for an unambiguous pair', () => {
  const msg = { rewardId: 'tts', login: 'fox', at: 2000, text: 'one' }
  const other = { ...msg, text: 'two' }
  const reward = { ...msg, login: 'Fox', userId: '2', reward: { title: 'Прочитать' } }
  const empty = { ...reward, text: '' }
  const ambiguous = [msg, other, empty]
  assert.deepEqual(chatRows(ambiguous), ambiguous)
  const result = chatRows([empty, reward, msg, other])
  assert.deepEqual(result.map((row) => row.text), ['two', 'one'])
  assert(result.every((row) => row.reward && row.userId === '2'))
  const repeated = chatRows([reward, { ...reward }, msg, { ...msg }, { ...msg }])
  assert.deepEqual(repeated.map((row) => !!row.reward), [true, true, false])
  assert.equal(chatRows([reward, { ...msg, text: '' }])[0].text, 'one')
})
test('YouTube orders never navigate to user-provided hosts', () => {
  assert.equal(videoId('abc https://youtu.be/TEST-id_000?x=3'), 'TEST-id_000')
  assert.equal(videoId('https://youtu.be/_bo_N67AtwU?is=discard'), '_bo_N67AtwU')
  assert.equal(videoId('https://youtube.com/watch?v=TEST-id_000'), 'TEST-id_000')
  for (const v of [
    'https://youtube.com.invalid/watch?v=TEST-id_000',
    'https://youtube.com@evil.com/watch?v=TEST-id_000',
    'javascript:alert(1)',
    'https://youtube.com/watch?v=bad',
  ])
    assert.equal(videoId(v), '')
})
