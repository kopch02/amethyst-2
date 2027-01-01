import { scoreIds, scoreView } from './score.mjs'
import { renderScore } from './score-art.js'

const query = new URLSearchParams(location.search)
const item = query.get('item')
const root = document.createElement('div')
document.body.append(root)

function connect(kind, update, closed) {
  const ws = new WebSocket('ws://' + location.host + '/wire?kind=' + kind)
  ws.onmessage = event => update(JSON.parse(event.data), ws)
  ws.onclose = () => {
    closed()
    setTimeout(() => connect(kind, update, closed), 1800)
  }
}

// Only the running clock needs a wake-up. Recalculate from its absolute
// deadline after a throttled frame, rather than counting missed ticks.
function layer(host, id) {
  let wake
  return look => {
    clearTimeout(wake)
    if (!look?.clock) return renderScore(host, look)
    const timer = look.clock
    const state = { items: { [id]: look }, timer }
    function tick() {
      const now = Date.now()
      renderScore(host, scoreView(state, id, now))
      const left = timer.deadline - now
      if (timer.status === 'running' && (left > 0 || timer.mode === 'overtime'))
        wake = setTimeout(tick, ((left % 1000 + 1000) % 1000) || 1000)
    }
    tick()
  }
}

function source(id) {
  root.id = 'score-source'
  const draw = layer(root, id)
  let current
  function resize() {
    if (!current) return
    const scale = Math.min(1, innerWidth / current.width, innerHeight / current.height)
    root.style.transform = 'scale(' + scale + ')'
  }
  function update(data) {
    current = data
    root.hidden = !data
    if (!data) return draw(null)
    root.style.width = data.width + 'px'
    root.style.height = data.height + 'px'
    resize()
    draw(data)
  }
  window.addEventListener('resize', resize)
  connect('score&item=' + id, update, () => update(null))
}

function stage() {
  root.id = 'score-stage'
  const layers = new Map()
  const seen = new Set()
  const playing = new Set()
  let layout
  function resize() {
    if (!layout) return
    const { width, height } = layout
    const scale = Math.min(innerWidth / width, innerHeight / height)
    const x = (innerWidth - width * scale) / 2
    const y = (innerHeight - height * scale) / 2
    root.style.transform = `translate(${x}px, ${y}px) scale(${scale})`
  }
  function sound({ id, url, volume }) {
    if (seen.has(id)) return
    seen.add(id)
    if (seen.size > 512) seen.delete(seen.values().next().value)
    const cue = new Audio(url)
    playing.add(cue)
    cue.volume = volume / 100
    cue.onended = cue.onerror = () => playing.delete(cue)
    cue.play().catch(() => playing.delete(cue))
  }
  function update(data) {
    if (data?.op === 'scoreSound') return sound(data)
    layout = data
    root.hidden = !data
    if (layout) {
      root.style.width = layout.width + 'px'
      root.style.height = layout.height + 'px'
      resize()
    }
    // Keep the node and its CSS animations when only position or scale changes.
    scoreIds.forEach((id, index) => {
      const look = layout?.items[id]
      let slot = layers.get(id)
      if (!look) {
        if (slot) {
          slot.draw(null)
          slot.host.remove()
          layers.delete(id)
        }
        return
      }
      if (!slot) {
        const host = document.createElement('div')
        host.dataset.stageId = id
        host.style.zIndex = index
        root.append(host)
        slot = { host, draw: layer(host, id) }
        layers.set(id, slot)
      }
      slot.host.style.transform = `translate(${look.x}px, ${look.y}px) scale(${look.scale})`
      slot.draw(look)
    })
  }
  window.addEventListener('resize', resize)
  connect('score&item=stage', update, () => {
    update(null)
    for (const cue of playing) cue.pause()
    playing.clear()
  })
}

async function dock() {
  document.documentElement.classList.remove('score-source')
  document.body.className = 'score-dock'
  const css = document.createElement('link')
  css.rel = 'stylesheet'
  css.href = 'score-panel.css'
  document.head.append(css)
  const offline = document.createElement('div')
  offline.id = 'score-offline'
  offline.textContent = 'Подключение к «Аметисту»…'
  root.before(offline)
  root.id = 'score-panel'
  const { mountScorePanel } = await import('./score-panel.js')
  let panel, socket, state, paired = false
  function command(action) {
    if (socket?.readyState !== WebSocket.OPEN) return
    if (action.op === 'pair') socket.send('pair')
    else if (paired) socket.send('score:' + JSON.stringify(action))
  }
  connect('scoreDock', (data, ws) => {
    socket = ws
    if (data.op === 'paired') {
      paired = data.accept
      if (!paired) offline.textContent = 'Запрос отклонён. Повторите через 30 секунд.'
    } else state = data
    offline.hidden = data.op !== 'paired' || paired
    if (!state) return
    panel ??= mountScorePanel(root, { dock: true, command })
    panel(state, paired)
  }, () => {
    socket = state = null
    paired = false
    panel?.dispose()
    panel = null
    root.replaceChildren()
    offline.textContent = 'Нет связи с «Аметистом». Переподключение…'
    offline.hidden = false
  })
}
if (scoreIds.includes(item)) source(item)
else if (!item && query.get('dock') === '1') dock()
else if (!location.search) stage()
