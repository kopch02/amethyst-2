((settings) => {
  const key = Symbol.for('amethyst.watch')
  const { id, video, command, paused, relay } = settings
  const showClip = settings.showClip === true
  const matches = () => location.hostname === 'www.youtube.com' && location.pathname === '/watch' &&
    /^[\w-]{11}$/.test(video) && new URLSearchParams(location.search).get('v') === video
  let page = window[key]
  const stop = () => {
    page.unwatch?.()
    page.release?.()
    page.stopClip?.()
    page.unlock?.()
  }
  if (page && (page.id !== id || page.video !== video || !matches())) {
    stop()
    delete window[key]
    page = null
  }
  if (!matches()) return { state: 'blocked', elapsed: 0, duration: 0, audio: 'off', ad: false }
  page ??= window[key] = { id, video, elapsed: 0, duration: 0 }

  const isAd = () => {
    const classes = document.getElementById('movie_player')?.classList
    return !!(classes?.contains('ad-showing') || classes?.contains('ad-interrupting'))
  }
  const ad = isAd()
  const element = (root = document.getElementById('movie_player')) =>
    root?.querySelector('video.html5-main-video') || root?.querySelector('video')
  const media = element()
  const result = state => ({
    state, elapsed: page.elapsed, duration: page.duration, audio: relay ? page.audio || 'waiting' : 'off', ad,
    ...(showClip && !ad && page.clipUnavailable ? { clip: 'unavailable' } : {}),
    ...(media?.seeking ? { seeking: true } : {}),
    levelReady: !!media && media.volume === page.level && (ad || media.playbackRate === 1),
  })
  // YouTube can reset .ended or replace the video before the next desktop poll.
  if (page.finished) {
    stop()
    return result('ended')
  }
  // The page can restore volume and speed after play(), between desktop polls.
  // ratechange is asynchronous. A busy page could play at the wrong speed
  // until its handler runs, so intercept writes on this one video as well.
  page.level = Number.isFinite(settings.volume) ? Math.min(1, Math.max(0, settings.volume / 100)) : 0
  if (!page.syncPlayback) {
    let locked, observedPlayer
    const setters = new Map()
    const unlock = () => {
      for (const [name, set] of setters) {
        if (Object.getOwnPropertyDescriptor(locked, name)?.set === set) delete locked[name]
      }
      setters.clear()
      locked = null
    }
    const lock = current => {
      unlock()
      locked = current
      if (!current || !window.HTMLMediaElement || !Object.isExtensible(current)) return
      for (const name of ['volume', 'defaultPlaybackRate', 'playbackRate']) {
        const native = Object.getOwnPropertyDescriptor(window.HTMLMediaElement.prototype, name)
        if (!native?.get || !native.set || Object.hasOwn(current, name)) continue
        const set = function (value) {
          // A replacement, navigation or ad can precede both the next poll and the DOM observer.
          if (this !== locked || window[key] !== page || page.finished || !matches() || this !== element() ||
              (name !== 'volume' && isAd())) return native.set.call(this, value)
          const target = name === 'volume' ? page.level : 1
          if (native.get.call(this) !== target) native.set.call(this, target)
        }
        Object.defineProperty(current, name, { ...native, set })
        setters.set(name, set)
      }
    }
    const sync = page.syncPlayback = () => {
      const root = document.getElementById('movie_player')
      if (observer && root !== observedPlayer) {
        // Ads can end on the same video by just removing a class from the player.
        observer.disconnect()
        observer.observe(document, { subtree: true, childList: true })
        if (root) observer.observe(root, { attributes: true, attributeFilter: ['class'] })
        observedPlayer = root
      }
      const current = element(root)
      if (current === locked && current?.volume === page.level &&
          current.playbackRate === 1 && current.defaultPlaybackRate === 1) return
      if (window[key] !== page || page.finished || !matches()) return
      if (locked !== current) lock(current)
      if (current && current.volume !== page.level) current.volume = page.level
      if (current && !isAd()) {
        if (current.defaultPlaybackRate !== 1) current.defaultPlaybackRate = 1
        if (current.playbackRate !== 1) current.playbackRate = 1
      }
    }
    const observer = window.MutationObserver && new MutationObserver(sync)
    const events = ['play', 'volumechange', 'ratechange']
    for (const event of events) document.addEventListener(event, sync, { capture: true })
    page.unlock = () => {
      observer?.disconnect()
      for (const event of events) document.removeEventListener(event, sync, { capture: true })
      unlock()
      page.syncPlayback = page.unlock = undefined
    }
  }
  page.syncPlayback()
  const changedSource = page.media !== media || page.src !== media?.currentSrc
  if (!relay || changedSource || page.track?.readyState === 'ended') {
    page.release?.()
    page.audio = undefined
  }
  if (!showClip || changedSource || ad || paused || media?.paused || media?.ended) page.stopClip?.()
  // An encrypted event for a replacement source can precede its first poll.
  if (page.media !== media || page.protectedClip?.src !== media?.currentSrc) page.protectedClip = undefined
  if (!showClip || changedSource || ad) page.clipUnavailable = false
  if (page.media !== media || page.ad !== ad) {
    page.unwatch?.()
    page.action = undefined
    page.ad = ad
    page.started = false
    page.media = media
    if (media && !ad) {
      const encrypted = () => {
        page.protectedClip = { src: media.currentSrc }
        page.clipUnavailable = true
        page.stopClip?.()
      }
      const ended = () => {
        if (window[key] !== page || !matches() || !page.started || element() !== media || !media.isConnected) return
        // An entire ad transition can also occur between polls on this same element.
        if (isAd() || media.currentSrc !== page.src) {
          page.started = false
          return
        }
        page.finished = true
      }
      media.addEventListener('ended', ended, { capture: true })
      media.addEventListener('encrypted', encrypted)
      page.unwatch = () => {
        media.removeEventListener('ended', ended, { capture: true })
        media.removeEventListener('encrypted', encrypted)
        page.unwatch = undefined
      }
    }
  }
  page.src = media?.currentSrc
  if (document.querySelector('ytd-player-error-message-renderer, #movie_player .ytp-error')?.getClientRects().length ||
      media?.error) {
    stop()
    return result('error')
  }
  if (!media) return result('loading')
  // An ad can end on this same element before the content has been attached.
  if (media.ended) {
    page.release?.()
    if (ad || !page.started) return result('loading')
    page.unwatch?.()
    page.unlock?.()
    page.finished = true
    return result('ended')
  }
  if (media.readyState < 1) return result(page.started ? 'buffering' : 'loading')
  if (!ad) {
    const ms = seconds => Number.isFinite(seconds) ? Math.max(0, Math.round(seconds * 1000)) : 0
    page.elapsed = ms(media.currentTime)
    page.duration = ms(media.duration)
  }

  // Apply each desktop command once. A manual pause in the page is authoritative afterwards.
  if (page.action?.command !== command) {
    const action = page.action = { command }
    if (paused) media.pause()
    else if (media.paused) {
      action.pending = true
      media.play().catch(error => {
        if (error.name !== 'AbortError') action.failure = error.name === 'NotAllowedError' ? 'blocked' : 'error'
      }).finally(() => { action.pending = false })
    }
  }
  if (!media.paused) {
    page.started = true
    page.action.pending = false
    page.action.failure = undefined
  }
  if (relay && media.mediaKeys) {
    page.release?.()
    page.audio = 'unavailable'
  }
  if (relay && !page.audio && media.readyState >= 2 && !media.paused) {
    let stream, context, source, processor
    const release = page.release = () => {
      page.audio = page.release = page.track = undefined
      media.removeEventListener('encrypted', unavailable)
      if (processor) {
        processor.onaudioprocess = null
        processor.disconnect()
      }
      source?.disconnect()
      stream?.getTracks().forEach(track => track.stop())
      context?.close().catch(() => {})
    }
    const unavailable = () => {
      if (page.release !== release) return
      release()
      page.audio = 'unavailable'
    }
    try {
      media.addEventListener('encrypted', unavailable)
      stream = media.captureStream()
      const track = page.track = stream.getAudioTracks()[0]
      if (!track || !window.chrome?.webview?.postMessage) throw Error()
      context = new AudioContext({ sampleRate: 48000 })
      if (context.sampleRate !== 48000) throw Error()
      source = context.createMediaStreamSource(new MediaStream([track]))
      processor = context.createScriptProcessor(4096, 2, 1)
      const pcm = new DataView(new ArrayBuffer(16384))
      const bytes = new Uint8Array(pcm.buffer)
      const sample = x => Math.max(-32768, Math.min(32767, Math.round(x * 32768)))
      page.audio = 'waiting'
      processor.onaudioprocess = ({ inputBuffer }) => {
        if (page.release !== release) return
        if (!matches() || media.mediaKeys) return unavailable()
        if (!media.isConnected || media !== element() || media.currentSrc !== page.src ||
            track.readyState === 'ended') return release()
        if (media.paused || media.ended || track.muted || (media.playbackRate !== 1 && !isAd())) return
        try {
          const left = inputBuffer.getChannelData(0), right = inputBuffer.getChannelData(1)
          for (let i = 0; i < 4096; i++) {
            pcm.setInt16(i * 4, sample(left[i]), true)
            pcm.setInt16(i * 4 + 2, sample(right[i]), true)
          }
          window.chrome.webview.postMessage({ id, data: btoa(String.fromCharCode(...bytes)) })
          page.audio = 'ok'
        } catch { unavailable() }
      }
      source.connect(processor)
      processor.connect(context.destination) // Silent output. Only the original element plays locally.
      context.resume().catch(unavailable)
    } catch { unavailable() }
  }
  if (showClip && !ad && (page.protectedClip || media.mediaKeys)) {
    page.stopClip?.()
    page.clipUnavailable = true
  }
  if (showClip && !ad && !paused && !media.paused && media.readyState >= 2 &&
      !page.stopClip && !page.clipUnavailable) {
    // A minimized WebView can suspend animation callbacks. Use the video's own
    // frame clock with one slot, independent of the audio relay and its volume.
    let stream, reader
    const stopClip = page.stopClip = () => {
      if (page.stopClip !== stopClip) return
      page.stopClip = undefined
      reader?.cancel().catch(() => {})
      stream?.getTracks().forEach(track => track.stop())
    }
    const capture = async () => {
      stream = media.captureStream()
      const track = stream.getVideoTracks()[0]
      if (!track || !window.chrome?.webview?.postMessage) throw Error()
      for (const other of stream.getTracks()) if (other !== track) other.stop()
      reader = new MediaStreamTrackProcessor({ track, maxBufferSize: 1 }).readable.getReader()
      const canvas = document.createElement('canvas')
      canvas.width = 640
      canvas.height = 360
      const ctx = canvas.getContext('2d', { alpha: false })
      const prefix = 'data:image/jpeg;base64,'
      let next = 0
      while (page.stopClip === stopClip) {
        const { done, value } = await reader.read()
        value?.close()
        if (done || page.stopClip !== stopClip || window[key] !== page || page.finished ||
            !matches() || !media.isConnected || media !== element() || media.currentSrc !== page.src ||
            isAd() || media.paused || media.ended || media.error) return
        if (media.mediaKeys || page.protectedClip) throw Error()
        const now = performance.now()
        if (now < next || track.muted || media.seeking || media.readyState < 2 || media.playbackRate !== 1) continue
        next = Math.max(next + 1000 / 24, now + 1000 / 48)
        const currentId = document.getElementById('movie_player')?.getVideoData?.()?.video_id
        if (currentId && currentId !== video) return
        // Draw the current element, never a queued frame, window or page.
        // Canvas origin protection applies independently of captureStream().
        const w = media.videoWidth, h = media.videoHeight
        if (!w || !h) continue
        const scale = Math.min(640 / w, 360 / h)
        ctx.fillRect(0, 0, 640, 360)
        ctx.drawImage(media, (640 - w * scale) / 2, (360 - h * scale) / 2, w * scale, h * scale)
        const url = canvas.toDataURL('image/jpeg', 0.8)
        if (!url.startsWith(prefix)) throw Error()
        const frame = url.slice(prefix.length)
        if (frame.length && frame.length <= 196608) window.chrome.webview.postMessage({ id, frame })
      }
    }
    capture().catch(() => {
      if (page.stopClip === stopClip) page.clipUnavailable = true
    }).finally(stopClip)
  }
  if (media.paused) return result(page.action.failure || (page.action.pending ? 'loading' : 'paused'))
  return result(media.readyState < 3 || media.seeking ? 'buffering' : 'playing')
})
