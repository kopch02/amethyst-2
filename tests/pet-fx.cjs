// Real embedded HTML, CSS, JS and sockets, with an isolated desktop sender and no external sources.
const { chromium } = require('playwright')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const path = require('node:path')

async function check() {
  const proc = spawn(
    path.resolve('tests/bin', process.env.CONFIGURATION || 'Release', 'net10.0-windows/win-x64/Checks.exe'),
    ['--rehearsal'], { windowsHide: true },
  )
  let browser
  const errors = []
  const send = command => proc.stdin.write(command + '\n')
  try {
    const url = await new Promise((ok, fail) => {
      proc.once('error', fail)
      proc.once('exit', () => fail(Error('Build the test project first')))
      proc.stdout.once('data', data => ok(String(data).trim()))
    })
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/)
    browser = await chromium.launch({
      executablePath: process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
      args: ['--mute-audio'],
    })
    async function open(pathname, width = 480, height = 270, reducedMotion = 'no-preference') {
      const page = await browser.newPage({ viewport: { width, height }, reducedMotion })
      await page.route('https://**', route => route.abort())
      page.setDefaultTimeout(7500)
      page.on('pageerror', e => errors.push(e.message))
      await page.goto(url + pathname)
      return page
    }
    const [chat, alert, track, score, legacy, video, dock, reduced] = await Promise.all([
      open('/dock.html?overlay=chat'), open('/dock.html?overlay=alert'), open('/track.html', 480, 144),
      open('/score.html', 480, 200), open('/score.html?item=name1', 300, 66), open('/video.html'),
      open('/dock.html?dock=chat'), open('/dock.html?overlay=chat', 480, 270, 'reduce'),
    ])
    // A local stand-in for a moving frame. No real video, audio or network requests.
    await video.evaluate(() => {
      const frame = document.createElement('img')
      frame.alt = ''
      frame.style.background = '#1f485a'
      document.body.append(frame)
    })
    send('fx-scene')
    await chat.getByText('!стихия огонь').waitFor()
    await track.getByText('Пробная карточка').waitFor()
    await score.getByText('Счёт').waitFor()
    const initial = await chat.locator('.msg').allTextContents()
    await chat.evaluate(() => { window.savedRows = [...document.querySelectorAll('.msg')] })
    const screenshot = (page, name) => page.screenshot({path: 'artifacts/ui/pet-fx-' + name + '.png', omitBackground: true})
    send('wind')
    await chat.waitForFunction(() => window.savedRows[2].getBoundingClientRect().left > 220)
    await screenshot(chat, 'gust')
    await chat.waitForFunction(() => window.savedRows.filter(el => el.getBoundingClientRect().left > 480).length === 2)
    await screenshot(chat, 'wind')
    send('cancel')
    await chat.waitForFunction(() => window.savedRows.every(el => el.getBoundingClientRect().left < 480))
    send('fire')
    const sources = {chat, alert, track, score, legacy, video}
    await Promise.all(Object.entries(sources).map(async ([name, page]) => {
      await page.waitForFunction(() => document.body.style.clipPath.startsWith('path(') &&
        document.querySelector('canvas')?.getContext('2d').getImageData(0,0,320,180).data.some(x => x > 0))
      await page.waitForTimeout(1300)
      await screenshot(page, name)
    }))
    assert.equal(await reduced.locator('canvas').count(), 0)
    assert.equal(await dock.locator('canvas').count(), 0)
    assert.equal(await dock.evaluate(() => document.body.style.opacity), '')
    await Promise.all([...Object.values(sources),reduced].map(page => page.waitForFunction(() => document.body.style.opacity === '0')))
    await screenshot(chat, 'gone')
    await Promise.all([...Object.values(sources),reduced].map(page => page.waitForFunction(() =>
      !document.body.style.clipPath && !document.body.style.opacity && !document.body.style.filter && !document.querySelector('canvas'))))
    await screenshot(chat, 'back')
    assert.deepEqual(await chat.locator('.msg').allTextContents(), initial)
    assert(await chat.evaluate(() => window.savedRows.every(el => el.isConnected)))
    send('combo')
    await chat.waitForFunction(() => document.querySelector('canvas') && window.savedRows.filter(el => el.getAnimations().length).length === 2)
    await track.reload()
    await track.waitForFunction(() => document.querySelector('canvas'))
    send('cancel')
    await track.waitForFunction(() => !document.querySelector('canvas') && !document.body.style.clipPath)
    assert.deepEqual(errors, [])
    console.log('OK wind on two rows, fire on six sources, reduced motion, no dock effects, restoration, combo and reconnect')
  } finally {
    await browser?.close()
    proc.stdin.end()
  }
}
check().catch(error => { console.error(error); process.exitCode = 1 })
