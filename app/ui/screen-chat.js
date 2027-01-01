// The original OBS viewport, fed by Amethyst rather than a second Twitch connection.
import { div } from './ui.js'
import { appearance, messageLine } from './chat-style.js'

const palette = [
  '#FF4A4A', '#FF7F50', '#FFB000', '#54C45E', '#2EC4B6', '#4AA8FF',
  '#6C7BFF', '#B47BFF', '#FF6FCB', '#E0A86B', '#7FD1AE', '#9CCC65',
]
function colorFromName(name) {
  let h = 0
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0
  return palette[Math.abs(h) % palette.length]
}

function styleScreen(host, look) {
  host.dataset.layout = look.layout
  host.dataset.panel = look.panel
  host.classList.toggle('outline', look.outline)
  host.classList.toggle('fade-top', look.fade)
  host.classList.toggle('stripe', look.rows)
  host.style.fontFamily = look.family || 'Segoe UI'
  host.style.textAlign = look.align
  host.style.color = look.fg
  host.style.setProperty('--font-size', look.font + 'px')
  host.style.setProperty('--leading', String(look.line / 100))
  const scaled = look.font * 1.55
  host.style.setProperty('--emoji', (look.size === Math.round(scaled) ? scaled : look.size) + 'px')
  host.style.setProperty('--screen-gap', look.gap + 'px')
  host.style.setProperty('--chat-bg', look.bg + Math.round(look.opacity * 255 / 100).toString(16).padStart(2, '0'))
}

export function screenChat(host) {
  const stack = div('screen-stack')
  host.classList.add('screen-chat')
  host.replaceChildren(stack)
  const lines = new Map()
  let previousStyle, timer
  function update(rows, values, emotes) {
    const look = appearance(values, true)
    const style = JSON.stringify(look)
    let changed = style !== previousStyle
    if (changed) styleScreen(host, look)
    previousStyle = style
    const lifetime = look.lifetime * 1000
    const fade = look.animate ? 600 : 0
    const shown = rows.slice(-look.limit)
    function draw() {
      clearTimeout(timer)
      const now = Date.now()
      const keep = new Map()
      let next = Infinity
      for (const [i, msg] of shown.entries()) {
        const expires = lifetime && msg.at ? msg.at + lifetime : Infinity
        if (now >= expires + fade) continue
        const id = msg.seq ?? i
        // Unrelated alerts, volume changes and repeated snapshots leave existing DOM intact.
        const content = JSON.stringify([msg, msg.text.split(/\s+/).map((token) => emotes?.[token])])
        let item = lines.get(id)
        if (!item || item.content !== content || changed) {
          const line = messageLine(msg.color ? msg : { ...msg, color: colorFromName(msg.name) }, look, emotes)
          if (msg.action) line.classList.add('action')
          if (!item && look.animate && (!msg.at || now - msg.at < 1000)) line.classList.add('in')
          if (item) item.node.replaceWith(line)
          item = { node: line, content }
          lines.set(id, item)
        }
        keep.set(id, item.node)
        if (now >= expires) {
          item.node.classList.add('out')
          next = Math.min(next, expires + fade)
        } else next = Math.min(next, expires)
      }
      for (const [id, item] of lines) {
        if (keep.has(id)) continue
        item.node.remove()
        lines.delete(id)
      }
      let cursor = stack.firstChild
      for (const node of keep.values()) {
        if (node !== cursor) stack.insertBefore(node, cursor)
        cursor = node.nextSibling
      }
      changed = false
      if (Number.isFinite(next)) timer = setTimeout(draw, Math.max(1, next - now))
    }
    draw()
  }
  return { update, dispose() { clearTimeout(timer); lines.clear(); stack.remove() } }
}

// Scale a full-size viewport, never reflow its messages to the width of the preview pane.
export function screenPreview(stage, scaleLabel) {
  const surface = div('screen-surface')
  const host = div('preview-output')
  surface.append(host)
  stage.append(surface)
  let width = 670, height = 600
  const screen = screenChat(host)
  function resize() {
    const k = Math.min(1, stage.clientWidth / width, stage.clientHeight / height)
    surface.style.width = width + 'px'
    surface.style.height = height + 'px'
    surface.style.transform = 'translate(-50%, -50%) scale(' + k + ')'
    if (scaleLabel) scaleLabel.textContent = Math.round(k * 100) + '%'
  }
  const observer = new ResizeObserver(resize)
  observer.observe(stage)
  resize()
  return {
    update: screen.update,
    size(w, h) { width = w; height = h; resize() },
    dispose() { observer.disconnect(); screen.dispose(); surface.remove() },
  }
}
