// Runs only inside the private DA widget. Report the tracks that the widget
// actually plays, including generated speech, with the original alert ID.
(() => {
  if (window !== window.top || !['https://www.donationalerts.com', 'https://donationalerts.com'].includes(location.origin) ||
      location.pathname !== '/widget/alerts' || !window.chrome?.webview) return

  const maxBytes = 8 * 1024 * 1024
  const post = packet => window.chrome.webview.postMessage(packet)
  let ready = false, active, wrapped, speaking = false
  const connectedAt = Date.now()
  const initialIds = new Set()
  let readyAt = 0
  // Keep the activity / clips / end ordering even if converting a blob is slow.
  let pending = Promise.resolve()
  function send(packet) {
    pending = pending.then(() => packet).then(value => {
      if (value) post(value)
    }).catch(() => {})
  }
  function online() {
    if (ready) return
    ready = true
    readyAt = Date.now()
    post({ op: 'ready' })
  }
  // DA may flush queued alerts as soon as the widget connects. A later
  // replay still carries the original creation date, so never age-filter it.
  function fromStartup(raw, info) {
    if (Date.now() - readyAt >= 4000) return false
    const key = info.kind + ':' + info.eventId
    if (initialIds.has(key)) return false
    initialIds.add(key)
    const stamp = raw.created_at ?? raw.createdAt
    const created = /^\d{10}(?:\d{3})?$/.test(stamp) ? Number(stamp) * (String(stamp).length === 10 ? 1000 : 1)
      : /(?:Z|[+-]\d\d:?\d\d)$/i.test(stamp) ? Date.parse(stamp) : NaN
    return !Number.isFinite(created) || created < connectedAt - 1000
  }
  const clean = (value, limit) => typeof value === 'string'
    ? value.trim().slice(0, limit).replace(/[\uD800-\uDBFF]$/, '') : ''
  function details(raw) {
    const eventId = String(raw?.id ?? '')
    if (!/^[\w.:-]{1,120}$/.test(eventId)) return
    const type = window.available_alert_types_map?.[raw.alert_type] || raw.alert_type
    if (typeof type === 'string' && /unfollow|subscri|raid|cheer|bits/i.test(type)) return
    const follow = typeof type === 'string' && /follow/i.test(type)
    const amount = follow ? 0 : Number(String(raw.amount).replace(',', '.'))
    const currency = follow ? '' : clean(raw.currency, 8).toUpperCase()
    if (!follow && (!(amount > 0 && amount <= 1e12) || !/^[A-Z]{3,8}$/.test(currency))) return
    const name = clean(raw.username, 70) || clean(document.querySelector('#donation-alert .title .username')?.textContent, 70)
    const text = follow || raw.message_type === 'audio' ? '' : clean(raw.message, 360)
    return { eventId, kind: follow ? 'follow' : 'donation', name, amount, currency, text }
  }
  function activity(raw) {
    if (active && (active.raw !== raw || active.info.eventId !== String(raw?.id))) {
      send({ op: 'end', ...active.info })
      active = null
    }
    if (!active && raw) {
      const info = details(raw)
      if (!info) return
      online()
      active = { raw, info, sources: new Set(), hashes: new Set() }
      send({ op: 'activity', ...info, startup: fromStartup(raw, info) })
    }
    return active
  }

  function poll() {
    const playTts = window.playTts
    if (typeof playTts === 'function' && playTts !== wrapped) {
      // DA sometimes calls playTts(blob) without the ID needed by the
      // completion handler when the speech lasts longer than the card.
      window.playTts = wrapped = function (blob, url, id, type) {
        const alert = window.current_alert
        speaking = true
        try {
          if (blob && !url && id == null && type == null && alert?.id != null && alert.alert_type != null)
            return playTts.call(this, blob, url, alert.id, alert.alert_type)
          return playTts.apply(this, arguments)
        } finally { speaking = false }
      }
    }
    if (!ready && (wrapped || window.available_alert_types_map || document.querySelector('#donation-alert'))) online()
    activity(window.is_alerting || window.is_speaking ? window.current_alert : null)
  }

  function audioUrl(src) {
    if (/^data:(audio\/[\w.+-]+|application\/octet-stream);base64,/i.test(src))
      return src.length <= 11184900 ? src : ''
    if (!src || src.length > 4096) return ''
    const url = new URL(src, location.origin)
    if (url.protocol === 'blob:') return url.origin === location.origin ? url.href : ''
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash ||
        !/(^|\.)donationalerts\.com$/.test(url.hostname) || /^\/(api|widget)\//i.test(url.pathname)) return ''
    return url.href
  }
  async function inlineAudio(src, event) {
    const blob = await (await fetch(src)).blob()
    if (!blob.size || blob.size > maxBytes) return
    // The widget may create multiple different blob URLs for the same clip.
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())).join(',')
    if (event.hashes.has(digest)) return
    event.hashes.add(digest)
    const type = /^audio\/[\w.+-]+/i.exec(blob.type)?.[0] || 'audio/mpeg'
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result)
      reader.onerror = reject
      reader.readAsDataURL(blob.slice(0, blob.size, type))
    })
  }
  function track(media, playing) {
    if (!(media instanceof HTMLAudioElement) || media.muted || !media.volume) return
    const src = audioUrl(media.src || media.currentSrc)
    if (!src) return
    const event = activity(window.current_alert)
    if (!event || event.sources.size >= 12 || event.sources.has(src)) return
    event.sources.add(src)
    const embedded = /^(blob:|data:)/.test(src)
    const voice = embedded || speaking || event.raw.message_type === 'audio' && event.raw.message === src ||
      /(?:\/|[._-])tts(?:\/|[._-])/i.test(src)
    const volume = Math.min(1, media.volume)
    const rate = Math.min(4, Math.max(.25, Number(media.playbackRate) || 1))
    // A rejected or stalled play() must not block future events.
    let timeout
    const limit = new Promise(resolve => { timeout = setTimeout(resolve, 6000) })
    const capture = Promise.resolve(playing).then(() => embedded ? inlineAudio(src, event) : src)
    send(Promise.race([capture, limit]).then(source => {
      if (source) return { op: 'clip', ...event.info, source, volume, rate, voice }
      event.sources.delete(src)
    }).catch(() => { event.sources.delete(src) }).finally(() => clearTimeout(timeout)))
  }
  const play = HTMLMediaElement.prototype.play
  HTMLMediaElement.prototype.play = function (...args) {
    const playing = play.apply(this, args)
    try { track(this, playing) } catch { /* Leave widget playback untouched. */ }
    return playing
  }
  setInterval(poll, 120)
  poll()
})()
