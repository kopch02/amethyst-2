const assert = require('node:assert/strict')

// Use the panel's mock WebView bridge. Neither emote request leaves the browser.
module.exports = async function mentions(p, capture, popout = false) {
  const author = { name: 'DemonRaflius', login: 'demonraflius', userId: '296', color: '#ffc078' }
  const lines = [
    '@svolochy',
    'Привет, (@SvOlOcHy),@SAmpLe! 👋 «@some_2»…  @sample2',
    'mail@example.org https://example.org/@sample?to=@name example.org/@name @ @@test @abcя @abcdefghijklmnopqrstuvwxyz <b>текст</b>',
  ]
  const rows = lines.map((text, i) => ({ ...author, op: 'message', text, seq: i + 1, eventId: 'mention-' + i }))
  if (popout) {
    const stub = route => route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28"><circle cx="14" cy="14" r="13" fill="#ffc078"/></svg>',
    })
    await p.route('https://static-cdn.jtvnw.net/emoticons/**', stub)
    await p.route('https://cdn.7tv.app/emote/**', stub)
    rows.push({ ...author, text: 'Kappa @Sample catJAM', twitch: { Kappa: '25' }, seq: 4 })
    rows.push({ ...author, text: '0 зрителей', kind: 'raid', viewers: 0, seq: 5 })
    await p.evaluate(rows => receive({
      ...shared, rows, emotes: { catJAM: '0123456789abcdef01234567' },
      look: { bg: '#ffffff', fg: '#111111', outline: false, layout: 'journal' },
    }), rows)
  } else {
    await p.evaluate(rows => rows.forEach(row => receive(row)), rows)
  }
  const messages = p.locator('.messages .msg').filter({ hasText: author.name })
  const first = messages.first()
  await first.locator('.msg-mention').waitFor()
  assert.equal(await first.locator('.msg-mention').textContent(), '@svolochy')
  assert.deepEqual((await messages.locator('.msg-content').allTextContents()).slice(0, 3), lines)
  assert.equal(await messages.locator('.msg-content b').count(), 0)
  assert.deepEqual(await messages.nth(1).locator('.msg-mention').allTextContents(),
    ['@SvOlOcHy', '@SAmpLe', '@some_2', '@sample2'])
  assert.equal(await messages.nth(1).locator('.mention-self').textContent(), '@SAmpLe')
  assert.equal(await messages.nth(2).locator('.msg-mention').count(), 0)
  if (!popout) {
    assert.equal(await first.locator('.nickname').evaluate(n => n.style.color), 'rgb(255, 192, 120)')
    await p.locator('.screen-mini .msg-content').filter({ hasText: '@svolochy' }).first().waitFor({ state: 'attached' })
    assert.equal(await p.locator('.screen-mini .msg-mention').count(), 0)
    assert.equal(await p.evaluate(() => calls.findLast(c => c.op === 'chatState').rows.at(-1).text), lines[2])
  }
  const colors = await messages.nth(1).locator('.msg-mention').evaluateAll(nodes => nodes.map(node => {
    const { color, backgroundColor } = getComputedStyle(node)
    const light = rgb => rgb.match(/\d+/g).reduce((sum, n, i) => {
      const v = n / 255
      return sum + [0.2126, 0.7152, 0.0722][i] * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
    }, 0)
    const a = light(color), b = light(backgroundColor)
    return { backgroundColor, contrast: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) }
  }))
  assert(colors.every(x => x.contrast >= 4.5))
  assert.notEqual(colors[0].backgroundColor, colors[1].backgroundColor)
  if (popout) {
    assert.deepEqual(await messages.nth(3).locator('img.emote').evaluateAll(nodes => nodes.map(n => n.title)),
      ['Kappa · Twitch', 'catJAM · 7TV'])
    assert.equal(await messages.nth(3).locator('.mention-self').textContent(), '@Sample')
    assert(await p.locator('.messages').evaluate(n => n.scrollWidth <= n.clientWidth))
    await capture('chat-mentions-window')
    await first.locator('.nickname').click()
    assert.equal(await p.locator('.viewer-log .msg-raid').count(), 0)
    assert.equal(await p.locator('.viewer-log .mention-self').count(), 2)
    await p.keyboard.press('Escape')
    await p.evaluate(() => receive(shared))
  } else await capture('chat-mentions')
}
