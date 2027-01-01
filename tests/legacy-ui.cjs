const assert = require('node:assert/strict')

// Only the synthetic profile and fake desktop bridge from ui.cjs are used.
module.exports = async function legacyUI(p, base, capture) {
  const profile = {
    configured: false, live: false, login: 'example',
    migration: ['Канал и оформление чата Twitch', 'Настройки музыкальных заказов', 'Заказов в очереди · 1'],
    legacyOrders: [{ by: 'Лиса', video: 'TEST-id_002', title: 'Вечерний трек', artist: 'Группа', manual: true }],
    legacySeen: ['previous-order'],
    levels: { music: [42, 55, 1] },
    services: { cat: { enabled: false }, seven: { auto: false }, music: { enabled: true } },
  }
  const button = name => p.getByRole('button', { name, exact: true })
  const report = p.locator('.legacy-report')
  const open = button('Открыть с этими настройками')
  const desktop = { width: 1130, height: 760 }
  const checkOffline = async () => {
    assert.deepEqual(await p.evaluate(() => calls.filter(m =>
      m.op === 'authorize' || m.op === 'startCat' || (m.op === 'configure' && m.live) ||
      (m.op === 'video' && ['watch', 'start', 'clip', 'resume'].includes(m.action)) ||
      (m.op === 'spotify' && ['play', 'resume'].includes(m.action)) ||
      (m.op === 'save' && m.data.live)).map(m => m.op)), [])
    assert.equal(await p.locator('.video-box iframe').count(), 0)
  }
  const checkMusic = async () => {
    await button('Музыка').first().click()
    const music = p.locator('.music-page.open')
    await music.getByRole('button', { name: 'Продолжить очередь', exact: true }).waitFor()
    assert.match(await music.locator('.music-waiting').innerText(), /Из старой панели · 1/)
    assert.equal(await music.getByLabel('YouTube · У меня').inputValue(), '42')
    assert.equal(await music.getByLabel('YouTube · В OBS').inputValue(), '55')
    const saved = await p.evaluate(() => JSON.parse(localStorage.settings))
    assert.equal(saved.login, profile.login)
    assert.equal(saved.configured, true)
    assert.equal(saved.live, false)
    assert.deepEqual(saved.migration, [])
    assert.deepEqual(saved.legacyOrders, profile.legacyOrders)
    assert.deepEqual(saved.levels.music, profile.levels.music)
    for (const list of saved.rules.lists) {
      assert.equal(list[1].amount, 12345)
      assert.equal(list[1].currency, 'RUB')
      assert(list[1].art >= 8)
    }
    assert(!JSON.stringify(saved).includes('base64'))
    await checkOffline()
  }

  await p.evaluate(data => {
    localStorage.settings = JSON.stringify(data)
    sessionStorage.legacyAlerts = JSON.stringify({
      style: 'arcade',
      rules: [{ file: 'b'.repeat(64) + '.gif', amount: 12345, type: 2, duration: 7 }],
    })
  }, profile)
  await p.setViewportSize(desktop)
  await p.goto(base + '/index.html')
  await open.waitFor()
  assert.equal(await p.evaluate(() => calls.filter(c => c.op === 'legacyAlertImage').length), 1)
  assert.equal(await p.getByLabel('Логин Twitch').inputValue(), profile.login)
  assert(await button('Настроить сервисы').isVisible())
  const summary = report.locator('summary')
  assert.match(await summary.innerText(), /Что найдено на этом компьютере/)
  await capture('legacy-wizard')
  await p.setViewportSize({ width: 840, height: 600 })
  if (!await report.evaluate(n => n.open)) await summary.click()
  for (const line of profile.migration) assert((await report.innerText()).includes(line))
  await capture('legacy-wizard-small')
  await checkOffline()
  await open.click()
  await button('Пока без входа').click()
  await checkMusic()
  await p.setViewportSize(desktop)
  await p.reload()
  await button('Музыка').first().waitFor()
  assert(await open.isHidden())
  assert(await report.isHidden())
  assert(await button('Пока без входа').isHidden())
  assert.equal(await p.evaluate(() => calls.filter(c => c.op === 'legacyAlertImage').length), 0)
  await checkMusic()
  await p.evaluate(() => receive({ op: 'reward', eventId: 'previous-order', title: 'музыка',
    text: 'https://youtu.be/TEST-id_002', name: 'Лиса' }))
  await checkOffline()
  await button('Продолжить очередь').click()
  await p.locator('.video-box iframe[src*="TEST-id_002"]').waitFor()
  assert.deepEqual(await p.evaluate(() => JSON.parse(localStorage.settings).legacyOrders), [])
  assert(await button('Продолжить очередь').isHidden())
  console.log('OK imported wizard, retained login and mixer, offline startup and dormant queue across reload')
}
