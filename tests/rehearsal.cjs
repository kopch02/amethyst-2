// Check the standalone collection, track source and docks with the actual local server.
// No music, audio playback, OBS installation or profile access.
const { chromium } = require('playwright')
const { spawn } = require('node:child_process')
const path = require('node:path')
const assert = require('node:assert/strict')
const data = require('../obs/Amethyst-03-Rehearsal.json')
async function run() {
  const byId = new Map(data.sources.map((s) => [s.uuid, s]))
  assert.equal(byId.size, data.sources.length)
  const scene = data.sources.find((s) => s.id === 'scene')
  assert.equal(scene.name, data.current_scene)
  assert.equal(scene.settings.items.length, data.sources.length - 1)
  const sources = []
  for (const item of scene.settings.items) {
    const source = byId.get(item.source_uuid)
    assert.equal(item.name, source.name)
    assert(item.visible)
    assert(['text_gdiplus', 'color_source', 'browser_source'].includes(source.id))
    if (source.id !== 'browser_source') continue
    const cfg = source.settings,
      url = new URL(cfg.url)
    assert.equal(url.origin, 'http://127.0.0.1:17847')
    const route = url.pathname + url.search
    const mixers = {
      '/player.html': 3,
      '/video.html': 1,
      '/dock.html?overlay=chat': 0,
      '/dock.html?overlay=alert': 0,
    }[route]
    assert.equal(source.mixers, mixers)
    assert.equal(cfg.reroute_audio, Boolean(mixers))
    assert.equal(source.monitoring_type, 0)
    assert(!source.muted)
    for (const [axis, dim] of [
      ['x', 'width'],
      ['y', 'height'],
    ]) {
      assert(item.pos[axis] >= 0 && item.pos[axis] + cfg[dim] * item.scale[axis] <= data.resolution[axis])
    }
    sources.push({ route, width: cfg.width, height: cfg.height })
  }
  assert.equal(sources.length, 4)
  assert.equal(new Set(sources.map((s) => s.route)).size, 4)
  const proc = spawn(
    path.resolve('tests/bin', process.env.CONFIGURATION || 'Release', 'net10.0-windows/win-x64/Checks.exe'),
    ['--rehearsal'],
    { windowsHide: true },
  )
  let browser
  try {
    const base = await new Promise((ok, no) => {
      proc.once('error', no)
      proc.once('exit', () => no(Error('Build the Release test host first')))
      proc.stdout.once('data', (v) => ok(v.toString().trim()))
    })
    assert(base.startsWith('http://127.0.0.1:'))
    browser = await chromium.launch({
      executablePath: process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
      headless: true,
      args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'],
    })
    const pages = {},
      issues = []
    for (const { route, width, height } of [
      ...sources,
      { route: '/track.html', width: 480, height: 144 },
      { route: '/dock.html?dock=music', width: 320, height: 450 },
      { route: '/dock.html?dock=events', width: 320, height: 450 },
    ]) {
      const p = (pages[route] = await browser.newPage({ viewport: { width, height } }))
      p.setDefaultTimeout(4500)
      await p.route('https://**', (r) => r.abort())
      p.on('pageerror', (e) => issues.push(e.message))
      await p.addInitScript(() => {
        window.framesSeen = []
        window.WebSocket = class extends WebSocket {
          constructor(...args) {
            super(...args)
            window.testWire = this
            this.addEventListener('open', () => (window.wireOpen = true))
            this.addEventListener('message', (e) => framesSeen.push(JSON.parse(e.data)))
          }
        }
      })
      const response = await p.goto(base + route)
      assert.equal(response.status(), 200)
      await p.waitForFunction(() => window.wireOpen === true)
    }
    const alert = pages['/dock.html?overlay=alert'],
      chat = pages['/dock.html?overlay=chat'],
      music = pages['/dock.html?dock=music'],
      events = pages['/dock.html?dock=events'],
      track = pages['/track.html']
    const idle = music.getByText('Сейчас ничего не играет')
    await idle.waitFor()
    proc.stdin.write('show\n')
    await alert.getByText('Test 500').waitFor()
    await chat.getByText('Test chat').waitFor()
    await require('./intro.cjs')(browser, base)
    await track.getByText('Test song').waitFor()
    assert.equal(await track.locator('iframe,audio,video').count(), 0)
    assert.equal(await track.locator('.track-artist').innerText(), 'Studio')
    assert.equal(await track.locator('.track-card').evaluate(el => el.offsetHeight), 144)
    await music.getByText('Test song').waitFor()
    await music.getByText('Test order').waitFor()
    assert.equal(await music.getByText('Test voice').count(), 0)
    assert.equal(await idle.isVisible(), false)
    await events.getByText('Test voice').waitFor()
    assert.equal(await events.locator('.track-preview').count(), 0)
    const preview = await music.locator('.track-preview').elementHandle()
    async function checkLook(page) {
      await page.getByText('Test song').waitFor()
      await page.locator('.track-art').waitFor({ state: 'hidden' })
      assert.equal(await page.locator('.track-line').isVisible(), false)
      assert.equal(await page.locator('.track-title').evaluate(el => getComputedStyle(el).color), 'rgb(250, 244, 222)')
      assert.equal(await page.locator('.track-source').evaluate(el => getComputedStyle(el).color), 'rgb(254, 188, 116)')
    }
    proc.stdin.write('look\n')
    await Promise.all([checkLook(track), checkLook(music)])
    await track.reload()
    await checkLook(track)
    assert.equal(await track.evaluate(() => framesSeen.some(m => m?.overlay || m?.rows || m?.history)), false)
    await Promise.all([
      track.waitForEvent('load', { timeout: 8500 }),
      track.evaluate(() => window.testWire.close()),
    ])
    await checkLook(track)
    proc.stdin.write('show\n')
    for (const page of [track, music]) {
      await page.locator('.track-art').waitFor()
      assert(await page.locator('.track-line').isVisible())
    }
    assert(await preview.evaluate(el => el.isConnected))
    proc.stdin.write('silence\n')
    await idle.waitFor()
    await track.locator('.track-card').waitFor({ state: 'detached' })
    assert(await music.getByText('Test order').isVisible())
    proc.stdin.write('show\n')
    await track.getByText('Test song').waitFor()
    await music.reload()
    await music.getByText('Test song').waitFor()
    await music.getByText('Test order').waitFor()
    console.log('OK music dock history, shared track appearance, reset and reload')
    await pages['/player.html'].waitForFunction(() =>
      framesSeen.some((m) => m.op === 'levels' && m.obs === 43),
    )
    await pages['/video.html'].waitForFunction(() =>
      framesSeen.some((m) => m.op === 'video' && m.volume === 17),
    )
    const receiver = pages['/video.html']
    await receiver.evaluate(() => {
      // Meter the first stereo packet *after* the real OBS gain, not just
      // the decoded PCM buffer. The browser runs muted.
      const connect = AudioBufferSourceNode.prototype.connect
      AudioBufferSourceNode.prototype.connect = function (gain) {
        const meter = this.context.createScriptProcessor(1024, 2, 1)
        gain.connect(meter).connect(this.context.destination)
        meter.onaudioprocess = ({ inputBuffer }) => {
          const left = inputBuffer.getChannelData(0), right = inputBuffer.getChannelData(1)
          const i = left.findIndex(sample => sample !== 0)
          if (i < 0) return
          window.afterGain = [left[i], right[i]]
          meter.disconnect()
          gain.disconnect(meter)
        }
        return connect.call(this, gain)
      }
      const start = AudioBufferSourceNode.prototype.start
      AudioBufferSourceNode.prototype.start = function (...args) {
        window.stereo = [this.buffer.sampleRate, this.buffer.length,
          this.buffer.getChannelData(0)[0], this.buffer.getChannelData(1)[0]]
        return start.apply(this, args)
      }
    })
    proc.stdin.write('watch\n')
    await receiver.waitForFunction(() => window.stereo)
    assert.deepEqual(await receiver.evaluate(() => window.stereo), [48000, 4096, 0.25, -0.5])
    await receiver.waitForFunction(() => window.afterGain)
    const [left, right] = await receiver.evaluate(() => window.afterGain)
    assert(Math.abs(left - .25 * .27) < .00001 && Math.abs(right + .5 * .27) < .00001)
    assert.equal(await receiver.locator('iframe').count(), 0)
    proc.stdin.write('watchStop\n')
    await receiver.waitForFunction(() => framesSeen.some(m => m.action === 'stop'))
    console.log('OK first stereo samples at 27% OBS gain without a second player')
    await require('./watch-signal.cjs')(browser)
    await require('./video-signal.cjs')(browser, base)
    assert(!(await chat.getByText('Test 500').count()))
    assert(!(await alert.getByText('Test chat').count()))
    await chat.setViewportSize({ width: 670, height: 600 })
    proc.stdin.write('short\n')
    await chat.getByText('1234567', { exact: true }).waitFor()
    const first = await chat.locator('.msg').first().elementHandle()
    const geometry = () => chat.locator('.msg').evaluateAll((lines) =>
      lines.map((node) => [node.offsetLeft, node.offsetWidth, getComputedStyle(node).fontSize]))
    assert.deepEqual(await geometry(), [[14, 642, '23px'], [14, 642, '23px']])
    proc.stdin.write('wrapped\n')
    await chat.locator('.msg').nth(2).waitFor()
    assert(await first.evaluate((node) => node.isConnected))
    assert.deepEqual(await geometry(), Array(3).fill([14, 642, '23px']))
    assert(await chat.locator('.msg').last().evaluate((node) => node.offsetHeight > 90 && node.scrollWidth === node.clientWidth))
    await chat.setViewportSize({ width: 420, height: 400 })
    assert.deepEqual(await geometry(), Array(3).fill([14, 392, '23px']))
    await chat.setViewportSize({ width: 670, height: 600 })
    const match = await chat.evaluate(async () => {
      const { screenPreview } = await import('./screen-chat.js')
      const stage = document.createElement('div')
      stage.style.cssText = 'position:fixed;inset:0;width:335px;height:300px'
      document.body.append(stage)
      const preview = screenPreview(stage)
      preview.update(framesSeen.at(-1).overlay)
      function measure(root) {
        return Array.from(root.querySelectorAll('.msg'), (n) => [
          n.offsetLeft, n.offsetTop, n.offsetWidth, n.offsetHeight, getComputedStyle(n).backgroundColor,
        ])
      }
      const result = [measure(document.querySelector('main')), measure(stage)]
      preview.dispose()
      stage.remove()
      return result
    })
    assert.deepEqual(match[0], match[1])
    console.log('OK full-width chat, long words, stable rows and same preview geometry at 50%')
    proc.stdin.write('timed\n')
    await chat.getByText('Timed message').waitFor()
    assert.equal(await chat.locator('.msg').count(), 1)
    assert.equal(await chat.locator('.nickname').evaluate((n) => n.style.color), 'rgb(0, 0, 255)')
    assert.equal(await chat.locator('.msg-content').evaluate((n) => getComputedStyle(n).display), 'block')
    await chat.getByText('Timed message').waitFor({ state: 'detached' })
    await Promise.all([
      chat.waitForEvent('load', { timeout: 8500 }),
      chat.evaluate(() => window.testWire.close()),
    ])
    await chat.waitForFunction(() => window.wireOpen === true)
    proc.stdin.write('short\n')
    await chat.getByText('1234567', { exact: true }).waitFor()
    assert.deepEqual(await geometry(), [[14, 642, '23px'], [14, 642, '23px']])
    console.log('OK automatic chat page reload and messages after reconnect')
    proc.stdin.write('clear\n')
    await track.locator('.track-card').waitFor({ state: 'detached' })
    await music.locator('.track-card').waitFor({ state: 'detached' })
    await idle.waitFor()
    console.log('OK silent now-playing card, reload and clear')
    await alert.locator('.alert-bubble').waitFor({ state: 'detached' })
    assert.deepEqual(issues, [])
    console.log(
      'OK scene links, masks, 4 independent browser sources, alert, chat, voice and video control messages',
    )
  } finally {
    proc.stdin.end('end\n')
    if (browser) await browser.close()
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
