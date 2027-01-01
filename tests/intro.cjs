// Real embedded Amethyst overlay, mocked obs-browser signals. No scene changes.
const assert = require('node:assert/strict')
const { mkdirSync } = require('node:fs')

module.exports = async function checkIntro(browser, base) {
  const page = await browser.newPage({ viewport: { width: 670, height: 600 }, deviceScaleFactor: 1 })
  const folder = 'artifacts/intro-check'
  mkdirSync(folder, { recursive: true })
  try {
    page.setDefaultTimeout(5000)
    await page.route('**/*', route => route.request().url().startsWith(base + '/') ? route.continue() : route.abort())
    await page.addInitScript(() => {
      window.obsstudio = {
        getControlLevel: done => done(Number(sessionStorage.level || 1)),
        getCurrentScene: done => { window.onLookup = done },
      }
      window.WebSocket = class extends WebSocket {
        constructor(...args) {
          super(...args)
          this.addEventListener('message', () => { window.testWire = this })
        }
      }
    })
    const fill = async () => {
      await page.waitForFunction(() => window.testWire?.readyState === 1)
      await page.evaluate(async () => {
        const overlay = [
          ['Север', 'Начинаем?', '#69dbad'],
          ['Moon', 'Фон очень красивый', '#ef92b2'],
          ['DemonRaflius', '@svolochy', '#6cbcff'],
          ['Rudy', 'Я тут! 👋', '#e4b7f4'],
          ['kosmos', 'Ничего себе, это мой чат?', '#6fcbf1'],
          ['Luna', 'Всем привет!', '#ffc078'],
          ['Kotik', 'Слышно отлично', '#abed94'],
        ].map(([name, text, color], i) => ({ name, text, color, seq: i + 1 }))
        const data = JSON.stringify({ overlay, look: { font: 26, size: 36, animate: false } })
        testWire.dispatchEvent(new MessageEvent('message', { data }))
        await document.fonts.ready
      })
    }
    const scene = name => page.evaluate(name => {
      dispatchEvent(new CustomEvent('obsSceneChanged', { detail: { name, width: 2560, height: 1440 } }))
    }, name)
    const check = async size => {
      const metrics = await page.locator('.screen-stack .msg').evaluateAll(rows => ({
        fonts: Array.from(new Set(rows.map(n => parseFloat(getComputedStyle(n).fontSize)))),
        visible: rows.filter(n => n.getBoundingClientRect().top >= 0).length,
        overflow: rows.some(n => n.scrollWidth > n.clientWidth),
        bottom: rows.at(-1).getBoundingClientRect().bottom,
        lines: rows.length,
      }))
      assert.deepEqual(metrics.fonts, [size])
      assert.equal(metrics.lines, 7)
      assert(!metrics.overflow && metrics.visible >= 3 && metrics.bottom > 580 && metrics.bottom <= 600)
      return metrics
    }
    await page.goto(base + '/dock.html?overlay=chat')
    await fill()
    assert.equal(await page.evaluate(() => typeof window.onLookup), 'undefined')
    await check(26)
    await page.screenshot({ path: folder + '/overlay-before.png', omitBackground: true })
    const last = await page.locator('.msg').last().elementHandle()
    const title = 'Заставка • kopch02'
    await scene(title)
    const enlarged = await check(42.9)
    await page.screenshot({ path: folder + '/overlay-after.png', omitBackground: true })
    await scene('игра')
    await check(26)
    assert(await last.evaluate(node => node.isConnected))
    await scene(title)
    await Promise.all([page.waitForEvent('load', { timeout: 8500 }), page.evaluate(() => testWire.close())])
    await fill()
    await check(42.9)
    await page.evaluate(() => { sessionStorage.level = '2' })
    await page.reload()
    await fill()
    await page.evaluate(name => onLookup({ name }), title)
    await check(42.9)
    await scene('Экран')
    await page.evaluate(name => onLookup({ name }), title)
    await check(26)
    console.log('OK Night Details 670x600: 26 → 42.9 → 26 px, reconnect and scene lookup, visible rows:', enlarged.visible)
  } finally { await page.close() }
}
