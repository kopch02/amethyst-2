// Visual sources only. Keep the actual messages, audio, scores and player DOM alive.
const query = new URLSearchParams(location.search)
const source = location.pathname === '/dock.html' ? query.get('overlay')
  : location.pathname === '/track.html' ? 'track'
  : location.pathname === '/video.html' ? 'video'
  : location.pathname === '/score.html' && !query.has('dock') ? 'score' : null
const reduced = matchMedia('(prefers-reduced-motion: reduce)')
const clamp = x => Math.max(0, Math.min(1, x))
const noise = x => {
  const y = Math.sin(x * 77.17) * 15739.13
  return y - Math.floor(y)
}

function visible(node) {
  const r = node.getBoundingClientRect()
  return r.width && r.height && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth
}

// Draw flames only where there is content. Empty alerts, idle tracks and audio-only clips stay clear.
function surfaces() {
  if (source === 'chat') {
    const host = document.querySelector('.screen-chat')
    if (!host) return []
    if (host.dataset.panel === 'window') return [host.getBoundingClientRect()]
    const rows = [...host.querySelectorAll('.msg')].filter(visible)
    if (host.dataset.panel === 'chat' && rows.length)
      return [host.querySelector('.screen-stack').getBoundingClientRect()]
    if (host.dataset.panel === 'messages') return rows.map(el => el.getBoundingClientRect())
    const range = document.createRange()
    return rows.map(el => {
      range.selectNodeContents(el)
      return range.getBoundingClientRect()
    })
  }
  const selector = {
    alert: '.alert-bubble', track: '.track-card', score: '#score-source, #score-stage > [data-stage-id]',
    video: 'body:not(.audio-only) > iframe, body > img',
  }[source]
  return [...document.querySelectorAll(selector)].filter(visible).map(el => el.getBoundingClientRect())
}

function grid(canvas) {
  const w = innerWidth, h = innerHeight
  const unit = Math.max(3, Math.round(Math.max(w, h) / 210))
  const cols = Math.ceil(w / unit), rows = Math.ceil(h / unit)
  if (canvas.width !== cols || canvas.height !== rows) {
    canvas.width = cols
    canvas.height = rows
    canvas.style.width = cols * unit + 'px'
    canvas.style.height = rows * unit + 'px'
  }
  const pen = canvas.getContext('2d')
  pen.clearRect(0, 0, cols, rows)
  return { pen, unit, cols, h }
}

// One stepped contour drives both the transparent cutout and the low-resolution ember strip.
function burn({ pen, unit, cols, h }, boxes, p, tick) {
  if (p >= .63 || !boxes.length) return ''
  const top = Math.max(0, Math.min(...boxes.map(r => r.top))) / unit
  const bottom = Math.min(h, Math.max(...boxes.map(r => r.bottom))) / unit
  const span = bottom - top
  const spread = Math.max(3, Math.min(15, span * .18))
  const front = bottom + spread - (span + spread * 2) * (p / .63)
  let path = 'M0 0'
  const pixel = (color, x, y, length = 1) => {
    pen.fillStyle = color
    pen.fillRect(x, y, 1, length)
  }
  for (let x = 0; x < cols; x++) {
    const ripple = Math.sin(x * .136 + 2.8) * .36 + Math.sin(x * .41) * .19 +
      Math.sin(x * .063 - 1.7) * .24 + (noise(x) - .5) * .42
    const y = Math.round(front + ripple * spread)
    path += 'V' + Math.max(0, y * unit) + 'H' + (x + 1) * unit
    if (!boxes.some(b => x * unit + unit >= b.left && x * unit <= b.right &&
        y * unit >= b.top - unit * 3 && y * unit <= b.bottom + unit * 2)) continue
    const flicker = .5 + .5 * Math.sin(x * .56 + tick * .42 + Math.sin(x * .28 - tick * .23))
    const tongue = 2 + Math.floor(7 * flicker * flicker + 3 * noise(x + tick * 31))
    pixel('#b840232a', x, y - tongue - 5, tongue + 10)
    pixel('#50203099', x, y - tongue - 2, tongue + 4)
    pixel('#ce3823', x, y - tongue, tongue + 1)
    pixel('#ff8123', x, y - Math.round(tongue * .64), Math.round(tongue * .64))
    pixel('#ffdc58', x, y - 2, 2)
    if (noise(x + tick * 2) > .58) pixel('#fff5b0', x, y - 1)
    if (noise(x * 3) < .24) {
      const age = Math.floor((tick + noise(x) * 31) % 25)
      const drift = x + Math.round(Math.sin(x + age * .28) * 2 + age * .24)
      pixel(age < 15 ? '#ffc847' : '#f4772c', drift, y - tongue - age, age < 8 ? 2 : 1)
    }
  }
  return 'path("' + path + 'V0Z")'
}

function gust(duration, elapsed) {
  const rows = [...document.querySelectorAll('.screen-stack .msg:not(.out)')].filter(visible).slice(-2)
  return rows.map((row, i) => {
    const rect = row.getBoundingClientRect()
    const flight = row.animate(reduced.matches ? [
      { opacity: 1 }, { opacity: .14, offset: .24 }, { opacity: .14, offset: .77 }, { opacity: 1 },
    ] : [
      { translate: '0px 0px', rotate: '0deg', opacity: 1 },
      { translate: '0px 0px', rotate: '0deg', opacity: 1, offset: .04 + i * .05, easing: 'steps(20)' },
      { translate: '112vw -13vh', rotate: '-7deg', opacity: .85, offset: .28 + i * .05 },
      { translate: '112vw -13vh', opacity: 0, offset: .78 },
      { translate: '0px 0px', rotate: '0deg', opacity: 0, offset: .8 },
      { translate: '0px 0px', rotate: '0deg', opacity: 1 },
    ], { duration })
    flight.currentTime = elapsed
    return { flight, rect }
  })
}

// Stagger two pixel wakes. Stop drawing as soon as the rows leave the viewport.
function streaks({ pen, unit, cols }, flights, p) {
  flights.forEach(({ rect }, i) => {
    const age = (p - .04 - .05 * i) / .24
    if (age <= 0 || age > 1) return
    const left = Math.round((rect.left + innerWidth * age * 1.12) / unit)
    const mid = Math.round((rect.top + rect.height / 2 - innerHeight * age * .13) / unit)
    for (let j = 0; j < 5; j++) {
      const length = Math.round((.09 + .12 * noise(j * 6 + i)) * cols)
      const x = left - length - Math.round(noise(j + i) * 5)
      const y = mid + Math.round((j - 2) * rect.height / unit / 4)
      pen.fillStyle = '#72d9c67f'
      pen.fillRect(x, y, length, 1)
      pen.fillRect(x - 4, y - 1, 3, 1)
      pen.fillStyle = '#d4fff4'
      pen.fillRect(x + Math.floor(length / 2), y, Math.ceil(length / 2), 1)
      pen.fillRect(x + length, y - 1, 3, 1)
      pen.fillRect(x + length + 2, y - 2, 1, 1)
    }
  })
}

let stop = () => {}
function show(effect) {
  stop()
  if (!effect) return
  const { fire, wind, at, until } = effect
  const elapsed = Date.now() - at, duration = until - at
  if (elapsed < 0 || elapsed >= duration || duration > 6500 || !(fire || wind && source === 'chat')) return
  const style = document.body.style
  const saved = { clipPath: style.clipPath, filter: style.filter, opacity: style.opacity, minHeight: style.minHeight }
  let canvas, frame, lastTick = -1, boxes = []
  const flights = wind && source === 'chat' ? gust(duration, elapsed) : []
  const timer = setTimeout(() => stop(), duration - elapsed)
  stop = () => {
    clearTimeout(timer)
    cancelAnimationFrame(frame)
    for (const { flight } of flights) flight.cancel()
    canvas?.remove()
    if (fire) Object.assign(style, saved)
    stop = () => {}
  }
  if (!fire && (!flights.length || reduced.matches)) return
  if (fire) style.minHeight = '100vh'
  if (!reduced.matches) {
    canvas = document.createElement('canvas')
    canvas.setAttribute('aria-hidden', 'true')
    canvas.style.cssText = 'position:fixed;top:0;left:0;z-index:2147483647;pointer-events:none;image-rendering:pixelated'
    // Outside the clipped subtree, including for the full-screen video source.
    document.documentElement.append(canvas)
  }
  function draw() {
    const now = Date.now()
    if (now >= until) return stop()
    frame = requestAnimationFrame(draw)
    const tick = Math.floor((now - at) / 55)
    if (tick === lastTick) return
    const p = clamp((now - at) / duration), returnPhase = clamp((p - .80) / .20)
    const plane = canvas && grid(canvas)
    if (fire) {
      const heat = clamp(p / .22) * (1 - returnPhase)
      style.filter = 'sepia(' + heat + ') saturate(' + (1 + 3 * heat) + ') hue-rotate(' + (-26 * heat) +
        'deg) brightness(' + (1 - .37 * heat) + ')'
      style.opacity = String(p >= .63 ? returnPhase : canvas ? 1 : 1 - clamp(p / .63))
      if (plane) {
        if (lastTick < 0 || tick % 3 === 0) boxes = surfaces()
        style.clipPath = burn(plane, boxes, p, tick)
      }
    }
    if (plane && flights.length) streaks(plane, flights, p)
    if (!fire && p > .34) cancelAnimationFrame(frame)
    lastTick = tick
  }
  draw()
}

function connect() {
  const ws = new WebSocket('ws://' + location.host + '/wire?kind=petfx')
  ws.onmessage = event => show(JSON.parse(event.data))
  ws.onclose = () => {
    stop()
    setTimeout(connect, 2000)
  }
}
if (['chat', 'alert', 'video', 'track', 'score'].includes(source)) connect()
