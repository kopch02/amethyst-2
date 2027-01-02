import { div, txt, sub, spread, row, button, icon } from './ui.js'
import { dockNames, tracks } from './core.mjs'
import { appearance, renderLines } from './chat-style.js'
import { screenChat } from './screen-chat.js'
import { observeTrack, renderTrack } from './track.js'
const root = document.querySelector('main'),
  args = new URLSearchParams(location.search)
const key = args.get('dock') || 'all',
  overlay = args.get('overlay')
let sock,
  up = false,
  paired = false,
  pending = false,
  s = {},
  tab = 'events',
  quickStamp
if (overlay) document.body.classList.add('overlay')
function send(text) {
  if (up && sock.readyState === 1) sock.send(text)
}
const screen = overlay === 'chat' ? screenChat(root) : null
if (screen && window.obsstudio) {
  // The Live filter and the game scenes share this one browser texture.
  // OBS sends scene changes even when this source stays visible throughout.
  let changed = false
  const scene = (info) => root.classList.toggle('intro-chat', info?.name === 'Заставка • kopch02')
  window.addEventListener('obsSceneChanged', (event) => {
    changed = true
    scene(event.detail)
  })
  // Keep the current mode through our own socket-recovery reload. With the
  // default OBS permissions initial scene lookup is not available.
  if (history.state?.introChat) {
    root.classList.add('intro-chat')
    history.replaceState(null, '')
  }
  window.obsstudio.getControlLevel?.((level) => {
    if (level >= 2 && !changed) window.obsstudio.getCurrentScene?.((info) => {
      if (!changed) scene(info)
    })
  })
}
const preview = !overlay && key === 'music' ? div('track-preview') : null
const idle = preview && sub('Сейчас ничего не играет')
if (preview) {
  preview.hidden = true
  observeTrack((track) => {
    renderTrack(preview, track)
    idle.hidden = !!track
  })
}
let screenConnected = false
function log(rows) {
  const lines = div('dockrows')
  renderLines(lines, rows, appearance(s.look), s.emotes)
  return lines
}
function musicControls(order) {
  const section = div('dockcurrent', txt('Заказная музыка'))
  if (!order) section.append(sub('Сейчас нет активного заказа'))
  else {
    section.append(sub(order.title))
    if (paired) {
      const { id, paused } = order
      section.append(row(
        button(paused ? 'Продолжить' : 'Пауза', () => send('music:' + (paused ? 'resume:' : 'pause:') + id),
          'primary', paused ? 'play' : 'pause'),
        button('Повторить', () => send('music:repeat:' + id), '', 'rewind'),
        button('Пропустить заказ', () => send('music:skip:' + id), '', 'skip'),
      ))
    }
  }
  return section
}
function draw() {
  if (screen) {
    screen.update(up ? s.overlay || [] : [], s.look, s.emotes)
    return
  }
  if (!overlay && key === 'quick') {
    const stamp = JSON.stringify([up, paired, pending, s.current, s.musicOrder])
    if (stamp === quickStamp) return
    quickStamp = stamp
  }
  root.replaceChildren()
  if (overlay) {
    if (!up) return
    if (overlay === 'alert' && s.current) {
      const { rule, picture, title, text } = s.current
      const alert = div('alert-bubble', txt(title), div('', text))
      alert.style.setProperty('--tone', rule.color)
      alert.style.fontSize = rule.scale + 'px'
      const family = ['Segoe UI', 'Verdana', 'Georgia', 'Tahoma', 'Consolas'][rule.font]
      if (family) alert.style.fontFamily = family + ',sans-serif'
      if (picture?.startsWith('data:image/png;base64,')) {
        const img = new Image()
        img.src = picture
        img.alt = ''
        if (rule.layout === 1) alert.append(img)
        else alert.prepend(img)
      }
      root.append(alert)
    }
    return
  }
  const name = dockNames[key] || 'Аметист'
  root.append(spread(row(icon('panels'), txt(name)), sub(up ? 'Подключено' : 'Нет связи')))
  if (!up) return
  if (preview) root.append(preview, idle)
  if (key === 'all')
    root.append(
      row(
        ...['events', 'chat', 'mix', 'state'].map((n) =>
          button(
            dockNames[n],
            () => {
              tab = n
              draw()
            },
            n === tab ? 'active' : 'flat',
          ),
        ),
      ),
    )
  const section = key === 'all' ? tab : key
  const events = s.history || []
  if (['quick', 'alert', 'all', 'events'].includes(key)) {
    if (s.current) {
      const id = s.current.id
      root.append(div('dockcurrent', txt(s.current.title, 'mint'), div('', s.current.text)))
      if (paired) root.append(button(key === 'quick' ? 'Пропустить оповещение' : 'Пропустить',
        () => send('skip:' + id), '', 'skip'))
    } else root.append(sub('Очередь пуста'))
  }
  if (section === 'quick') root.append(musicControls(s.musicOrder))
  if (['quick', 'all', 'events', 'alert', 'chat'].includes(key) && !paired) {
    root.append(
      button(
        pending ? 'Ожидает подтверждения' : 'Запросить управление',
        () => {
          if (!pending) {
            send('pair')
            pending = true
            draw()
            setTimeout(() => {
              pending = false
              draw()
            }, 30000)
          }
        },
        'flat',
        'shield',
      ),
    )
  }
  if (section === 'chat') {
    if (paired) root.append(button('Отдельное окно', () => send('openChat'), '', 'pop'))
    root.append(log((s.rows || []).slice(-30)))
  } else if (section === 'mix') {
    for (const [k, [a, b]] of Object.entries(s.levels || {}))
      root.append(spread(txt(tracks[k]), sub(a + '% у меня · ' + b + '% OBS')))
  } else if (['state', 'cat'].includes(section)) {
    for (const m of s.status || [])
      if (section === 'state' || m.key === 'cat') root.append(spread(txt(m.title), sub(m.text)))
  } else if (section !== 'quick') {
    const items = events.filter((x) => section === 'events' || x.kind === section)
    if (!items.length) root.append(sub('Событий пока нет'))
    for (const m of items) root.append(div('event', spread(txt(m.title), sub(m.state)), sub(m.text)))
  }
}
function connect() {
  sock = new WebSocket('ws://' + location.host + '/wire?kind=' + (overlay ? 'overlay' : 'dock'))
  sock.onopen = () => {
    // OBS keeps its browser open when Amethyst restarts. Pick up the new embedded files.
    if (screen && screenConnected) {
      if (root.classList.contains('intro-chat')) history.replaceState({ introChat: true }, '')
      location.reload()
      return
    }
    screenConnected = Boolean(screen)
    up = true
    draw()
  }
  sock.onmessage = (e) => {
    const m = JSON.parse(e.data)
    if (m.op === 'paired') {
      paired = m.accept
      pending = false
    } else s = m
    draw()
  }
  sock.onclose = () => {
    up = false
    paired = pending = false
    s = {}
    draw()
    setTimeout(connect, 2500)
  }
}
draw()
connect()
