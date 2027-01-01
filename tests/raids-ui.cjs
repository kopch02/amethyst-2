const assert = require('node:assert/strict')

module.exports = async function checkRaids(page, capture) {
  await page.evaluate(() => {
    const raid = { op: 'raid', userId: '37', login: 'littlefox', name: 'Лисёнок', channelId: '123', eventId: 'raid-0', viewers: 0 }
    receive({ ...raid, channelId: '987', eventId: 'wrong-channel' })
    receive({ ...raid, viewers: -1, eventId: 'bad-count' })
    receive(raid)
    receive(raid)
    receive({ op: 'connection', key: 'twitch', online: false, text: 'Переподключение' })
    receive({ op: 'connection', key: 'twitch', online: true, text: 'OK' })
    receive(raid)
    receive({ ...raid, eventId: 'raid-21', viewers: 21 })
    receive({ ...raid, eventId: 'raid-23', viewers: 23 })
    // A subsequent ordinary chat row forces a full publication to the OBS clients.
    receive({ op: 'message', name: 'User', login: 'user', text: 'Добро пожаловать!', eventId: 'after-raid' })
  })
  async function checkRows(tab) {
    const rows = tab.locator('.messages .msg-raid')
    await rows.nth(2).waitFor()
    assert.equal(await rows.count(), 3)
    assert.deepEqual(await rows.locator('.raid-name').allTextContents(), Array(3).fill('Лисёнок'))
    assert.deepEqual(await rows.evaluateAll(nodes => nodes.map(n => n.textContent.match(/Рейд от .+$/u)?.[0])),
      ['Рейд от Лисёнок · 0 зрителей', 'Рейд от Лисёнок · 21 зритель', 'Рейд от Лисёнок · 23 зрителя'])
    assert.equal(await rows.locator('.nickname').count(), 0)
    assert(await rows.evaluateAll(nodes => nodes.every(n => n.scrollWidth <= n.clientWidth + 1)))
  }
  await checkRows(page)
  await capture('chat-raids')
  const state = await page.evaluate(() => calls.findLast(m => m.op === 'chatState'))
  assert.deepEqual(state.rows.filter(r => r.kind === 'raid').map(r => r.viewers), [0, 21, 23])
  const pub = await page.evaluate(() => calls.findLast(m => m.op === 'publish'))
  for (const list of [pub.view.rows, pub.overlay.overlay]) {
    assert(list.some(r => r.text === 'Добро пожаловать!'))
    assert(!list.some(r => r.kind === 'raid' || r.text.startsWith('Рейд')))
  }
  const detached = await page.context().browser().newPage({ viewport: { width: 360, height: 560 } })
  try {
    detached.setDefaultTimeout(3000)
    await detached.route('https://**', route => route.abort())
    await detached.addInitScript(data => {
      let listener
      window.chrome.webview = {
        addEventListener: (_, fn) => { listener = fn },
        postMessage: m => { if (m.op === 'ready') queueMicrotask(() => listener({ data })) },
      }
    }, state)
    await detached.goto(new URL('/chat.html', page.url()).href)
    await checkRows(detached)
  } finally { await detached.close() }
}
