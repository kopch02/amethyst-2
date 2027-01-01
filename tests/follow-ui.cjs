const assert = require('node:assert/strict')

// Use the original test bridge and screenshots, but keep this fixture's profile
// and DA widget flags separate from the chat-window scenario that follows.
module.exports = async function run(p, capture) {
  const app = new URL('/index.html', p.url())
  await p.addInitScript(() => {
    if (location.pathname !== '/index.html' || !location.search.startsWith('?follow-ui=')) return
    const widget = location.search === '?follow-ui=widget'
    document.addEventListener('readystatechange', () => {
      const bridge = window.chrome.webview
      const post = bridge.postMessage
      bridge.postMessage = m => {
        if (m.op !== 'ready' && m.op !== 'save') return post(m)
        calls.push(m)
        if (m.op === 'ready') receive({
          op: 'init', root: 'C:/sample', cat: '', rules: { daWidget: widget },
          data: {
            configured: true, live: true, login: 'sample', readDonation: { dx: true, da: false },
            services: {
              da: { enabled: widget, mode: 3 }, dx: { enabled: true, mode: 3 }, follow: { enabled: true, mode: 3 },
              seven: { enabled: false }, tts: { enabled: false }, spotify: { enabled: false },
            },
          },
        })
      }
    }, { once: true })
  })
  const start = async mode => {
    app.search = '?follow-ui=' + mode
    await p.goto(app.href)
    await p.locator('.feed').waitFor()
  }
  const push = (...messages) => p.evaluate(batch => batch.forEach(m => receive(m)), messages)
  const tab = name => p.locator('.navigation').getByText(name, { exact: true }).click()
  const last = op => p.evaluate(op => calls.findLast(c => c.op === op), op)
  const current = async () => (await last('publish')).overlay.current
  const history = async kind => (await last('publish')).view.history.filter(x => x.kind === kind)
  const skip = () => p.locator('.feed').getByRole('button', { name: 'Пропустить', exact: true }).click()
  const row = name => p.locator('.eventrow').filter({ hasText: name })
  const service = p.locator('[data-service="follow"]')
  const follows = service.getByRole('checkbox', { name: 'Фолловеры Twitch', exact: true })
  const twitch = follow => ({ op: 'connection', key: 'twitch', online: true, text: 'Подключён · sample', follow })
  const follower = {
    op: 'follow', eventId: 'follow-test', login: 'sapphire', name: 'Sapphire', userId: '43',
    followedAt: '2026-12-27T16:00:00Z',
  }
  const saved = await p.evaluate(() => localStorage.settings)
  // The widget may start with a replay requested hours before Amethyst was launched.
  await start('widget')
  await push(twitch('permission'), { op: 'counts', outputs: 1, docks: 0 }, { op: 'daStatus', status: 'online' })
  const startup = { op: 'daWidget', kind: 'follow', eventId: 'stale-follow', name: 'OldFollow' }
  const delivery = (cycle, early) => push(
    { ...startup, phase: 'activity', cycle, startup: early },
    { ...startup, phase: 'clip', cycle, clipRef: cycle, volume: 1, voice: false },
    { ...startup, phase: 'end', cycle })
  await delivery('old-clip', true)
  assert.equal(await current(), null)
  assert.equal((await history('follow')).length, 0)
  assert.equal(await last('daAudio'), undefined)
  await delivery('manual-clip', false)
  await row(startup.name).getByText(/Повтор/).waitFor()
  assert.equal((await last('daAudio')).clipRef, 'manual-clip')
  assert.equal((await history('follow')).length, 1)
  await skip()
  await delivery('next-clip', false)
  await row(startup.name).nth(1).waitFor()
  assert.equal((await last('daAudio')).clipRef, 'next-clip')
  await skip()
  await start('twitch')
  assert.equal((await last('configure')).enabled.follow, true)
  await push(twitch('permission'))
  await tab('Сервисы')
  assert(await follows.isChecked())
  await service.getByText(/Войти в Twitch/).first().waitFor()
  await push(twitch('active'))
  await service.getByText(/Подключён · Twitch/).waitFor()
  await service.getByLabel('Оповещения в OBS').uncheck()
  assert.equal((await last('save')).data.services.follow.mode, 2)
  await tab('Лента')
  await push(follower, follower)
  await row(follower.name).getByText(/Новый фолловер/).waitFor()
  assert.equal(await row(follower.name).count(), 1)
  assert.equal(await current(), null)
  assert.equal((await history('follow')).length, 1)
  await tab('Сервисы')
  await follows.uncheck()
  assert.equal((await last('configure')).enabled.follow, false)
  await tab('Лента')
  await push({ ...follower, eventId: 'disabled', login: 'another', name: 'Another' })
  assert.equal(await row('Another').count(), 0)

  await start('widget')
  assert.equal((await last('configure')).daWidget, true)
  await push(twitch('permission'), { op: 'counts', outputs: 1, docks: 0 },
    { op: 'connection', key: 'dx', online: true, text: 'Принимаем донаты' },
    { op: 'connection', key: 'da', online: true, text: 'Принимаем донаты' }, { op: 'daStatus', status: 'online' })
  const daOption = { name: 'Звук DonationAlerts', exact: true }
  const daService = p.locator('[data-service="da"]').getByRole('checkbox', daOption)
  await tab('Сервисы')
  assert(await daService.isChecked())
  assert(await follows.isChecked())
  await service.getByText(/Через DonationAlerts/).waitFor()
  await daService.scrollIntoViewIfNeeded()
  await capture('follow-da-services')
  await push(twitch('active'))
  await service.getByText(/Подключён · Twitch/).waitFor()
  await tab('Донаты')
  const daHeader = p.getByRole('checkbox', daOption)
  assert(await daHeader.isChecked())
  await capture('da-donations')
  await tab('Лента')

  const donation = { eventId: '7', name: 'sample2', amount: 501, currency: 'RUB', text: 'Привет!' }
  const widget = (phase, clipRef) => ({
    op: 'daWidget', kind: 'donation', phase, ...donation,
    ...(clipRef ? { clipRef, volume: 1, voice: true } : {}),
  })
  async function audio(number, ref) {
    await p.waitForFunction(n => calls.filter(c => c.op === 'daAudio').length >= n, number)
    const items = await p.evaluate(() => calls.filter(c => c.op === 'daAudio'))
    assert.equal(items.length, number)
    const sound = items.at(-1)
    assert.equal(sound.clipRef, ref)
    assert(sound.live && sound.local > 0)
    return sound
  }
  const da = row(donation.name)
  await push({ op: 'donation', key: 'da', ...donation }, widget('activity'),
    { ...widget('clip', 'intro-7'), voice: false, volume: 0.5 })
  const intro = await audio(1, 'intro-7')
  assert(intro.obs > 0 && intro.id === (await current()).id)
  await push(widget('clip', 'voice-7'), widget('end'))
  assert.equal(await p.evaluate(() => calls.filter(c => c.op === 'daAudio').length), 1)
  await push({ op: 'ended', id: intro.id })
  const original = await audio(2, 'voice-7')
  assert(original.obs > intro.obs && original.id !== intro.id)
  assert.equal(await da.count(), 1)
  await push({ op: 'ended', id: original.id })
  await skip()
  await push(widget('activity'), widget('clip', 'voice-7-repeat'), widget('end'))
  const again = await audio(3, 'voice-7-repeat')
  assert(again.obs > 0 && again.id !== original.id)
  assert.equal(await da.count(), 2)
  await da.first().getByText(/Повтор/).waitFor()
  await push({ op: 'ended', id: again.id })
  await skip()

  // Both parts of the original recording are replayed locally, without another OBS entry.
  const before = await history('alert')
  await da.last().getByRole('button', { name: 'Повторить донат' }).click()
  await p.locator('#modal').getByRole('button', { name: 'Только у меня' }).click()
  const localIntro = await audio(4, 'intro-7')
  assert.equal(localIntro.obs, 0)
  await push({ op: 'ended', id: localIntro.id })
  const local = await audio(5, 'voice-7')
  assert.equal(local.obs, 0)
  assert.equal(new Set([intro, original, again, localIntro, local].map(c => c.id)).size, 5)
  assert.equal(await current(), null)
  assert.deepEqual(await history('alert'), before)
  await push({ op: 'ended', id: local.id })
  await skip()

  // The widget and EventSub use separate IDs for a single Twitch follow.
  const widgetFollow = { op: 'daWidget', kind: 'follow', eventId: '43', name: follower.login }
  await push(follower, follower)
  await p.waitForFunction(() => calls.findLast(c => c.op === 'publish').overlay.current?.kind === 'follow')
  const alert = await current()
  assert.match(alert.title, /Sapphire/i)
  assert.equal(alert.text, 'Новый фолловер')
  assert.match(alert.picture, /^data:image\/png;base64,/)
  await push({ ...widgetFollow, phase: 'activity' },
    { ...widgetFollow, phase: 'clip', clipRef: 'follow-43', voice: false, volume: 1 },
    { ...widgetFollow, phase: 'end' })
  const chime = await audio(6, 'follow-43')
  assert(chime.obs > 0 && chime.id === alert.id)
  await p.locator('.feed').getByRole('button', { name: 'Фолловеры', exact: true }).click()
  await capture('follow-feed')
  assert.equal(await da.count(), 0)
  assert.equal(await p.locator('.eventrow').count(), 1)
  assert.equal((await history('follow')).length, 1)
  await push({ op: 'ended', id: chime.id })
  await skip()
  assert.equal(await current(), null)

  // The widget may lead the API too. An unavailable file should leave an actionable warning.
  await p.locator('.feed').getByRole('button', { name: 'Донаты', exact: true }).click()
  const second = { ...donation, eventId: '8', name: 'Лиса' }
  await push({ ...widget('activity'), ...second }, { ...widget('clip', 'voice-8'), ...second },
    { ...widget('end'), ...second }, { op: 'donation', key: 'da', ...second })
  const failed = await audio(7, 'voice-8')
  const error = 'Запись DonationAlerts недоступна'
  await push({ op: 'blocked', id: failed.id, text: error })
  const warning = row(second.name).getByText('Нет звука DonationAlerts', { exact: true })
  assert.equal(await warning.getAttribute('title'), error)
  assert.equal(await row(second.name).count(), 1)
  await skip()
  assert(!(await p.evaluate(() => calls.some(c => c.op === 'voice' ||
    (c.op === 'publish' && /clipRef|voice-7|voice-8|intro-7|follow-43/.test(JSON.stringify(c)))))))

  // Open the same editor from the followers service, without changing either
  // provider's donation thresholds. A local preview must never reach OBS.
  await start('widget')
  await push(twitch('active'), { op: 'counts', outputs: 1, docks: 0 },
    { op: 'connection', key: 'da', online: true, text: 'Принимаем донаты' }, { op: 'daStatus', status: 'online' })
  await tab('Сервисы')
  const button = (parent, name) => parent.getByRole('button', { name, exact: true })
  const editor = p.locator('.az-board')
  const selector = editor.locator('.ar-service')
  const followTab = button(selector, 'Фолловеры')
  const sound = editor.getByLabel('Звук фоллова', { exact: true })
  const rules = async () => (await last('save')).data.rules
  const sounds = () => p.evaluate(() => calls.filter(c => c.op === 'followSound'))
  await button(service, 'Оформление и звук').click()
  await followTab.waitFor()
  assert.equal(await followTab.getAttribute('aria-pressed'), 'true')
  assert.equal(await button(editor, 'Добавить вариант').count(), 0)
  assert.equal(await button(editor, 'Проверить сумму').count(), 0)
  assert.doesNotMatch(await editor.locator('.ar-canvas').innerText(), /₽/)
  assert.equal(await sound.inputValue(), '0')
  await sound.selectOption('1')
  assert.equal((await rules()).follow.audio, 'chime')
  const donationsBefore = (await rules()).lists
  await button(editor, 'Прослушать').click()
  const preview = await last('followSound')
  assert(preview.source === 'chime' && preview.local > 0 && preview.obs === 0)
  assert.equal(await current(), null)
  await push({ op: 'ended', id: preview.id })

  await sound.selectOption('2')
  await button(editor, 'Загрузить звук').click()
  assert(await last('importFollowSound'))
  await push({ op: 'followFile', available: true, imported: true })
  await button(editor, 'Оформление').click()
  await button(editor, 'Планета').click()
  await button(editor, 'Сирень').click()
  await editor.getByLabel('Громкость фоллова', { exact: true }).fill('60')
  await editor.getByLabel('Время на экране', { exact: true }).fill('9')
  await button(editor, 'Текст и вид').click()
  const caption = 'Добро пожаловать!'
  const label = editor.getByLabel('Подпись фоллова', { exact: true })
  await label.fill(caption)
  await label.blur()
  await editor.locator('.ar-canvas').getByText(caption, { exact: true }).waitFor()
  const configured = (await rules()).follow
  assert.equal(configured.audio, 'file')
  assert.equal(configured.art, 6)
  assert.equal(configured.color, '#c6a9ff')
  assert.equal(configured.sound, 60)
  assert.equal(configured.duration, 9)
  assert.equal(configured.caption, caption)
  await button(selector, 'DonationAlerts').click()
  await button(editor, 'Добавить вариант').waitFor()
  await followTab.click()
  await button(editor, 'Оформление').click()
  assert.equal(await sound.inputValue(), '2')
  assert.deepEqual((await rules()).lists, donationsBefore)
  await capture('follow-editor')
  await p.setViewportSize({ width: 840, height: 600 })
  await capture('follow-editor-small')
  await p.setViewportSize({ width: 1130, height: 760 })

  // A separately configured sound should play once. Deliver the widget track
  // AFTER the local file has finished to catch accidental second starts.
  await tab('Лента')
  const viewer = { ...follower, eventId: 'follow-44', userId: '44', login: 'amber', name: 'Amber' }
  const daViewer = { ...widgetFollow, eventId: '44', name: viewer.login }
  const card = row(/amber/i)
  async function filePlay(count, localOnly = false) {
    await p.waitForFunction(n => calls.filter(c => c.op === 'followSound').length >= n, count)
    const plays = await sounds()
    assert.equal(plays.length, count)
    const play = plays.at(-1)
    assert.equal(play.source, 'file')
    assert.equal(play.local, 45)
    assert.equal(play.obs, localOnly ? 0 : 60)
    assert.equal(new Set(plays.map(c => c.id)).size, count)
    return play
  }
  await push(viewer, viewer)
  const custom = await filePlay(2)
  const shown = await current()
  assert.equal(shown.kind, 'follow')
  assert.equal(shown.title, viewer.name)
  assert.equal(shown.text, caption)
  assert.equal(shown.rule.color, configured.color)
  assert.equal(shown.rule.duration, configured.duration)
  assert.match(shown.picture, /^data:image\/png;base64,/)
  assert.notEqual(shown.picture, alert.picture)
  await push({ op: 'ended', id: custom.id })
  const fromWidget = () => push({ ...daViewer, phase: 'activity' },
    { ...daViewer, phase: 'clip', clipRef: 'follow-44-da', voice: false, volume: 1 },
    { ...daViewer, phase: 'end' })
  await fromWidget()
  assert.equal(await card.count(), 1)
  assert.equal((await sounds()).length, 2)
  assert.equal((await current()).id, shown.id)
  await skip()
  assert.equal(await current(), null)

  // A new activity for the same widget ID after 'end' is a deliberate repeat.
  await fromWidget()
  const repeated = await filePlay(3)
  const repeatedCard = await current()
  assert.notEqual(repeatedCard.id, shown.id)
  assert.equal(repeatedCard.picture, shown.picture)
  assert.equal(await card.count(), 2)
  await card.first().getByText(/Повтор/).waitFor()
  await push({ op: 'ended', id: repeated.id })
  await skip()

  const publicBefore = await history('follow')
  const repeatFollow = () => button(card.last(), 'Повторить фоллов').click()
  const modal = p.locator('#modal')
  await repeatFollow()
  await capture('follow-replay')
  await button(modal, 'Только у меня').click()
  const personal = await filePlay(4, true)
  assert.equal(await current(), null)
  assert.deepEqual(await history('follow'), publicBefore)
  await push({ op: 'ended', id: personal.id })
  await skip()
  await repeatFollow()
  await button(modal, 'Повторить в OBS').click()
  const broadcast = await filePlay(5)
  assert.equal((await current()).text, caption)
  assert.equal((await current()).picture, shown.picture)
  assert.equal((await history('follow')).length, publicBefore.length + 1)
  await push({ op: 'ended', id: broadcast.id })
  await skip()
  assert(!(await p.evaluate(() => calls.some(c => c.op === 'daAudio' || c.op === 'voice' ||
    (c.op === 'publish' && JSON.stringify(c).includes('follow-44-da'))))))

  await tab('Донаты')
  await followTab.click()
  await sound.selectOption('3')
  assert.equal((await rules()).follow.audio, 'off')
  await daHeader.uncheck()
  assert.equal((await last('configure')).daWidget, false)
  await tab('Сервисы')
  assert(!(await daService.isChecked()))
  assert.equal(await p.evaluate(() => localStorage.settings), saved)
  console.log('OK Twitch follower editor, permissions, modes, picture, audio, deduplication and DA, local and OBS repeats')
}
