// Local, intentionally slow iframe substitute. The gain node really renders
// a 1 kHz sine, but the meter never forwards samples to the speaker output.
const assert = require('node:assert/strict')

function frameFixture() {
  const context = new AudioContext({ sampleRate: 48000 })
  const tone = context.createOscillator(), output = context.createGain()
  tone.frequency.value = 1000
  const meter = context.createScriptProcessor(1024, 1, 1)
  let playing = false, volume = 100, muted = new URLSearchParams(location.search).get('mute') === '1'
  let readyAt = Infinity, playbackRate = 4
  const render = () => { output.gain.value = playing && !muted ? .125 * volume / 100 : 0 }
  render()
  window.peaks = []
  window.opened = []
  window.openedRates = []
  window.playCount = 0
  meter.onaudioprocess = e => {
    let peak = 0
    for (const sample of e.inputBuffer.getChannelData(0)) peak = Math.max(peak, Math.abs(sample))
    peaks.push(peak)
    e.outputBuffer.getChannelData(0).fill(0)
  }
  tone.connect(output).connect(meter).connect(context.destination)
  tone.start()
  onmessage = e => {
    const m = JSON.parse(e.data)
    const reply = (event, info) => parent.postMessage(JSON.stringify({ event, info }), e.origin)
    if (m.event === 'listening') reply('initialDelivery', { volume, muted, playbackRate, playerState: playing ? 1 : -1 })
    if (m.func === 'mute') muted = true
    if (m.func === 'unMute') {
      opened.push(volume)
      openedRates.push(playbackRate)
      muted = false
    }
    if (m.func === 'setVolume' && performance.now() >= readyAt) volume = m.args[0]
    if (m.func === 'setPlaybackRate' && performance.now() >= readyAt) playbackRate = m.args[0]
    if (m.func === 'playVideo') {
      playCount++
      context.resume()
      playing = true
      // Simulate restoring preferences over early commands.
      volume = 100
      playbackRate = 4
      readyAt = performance.now() + 370
      reply('onStateChange', 1)
      reply('infoDelivery', { volume, muted, playbackRate })
    }
    if (m.func === 'pauseVideo') {
      playing = false
      reply('onStateChange', 2)
    }
    render()
  }
}

// Exercise the OBS receiver independently of WebView2 with two easily
// distinguishable, offline JPEGs. Check decoded pixels, not just an img tag.
async function watchFrames(obs) {
  const [red, blue] = await obs.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 640
    canvas.height = 360
    const ctx = canvas.getContext('2d')
    return ['red', 'blue'].map(color => {
      ctx.fillStyle = color
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      return canvas.toDataURL('image/jpeg').split(',')[1]
    })
  })
  const first = '00000000-0000-4000-8000-000000000001', next = '00000000-0000-4000-8000-000000000002'
  const send = (action, fields) => obs.evaluate(data => wire.onmessage({ data }), JSON.stringify({ action, ...fields }))
  const frame = (id, data) => send('frame', { id, data })
  const img = obs.locator('img')
  const expectImage = async color => {
    if (!color) return assert.equal(await img.isVisible(), false)
    await img.waitFor({ state: 'visible' })
    const actual = await img.evaluate(async node => {
      await node.decode()
      const ctx = document.createElement('canvas').getContext('2d')
      ctx.drawImage(node, 0, 0, 1, 1)
      const [r, , b] = ctx.getImageData(0, 0, 1, 1).data
      return [node.naturalWidth, node.naturalHeight, r > 240 ? 'red' : b > 240 ? 'blue' : 'other']
    })
    assert.deepEqual(actual, [640, 360, color])
  }
  await send('watch', { id: first, showClip: true, volume: 25, paused: false })
  await expectImage(null)
  await frame(first, red)
  await expectImage('red')
  await send('pause')
  await frame(first, blue)
  await expectImage('red')
  await send('resume')
  await frame(first, blue)
  await expectImage('blue')
  await send('clip', { id: first, showClip: false })
  await expectImage(null)
  await frame(first, red)
  await expectImage(null)
  await send('clip', { id: first, showClip: true })
  await frame(first, red)
  await expectImage('red')
  await send('watch', { id: next, showClip: false, volume: 50, paused: false })
  await frame(next, blue)
  await expectImage(null)
  await send('clip', { id: next, showClip: true })
  await frame(first, red)
  await expectImage(null)
  await frame(next, blue)
  await expectImage('blue')
  await send('stop')
  await frame(next, red)
  await expectImage(null)
}

module.exports = async function videoSignal(browser, base) {
  const ctx = await browser.newContext({ serviceWorkers: 'block' })
  ctx.setDefaultTimeout(7500)
  try {
    await ctx.route('**/*', route => {
      const url = route.request().url()
      if (url.startsWith(base + '/')) return route.continue()
      if (/^https:\/\/www\.youtube\.com\/embed\/TEST-id_\d{3}\?/.test(url)) {
        return route.fulfill({ contentType: 'text/html', body: '<script>(' + frameFixture.toString() + ')()</script>' })
      }
      return route.abort()
    })
    const panel = await ctx.newPage(), obs = await ctx.newPage()
    await obs.addInitScript(() => {
      window.links = 0
      window.WebSocket = class {
        constructor(url) {
          window.wire = this
          this.clips = new URL(url).searchParams.get('clips') === '1'
          queueMicrotask(() => this.onopen())
        }
        send(text) { if (text === 'watch-ready') window.links++ }
      }
    })
    await obs.goto(base + '/video.html')
    assert.equal(await obs.evaluate(() => wire.clips), true)
    await panel.exposeFunction('sendVideo', m => obs.evaluate(data => wire.onmessage({ data }), JSON.stringify(m)))
    await panel.addInitScript(() => {
      let receive
      window.receiver = videoClient => receive({ data: {
        op: 'counts', outputs: 0, docks: 0, videoClient, video: videoClient ? 'ready' : 'offline',
        videoClips: !!videoClient,
      } })
      window.chrome.webview = {
        addEventListener: (_, fn) => { receive = fn },
        postMessage(m) {
          if (m.op === 'ready') queueMicrotask(() => receive({ data: {
            op: 'init', rules: {}, cat: '', data: {
              configured: true, login: 'sample', levels: { music: [17, 61, 1] }, services: { seven: { enabled: false } },
            },
          } }))
          if (m.op === 'video') window.videoSent = sendVideo(m)
        },
      }
    })
    await panel.goto(base + '/index.html')
    await panel.getByRole('button', { name: 'Музыка', exact: true }).click()
    await panel.evaluate(() => receiver('original'))
    const add = async id => {
      await panel.getByRole('textbox', { name: 'Ссылка на YouTube' }).fill('https://youtu.be/TEST-id_' + id)
      await panel.getByRole('button', { name: 'Добавить в очередь' }).click()
    }
    const press = name => panel.locator('.music-now').getByRole('button', { name, exact: true }).click()
    const players = [panel, obs]
    const mode = panel.getByLabel('Клип в OBS', { exact: true })
    const video = page => page.locator('iframe[src*="TEST-id_"]')
    const checkVisibility = async visible => {
      assert.equal(await video(panel).isVisible(), true)
      assert.equal(await video(obs).count(), 1)
      assert.equal(await video(obs).isVisible(), visible)
    }
    // Keep references to both original frames. Replacing either one would
    // restart the track and reset both the command counters and the meters.
    const changeClip = async (value, levels) => {
      const before = await Promise.all(players.map(async page => {
        const frame = await (await video(page).elementHandle()).contentFrame()
        return { frame, ...await frame.evaluate(() => ({ from: peaks.length, plays: playCount, unmutes: opened.length })) }
      }))
      await mode.selectOption(value)
      await panel.evaluate(() => window.videoSent)
      await checkVisibility(value !== 'off')
      await Promise.all(before.map(async ({ frame, from, plays, unmutes }, i) => {
        await frame.waitForFunction(n => peaks.length >= n + 8, from, { polling: 25 })
        const after = await frame.evaluate(n => ({ peaks: peaks.slice(n), plays: playCount, unmutes: opened.length }), from)
        assert.equal(after.plays, plays)
        assert.equal(after.unmutes, unmutes)
        assert(after.peaks.every(p => Math.abs(p - levels[i] * .125 / 100) < .0001), JSON.stringify(after))
      }))
    }
    const check = (id, count, levels) => Promise.all(players.map(async (page, i) => {
      const el = await page.locator('iframe[src*="TEST-id_' + id + '"]').elementHandle()
      const frame = await el.contentFrame()
      await frame.waitForFunction(count => opened.length >= count && peaks.slice(-10).every(p => p > 0) && peaks.length > 10, count, { polling: 25 })
      const result = await frame.evaluate(() => ({
        first: peaks.find(p => p > 0), peak: Math.max(...peaks), opened, openedRates,
      }))
      const target = levels[i] * .125 / 100
      assert.deepEqual(result.opened, Array(count).fill(levels[i]))
      assert.deepEqual(result.openedRates, Array(count).fill(1))
      assert(Math.abs(result.peak - target) < .0001 && result.first <= target + .0001, JSON.stringify(result))
      return [result.first.toFixed(5), result.peak.toFixed(5)]
    }))
    await add('001')
    await add('002')
    const start = await check('001', 1, [17, 61])
    assert.equal(await mode.inputValue(), 'auto')
    await checkVisibility(true)
    await changeClip('off', [17, 61])
    await changeClip('on', [17, 61])
    await press('Пауза')
    for (const page of players) {
      const frame = page.frames().find(f => f.url().includes('TEST-id_001'))
      await frame.waitForFunction(() => peaks.slice(-5).every(p => p === 0))
      await frame.evaluate(() => { peaks.length = 0 })
    }
    await changeClip('off', [0, 0])
    await press('Продолжить')
    const resume = await check('001', 2, [17, 61])
    await checkVisibility(false)
    await press('Пропустить')
    const next = await check('002', 1, [17, 61])
    await checkVisibility(false)
    await press('Пауза')
    const current = panel.frames().find(f => f.url().includes('TEST-id_002'))
    await current.evaluate(() => parent.postMessage(JSON.stringify({
      event: 'infoDelivery', info: { currentTime: 14.2, duration: 120, playerState: 2 },
    }), '*'))
    await obs.evaluate(() => wire.onclose())
    await panel.evaluate(() => receiver(null))
    await panel.getByRole('slider', { name: 'YouTube · В OBS' }).fill('24')
    await obs.waitForFunction(() => links === 2)
    await panel.evaluate(() => receiver('replacement'))
    const restored = await obs.locator('iframe[src*="TEST-id_002"]').elementHandle()
    const source = await restored.contentFrame()
    await source.waitForFunction(() => window.peaks?.length > 20, null, { polling: 25 })
    await checkVisibility(false)
    assert.equal(new URL(source.url()).searchParams.get('start'), '14')
    assert.deepEqual(await source.evaluate(() => opened), [])
    await panel.evaluate(() => receiver('replacement'))
    await press('Продолжить')
    await current.waitForFunction(() => opened.length === 2 && peaks.at(-1) > 0)
    await source.waitForFunction(() => opened.length && peaks.at(-1) > 0, null, { polling: 25 })
    assert.deepEqual(await source.evaluate(() => opened), [24])
    assert.deepEqual(await source.evaluate(() => openedRates), [1])
    assert(Math.abs(await source.evaluate(() => Math.max(...peaks)) - .03) < .0001)
    await checkVisibility(false)
    await changeClip('auto', [17, 24])
    await panel.getByRole('slider', { name: 'YouTube · У меня' }).fill('32')
    await add('003')
    await press('Пропустить')
    const reconnect = await check('003', 1, [32, 24])
    await checkVisibility(true)
    await press('Пропустить')
    await panel.evaluate(() => window.videoSent)
    await watchFrames(obs)
    console.log('OK delayed iframe startup, OBS clip controls, watch frames, paused reconnect at 14 s, first/max peaks [panel, OBS]', { start, resume, next, reconnect })
  } finally { await ctx.close() }
}
