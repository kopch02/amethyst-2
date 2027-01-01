// Real Chromium media element, offline document and a generated 1 kHz test tone.
// The meter's output is always silent. No audio is sent to OBS or the speakers.
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')

function testTone() {
  const rate = 48000
  const frames = rate * 6
  const wav = Buffer.alloc(44 + frames * 2)
  wav.write('RIFF')
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(rate, 24)
  wav.writeUInt32LE(rate * 2, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(frames * 2, 40)
  for (let n = 0; n < frames; n++) wav.writeInt16LE(Math.round(4096 * Math.sin(Math.PI * n / 24)), 44 + n * 2)
  return 'data:audio/wav;base64,' + wav.toString('base64')
}

module.exports = async function watchSignal(browser) {
  const page = await browser.newPage({ offline: true, serviceWorkers: 'block' })
  try {
    const url = 'https://www.youtube.com/watch?v=TEST-id_000'
    await page.route('**/*', route => route.request().url() === url
      ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="movie_player"></div>' })
      : route.abort())
    await page.goto(url)
    await page.addScriptTag({ content: 'window.watchStep = ' + readFileSync(require.resolve('../app/WatchPage.js'), 'utf8') })
    const { results, wallMs, mediaMs } = await page.evaluate(async src => {
      const settings = { id: 'check', video: 'TEST-id_000', volume: 17, command: 0, paused: false, relay: false }
      const context = new AudioContext({ sampleRate: 48000 })
      await context.resume()
      const player = document.getElementById('movie_player')
      const results = []
      async function prepare() {
        const video = document.createElement('video')
        video.className = 'html5-main-video'
        const source = context.createMediaElementSource(video)
        const meter = context.createScriptProcessor(1024, 1, 1)
        const silent = context.createGain()
        silent.gain.value = 0
        source.connect(meter).connect(silent).connect(context.destination)
        const peaks = []
        meter.onaudioprocess = e => {
          let peak = 0
          for (const sample of e.inputBuffer.getChannelData(0)) peak = Math.max(peak, Math.abs(sample))
          peaks.push(peak)
        }
        video.src = src
        await new Promise((ok, fail) => { video.oncanplay = ok; video.onerror = () => fail(Error('Tone load failed')) })
        video.defaultPlaybackRate = video.playbackRate = 4
        player.replaceChildren(video)
        return { video, peaks }
      }
      async function measure({ video, peaks }, blocks) {
        const deadline = performance.now() + 5000
        let reset = false
        while (peaks.length < blocks || !video.currentTime) {
          if (performance.now() > deadline) throw Error('No audio blocks at ' + settings.volume + '%')
          if (!reset && peaks.length >= 4) {
            video.volume = 1 // delayed player preference, during an active audio callback
            video.defaultPlaybackRate = video.playbackRate = 4
            if (video.playbackRate !== 1 || video.defaultPlaybackRate !== 1) throw Error('Late 4x write took effect')
            reset = true
          }
          await new Promise(ok => setTimeout(ok, 10))
        }
        results.push({ level: settings.volume, actual: video.volume, first: peaks.find(v => v > 0) || 0,
          peak: Math.max(...peaks), last: peaks.at(-1) })
      }
      const first = await prepare()
      if (!watchStep(settings).levelReady) throw Error('Desktop volume gate remained closed')
      if (first.video.playbackRate !== 1 || first.video.defaultPlaybackRate !== 1) throw Error('Wrong initial rate')
      await measure(first, 54)
      settings.command++
      settings.paused = true
      watchStep(settings)
      await new Promise(ok => setTimeout(ok, 150))
      first.peaks.length = 0
      settings.command++
      settings.paused = false
      settings.volume = 0
      watchStep(settings)
      await measure(first, 12)
      first.peaks.length = 0
      settings.volume = 63
      watchStep(settings)
      await measure(first, 12)
      first.video.pause()
      const next = await prepare()
      // Replacement begins playing before the next desktop poll.
      next.video.volume = 1
      await next.video.play()
      await measure(next, 18)
      if (next.video.playbackRate !== 1) throw Error('Replacement started at the wrong rate')
      // No desktop polling here. Repeated writes must be blocked before ratechange runs.
      const start = performance.now(), position = next.video.currentTime
      for (let i = 0; i < 10; i++) {
        next.video.playbackRate = 4
        if (next.video.playbackRate !== 1) throw Error('Playback rate changed before the event')
        await new Promise(ok => setTimeout(ok, 95))
      }
      const wallMs = performance.now() - start, mediaMs = (next.video.currentTime - position) * 1000
      next.video.pause()
      // Same element across an ad. Only a class change signals the return to content.
      for (const name of ['ad-showing', 'ad-interrupting']) {
        player.classList.add(name)
        next.video.defaultPlaybackRate = next.video.playbackRate = 2
        if (next.video.playbackRate !== 2 || next.video.defaultPlaybackRate !== 2) throw Error('Ad speed affected')
        player.classList.remove(name)
        await Promise.resolve()
        if (next.video.playbackRate !== 1 || next.video.defaultPlaybackRate !== 1) throw Error('Ad speed leaked')
      }
      history.replaceState(null, '', '/watch?v=TEST-id_111')
      next.video.playbackRate = 2
      if (next.video.playbackRate !== 2 || watchStep(settings).state !== 'blocked') throw Error('Unrelated video affected')
      for (const key of ['volume', 'playbackRate', 'defaultPlaybackRate']) {
        if (Object.hasOwn(next.video, key) || Object.hasOwn(first.video, key)) throw Error('Stale setter ' + key)
      }
      await context.close()
      return { results, wallMs, mediaMs }
    }, testTone())
    assert(Math.abs(mediaMs - wallMs) < wallMs * .2, JSON.stringify({ mediaMs, wallMs }))
    console.log('OK offline watch video after 4x change, media/wall ms', Math.round(mediaMs), Math.round(wallMs))
    for (const { level, actual, first, peak, last } of results) {
      assert.equal(actual, level / 100)
      const expected = level / 100 * .125
      assert(Math.abs(peak - expected) < .0001 && Math.abs(last - expected) < .0001 &&
        first <= expected + .0001, JSON.stringify({ level, first, peak, last }))
    }
    console.log('OK offline watch video, first/maximum peaks at 17%, 0%, 63%, 63% after replacement',
      results.map(r => [r.first.toFixed(5), r.peak.toFixed(5)]))
  } finally { await page.close() }
}
