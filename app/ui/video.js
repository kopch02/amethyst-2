// Keep external scripts out of the desktop WebView. Only exchange player commands with this iframe.
const origin = 'https://www.youtube.com'
// YouTube IFrame API errors. Keep the numeric code, never display player-supplied markup.
function playerError(info) {
  const code = (typeof info === 'string' || typeof info === 'number') && /^\d{1,4}$/.test(info) ? Number(info) : 0
  const text = {
    2: 'YouTube не принял ссылку. Проверьте адрес ролика.',
    5: 'Плеер не смог воспроизвести видео. Попробуйте ещё раз.',
    100: 'Ролик удалён или доступ к нему ограничен.',
    101: 'YouTube запрещает встраивание этого ролика.',
    153: 'YouTube не распознал приложение. Проверьте, не блокируется ли заголовок Referer.',
  }
  return {
    code,
    text: text[code === 150 ? 101 : code] || 'YouTube не смог запустить ролик. Проверьте доступ к нему в браузере.',
    retry: ![2, 100, 101, 150].includes(code),
  }
}
// Compare actual media positions with monotonic time. One jump can be a
// seek, so require two independent fast intervals and remember where they began.
export function playbackClock() {
  let base, fastAt
  return function sample(position) {
    if (!Number.isFinite(position) || position < 0) {
      base = fastAt = undefined
      return
    }
    const now = performance.now()
    if (base && position >= base.position && now - base.time <= 3500) {
      const wall = now - base.time
      if (wall < 750) return
      if (position - base.position > wall * 1.7 + 80) {
        if (fastAt !== undefined) return fastAt
        fastAt = base.position
      } else fastAt = undefined
    } else fastAt = undefined
    base = { time: now, position }
  }
}

export function youtube(container, done, progress, onFast) {
  const sample = playbackClock()
  let frame,
    volume = 0,
    timer,
    verifyTimer,
    gated,
    quietCorrection,
    wrongRate,
    limit,
    wait,
    ready,
    started,
    paused,
    pending,
    previous,
    budget,
    used,
    since,
    details,
    reported
  // Count startup and buffering toward the time limit, but not intentional pauses.
  function runTimers() {
    since = Date.now()
    if (!started) wait = setTimeout(() => finish('Не удалось запустить видео', {
      text: 'Плеер не запустился за 45 секунд. Проверьте соединение и повторите заказ.', retry: true,
    }), 45000 - used)
    limit = setTimeout(() => finish('Лимит времени'), budget - used)
  }
  function clearTimers() {
    clearTimeout(limit)
    clearTimeout(wait)
  }
  function hold(value) {
    if (paused === value) return
    sample()
    paused = value
    if (paused) {
      used += Date.now() - since
      clearTimers()
    } else runTimers()
  }
  function stop() {
    sample()
    clearInterval(timer)
    clearInterval(verifyTimer)
    clearTimers()
    frame?.remove()
    frame = null
  }
  function finish(state, problem) {
    stop()
    done?.(state, problem)
  }
  const send = (data) => frame?.contentWindow?.postMessage(JSON.stringify(data), origin)
  const command = (func, ...args) => send({ event: 'command', func, args, id: 'amethyst' })
  const listen = () => send({ event: 'listening', id: 'amethyst', channel: 'widget' })
  // The iframe can restore its own preferences after playVideo. Set both
  // before playback and again once it is actually playing.
  function gate() {
    clearInterval(verifyTimer)
    quietCorrection = false
    gated = true
    command('mute')
    command('setPlaybackRate', 1)
    command('setVolume', volume)
  }
  function verifyPlayback() {
    gate()
    if (!volume && !wrongRate) return
    listen()
    let attempts = 0
    verifyTimer = setInterval(() => {
      if (!volume && !wrongRate) return clearInterval(verifyTimer)
      // Only the panel can switch to the ordinary page. An OBS-only delay
      // must not destroy its player and leave the rest of the track silent.
      if (++attempts >= 20 && done) return finish('Нет ответа плеера', {
        text: wrongRate ? 'YouTube не подтвердил скорость 1×.' : 'YouTube не подтвердил громкость. Звук оставлен выключенным.',
        retry: true, unconfirmedPlayback: true,
      })
      if (attempts > 20 && attempts % 5) return
      if (wrongRate) command('setPlaybackRate', 1)
      command('setVolume', volume)
      listen()
    }, 300)
  }
  function level(value) {
    volume = Number.isFinite(value) ? Math.round(Math.max(0, Math.min(100, value))) : 0
    if (!frame || !ready) return
    if (paused || pending || previous !== 1) gate()
    else if (gated || !volume) verifyPlayback()
    else command('setVolume', volume)
  }
  function position(still, seconds) {
    const now = Date.now()
    if (Number.isFinite(seconds)) details.elapsed = seconds * 1000
    else if (!details.paused) details.elapsed += now - details.at
    details.at = now
    details.paused = still
  }
  function report(state) {
    reported = Date.now()
    progress?.({ ...details }, state)
  }
  function applyPause() {
    pending = paused ? 2 : 1
    gate()
    command(paused ? 'pauseVideo' : 'playVideo')
  }
  function pause(value = true) {
    if (!frame || paused === value) return
    hold(value)
    if (ready) applyPause()
    if (value) {
      position(true)
      report()
    }
  }
  window.addEventListener('message', (e) => {
    if (!frame || e.source !== frame.contentWindow || e.origin !== origin) return
    let m
    try {
      m = JSON.parse(e.data)
    } catch {
      return
    }
    if (!m) return
    if (m.event === 'onError') {
      const problem = playerError(m.info)
      return finish(problem.code ? 'YouTube · ' + problem.code : 'Ошибка YouTube', problem)
    }
    if (m.event === 'onAutoplayBlocked' && !started && !paused) {
      return finish('Автозапуск заблокирован', {
        text: 'Браузер заблокировал автоматическое воспроизведение. Запустите заказ вручную.', retry: true,
      })
    }
    const delivery = m.event === 'infoDelivery' || m.event === 'initialDelivery'
    // A volume-only reply must not clear a known speed mismatch.
    const rate = m.event === 'onPlaybackRateChange' ? m.info : delivery ? m.info?.playbackRate : undefined
    const wasWrong = wrongRate
    if (Number.isFinite(rate)) wrongRate = rate !== 1
    if (!ready && (m.event === 'onReady' || m.event === 'initialDelivery')) {
      ready = true
      clearInterval(timer)
      command('addEventListener', 'onStateChange')
      command('addEventListener', 'onPlaybackRateChange')
      command('addEventListener', 'onError')
      command('addEventListener', 'onAutoplayBlocked')
      // A cued video may never acknowledge pause. No play command is in
      // flight here, so the first manual click in the iframe remains valid.
      if (paused) {
        gate()
        command('pauseVideo')
      } else applyPause()
    }
    const state = m.event === 'onStateChange' ? m.info : m.info?.playerState
    if (state === 0 && started) return finish('Завершено')
    const changedState = state !== previous
    let transition, entering
    if (state === 1 || state === 2) {
      // An earlier command may still be in flight. A startup "paused" should
      // not suspend the timeout for a video that never began playing.
      if (pending && pending !== state) {
        if (state === 1 && previous !== 1) command('pauseVideo')
        previous = state
        return
      }
      entering = state === 1 && (changedState || pending === 1)
      pending = undefined
      if (state === 1) {
        started = true
        clearTimeout(wait)
      }
      if (changedState && (started || paused)) {
        transition = state
        hold(state === 2)
      }
    }
    if (Number.isFinite(state)) previous = state
    if (entering || previous !== 1 || pending || paused) sample()
    if (onFast && delivery && previous === 1 && !pending && !paused && Number.isFinite(m.info?.currentTime)) {
      const fastAt = sample(m.info.currentTime * 1000)
      if (fastAt !== undefined) {
        stop()
        return onFast(fastAt)
      }
    }
    if (ready && entering) verifyPlayback()
    else if (ready && (transition === 2 || (state === 3 && changedState))) gate()
    else if (ready && !pending && !paused && previous === 1) {
      const hasLevel = delivery && Number.isFinite(m.info?.volume)
      // YouTube raises 1–4% to 5% on unMute. Muting again here creates a
      // mute / unMute loop that can make the media clock run several times fast.
      if (!wrongRate && hasLevel && !gated && volume > 0 && volume < 5 && m.info.volume === 5) {
        if (!quietCorrection) {
          quietCorrection = true
          command('setVolume', volume)
        }
      } else if (wrongRate || (hasLevel && m.info.volume !== volume)) {
        if (!gated || (wrongRate && !wasWrong)) verifyPlayback()
        else if (m.info?.muted === false) command('mute')
      } else if (hasLevel && gated && volume > 0) {
        clearInterval(verifyTimer)
        gated = false
        command('unMute')
        if (volume < 5) command('setVolume', volume)
      } else if (hasLevel) quietCorrection = false
    }
    if (!progress) return
    const info = m.info
    const data = info?.videoData
    const { paused: still, title, artist, duration } = details
    if (typeof data?.title === 'string' && data.title) details.title = data.title
    if (typeof data?.author === 'string' && data.author) details.artist = data.author
    if (Number.isFinite(info?.duration)) details.duration = info.duration * 1000
    const stationary = state === 1 || state === 2 || state === 3 ? state !== 1 : still
    position(stationary, info?.currentTime)
    const changed = still !== details.paused || title !== details.title || artist !== details.artist || duration !== details.duration
    if (transition || ((started || paused) && (changed || Date.now() - reported >= 2000))) report(transition)
  })
  function start(id, value, minutes, offset = 0) {
    stop()
    if (!/^[\w-]{11}$/.test(id)) return
    ready = started = paused = wrongRate = false
    previous = pending = undefined
    reported = used = 0
    budget = Math.max(1, Math.min(minutes || 10, 60)) * 60000
    details = { elapsed: 0, duration: 0, paused: true, at: Date.now() }
    level(value)
    frame = document.createElement('iframe')
    frame.title = 'Заказ YouTube'
    frame.allow = 'autoplay; encrypted-media; picture-in-picture'
    frame.referrerPolicy = 'strict-origin-when-cross-origin'
    frame.src =
      origin +
      '/embed/' +
      id +
      '?enablejsapi=1&mute=1&playsinline=1&rel=0&origin=' +
      encodeURIComponent(location.origin) +
      (Number.isSafeInteger(offset) && offset > 0 ? '&start=' + offset : '')
    container.append(frame)
    timer = setInterval(listen, 300)
    runTimers()
  }
  return { start, level, pause, stop }
}

// The local player sends interleaved little-endian S16 stereo, one live packet at a time.
function watchOutput() {
  const rate = 48000, frames = 4096, bytes = frames * 4
  const pending = new Set()
  const pictures = new Set()
  let context, gain, id, paused, next = 0
  let visible, image, expiry

  function clearPictures(keepStill = false) {
    for (const timer of pictures) clearTimeout(timer)
    pictures.clear()
    clearTimeout(expiry)
    if (!keepStill) {
      image?.remove()
      image = undefined
    }
  }
  function clip(show) {
    visible = show
    if (!visible) clearPictures()
  }
  function frame(m) {
    if (!visible || paused || m.id !== id || pictures.size >= 7 ||
        typeof m.data !== 'string' || m.data.length > 196608 || !m.data.startsWith('/9j/')) return
    const display = () => {
      if (!image) {
        image = document.createElement('img')
        image.alt = ''
        document.body.append(image)
      }
      image.src = 'data:image/jpeg;base64,' + m.data
      // Remove a frozen picture if the video track becomes unavailable.
      clearTimeout(expiry)
      expiry = setTimeout(clearPictures, 1500)
    }
    // Audio has a small jitter buffer. Match its playout time when available.
    if (next <= context.currentTime) return display()
    const timer = setTimeout(() => {
      pictures.delete(timer)
      display()
    }, 160)
    pictures.add(timer)
  }

  function clear() {
    for (const source of pending) {
      source.onended = null
      source.stop()
      source.disconnect()
    }
    pending.clear()
    next = 0
  }
  function stop() {
    clip(false)
    clear()
    id = null
    gain.disconnect()
    void context.close().catch(() => {})
    context = gain = null
  }
  function level(volume) {
    gain.gain.value = Number.isFinite(volume) ? Math.min(1, Math.max(0, volume / 100)) : 0
  }
  function pause(value) {
    paused = value
    if (paused) {
      clearPictures(true)
      clear()
    } else {
      if (image) {
        clearTimeout(expiry)
        expiry = setTimeout(clearPictures, 1500)
      }
      if (context.state === 'suspended') void context.resume().catch(() => {})
    }
  }
  function start(m) {
    if (!context) {
      context = new AudioContext({ sampleRate: rate })
      gain = context.createGain()
      gain.connect(context.destination)
    }
    if (m.id !== id) {
      clearPictures()
      clear()
    }
    id = m.id
    clip(m.showClip === true)
    level(m.volume)
    pause(m.paused === true)
  }
  function pcm(m) {
    if (m.id !== id || paused || context.state !== 'running') return
    // Keep a small jitter buffer. Drop bursts instead of drifting behind the live player.
    const now = context.currentTime
    if (next > now + 0.45 || typeof m.data !== 'string' || m.data.length !== Math.ceil(bytes / 3) * 4) return
    let raw
    try { raw = atob(m.data) } catch { return }
    if (raw.length !== bytes) return
    const data = new Uint8Array(bytes)
    for (let i = 0; i < bytes; i++) data[i] = raw.charCodeAt(i)
    const samples = new DataView(data.buffer)
    const buffer = context.createBuffer(2, frames, rate)
    const left = buffer.getChannelData(0), right = buffer.getChannelData(1)
    for (let i = 0; i < frames; i++) {
      left[i] = samples.getInt16(i * 4, true) / 32768
      right[i] = samples.getInt16(i * 4 + 2, true) / 32768
    }
    const source = context.createBufferSource()
    source.buffer = buffer
    source.connect(gain)
    pending.add(source)
    source.onended = () => {
      pending.delete(source)
      source.disconnect()
    }
    if (next <= now) next = now + 0.12
    source.start(next)
    next += buffer.duration
  }
  return { start, pcm, frame, clip, level, pause, stop }
}

if (location.pathname === '/video.html') {
  const player = youtube(document.body, null, null, () => {
    if (order && socket?.readyState === WebSocket.OPEN) socket.send('fast:' + order)
  })
  const audio = watchOutput()
  let output, socket, order
  function stop() {
    output?.stop()
    output = null
    order = undefined
  }
  function connect() {
    const ws = new WebSocket('ws://' + location.host + '/wire?kind=video&clips=1')
    socket = ws
    ws.onopen = () => {
      if (socket === ws) ws.send('watch-ready')
    }
    ws.onmessage = (e) => {
      if (socket !== ws) return
      let m
      try { m = JSON.parse(e.data) } catch { return }
      if (!m) return
      if (m.action === 'watch' && typeof m.id === 'string' && m.id) {
        if (output !== audio) stop()
        order = m.id
        audio.start(m)
        output = audio
      } else if (m.action === 'start') {
        // Hide before attaching the iframe, including its initial loading screen.
        document.body.classList.toggle('audio-only', m.showClip === false)
        // A start may cross the receiver's initial watch-ready handshake.
        if (output === player && m.id && order === m.id) return
        stop()
        order = m.id
        player.start(m.video, m.volume, m.minutes, m.offset)
        if (m.paused === true) player.pause()
        output = player
      } else if (m.action === 'clip' && m.id === order) {
        if (output === player) document.body.classList.toggle('audio-only', m.showClip !== true)
        else if (output === audio) audio.clip(m.showClip === true)
      } else if (m.action === 'pcm' && output === audio) audio.pcm(m)
      else if (m.action === 'frame' && output === audio) audio.frame(m)
      else if (m.action === 'level') output?.level(m.volume)
      else if (m.action === 'pause' || m.action === 'resume') output?.pause(m.action === 'pause')
      else if (m.action === 'stop') stop()
    }
    ws.onclose = () => {
      if (socket !== ws) return
      socket = null
      stop()
      setTimeout(connect, 2500)
    }
  }
  connect()
}
