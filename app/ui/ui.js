function el(tag, cl, txt) {
  const n = document.createElement(tag)
  if (cl) n.className = cl
  if (txt !== undefined) n.textContent = txt
  return n
}
const tree = (tag, cl, ...children) => {
  const e = el(tag, cl)
  e.append(...children.filter((c) => c !== null && c !== undefined))
  return e
}
const div = (cl, ...children) => tree('div', cl, ...children)
const span = (t, cl) => el('span', cl, t)
const txt = (t, cl) => el('b', cl, t)
const sub = (t, cl) => el('small', cl, t)
const paths = {
  music:
    'M9 18V5l12-3v13M9 18a3.5 2.8 0 1 1-7 0 3.5 2.8 0 0 1 7 0M21 15a3.5 2.8 0 1 1-7 0 3.5 2.8 0 0 1 7 0',
  voice: 'M3 10v4m4-8v12m5-16v20m5-15v10m4-8v6',
  skip: 'M5 5l11 7-11 7zM19 5v14',
  play: 'M6 4l13 8-13 8z',
  pause: 'M7 5h3v14H7zM15 5h3v14h-3z',
  send: 'M3 3l18 9-18 9 3-9zM6 12h15',
  down: 'M6 9l6 6 6-6',
  up: 'M5 5h14M6 14l6-6 6 6M12 8v13',
  back: 'M20 12H4m7-7-7 7 7 7',
  sound: 'M3 9h4l5-5v16l-5-5H3zM16 8q4 4 0 8M19 5q7 7 0 14',
  mute: 'M3 9h4l5-5v16l-5-5H3zM16 9l6 6m-6 0 6-6',
  heart: 'M12 21 3.8 13A5.65 5.65 0 0 1 12 5a5.65 5.65 0 0 1 8.2 8Z',
  follow: 'M3 20v-1a6 6 0 0 1 6-6h2a6 6 0 0 1 6 6v1M14 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M19 6v6m-3-3h6',
  gift: 'M3 8h18v5H3zM5 13v8h14v-8M12 8v13M12 8C1 8 6-4 12 8c6-12 11 0 0 0',
  check: 'M4 12l5 5L20 6',
  cross: 'M6 6l12 12M6 18 18 6',
  rewind: 'M3 10a9 9 0 1 1 .6 6M3 4v6h6',
  mic: 'M9 5a3 3 0 1 1 6 0v7a3 3 0 1 1-6 0zM5 11v1a7 7 0 1 0 14 0v-1M12 19v3',
  dial: 'M4 6h7m4 0h5M4 12h2m4 0h10M4 18h10m4 0h2M11 4v4h4V4zM6 10v4h4v-4zM14 16v4h4v-4z',
  smile: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM8 10v-.5M16 10v-.5M8 15q4 4 8 0',
  reply: 'M10 5 3 11l7 6v-4c5 0 8 .5 11 6 0-9-5-11-11-11Z',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0ZM15 15l6 6',
  trash: 'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15m-8 4v7m4-7v7',
  ban: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM5 5l14 14',
  clock: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 6v6l4 2',
  shield: 'M12 2l8 3v6q0 7-8 11-8-4-8-11V5zM8 11l3 3 5-6',
  star: 'm12 2 3.1 6.4 7 1-5.1 5 1.2 7L12 18l-6.2 3.4 1.2-7-5.1-5 7-1Z',
  plus: 'M12 4v16M4 12h16',
  list: 'M9 6h12M9 12h12M9 18h12M3 6h1m-1 6h1m-1 6h1',
  eye: 'M2 12Q12-4 22 12 12 28 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
}
function icon(key, w = 16) {
  const ns = 'http://www.w3.org/2000/svg',
    s = document.createElementNS(ns, 'svg'),
    p = document.createElementNS(ns, 'path')
  for (const [k, v] of Object.entries({
    width: w,
    height: w,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 1.8,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
  }))
    s.setAttribute(k, v)
  p.setAttribute('d', paths[key])
  s.append(p)
  return s
}
function button(label, fn, cl = '', sym = '', only = false) {
  const n = el('button', 'cursor-interaction ' + cl)
  n.type = 'button'
  n.setAttribute('aria-label', label)
  if (sym) n.append(icon(sym))
  if (only) n.setAttribute('title', label)
  else n.append(document.createTextNode(label))
  n.onclick = fn
  return n
}
function pressed(n, v) {
  n.setAttribute('aria-pressed', String(v))
  return n
}

Object.assign(paths, {
  home: 'M3 11 12 3 21 11V21H14V14H10V21H3Z',
  chat: 'M4 4h16v13H9l-5 4zM8 9h8M8 13h5',
  pop: 'M14 3h7v7M21 3 10 14M10 5H3v16h16v-7',
  paw: 'M7 14q5-7 10 0c7 9-3 6-5 6s-12 3-5-6ZM4 8a2 2 0 1 1 0 4 2 2 0 1 1 0-4M20 8a2 2 0 1 1 0 4 2 2 0 1 1 0-4M9 3a2 2 0 1 1 0 4 2 2 0 1 1 0-4M15 3a2 2 0 1 1 0 4 2 2 0 1 1 0-4',
  cat: 'M3 10V3l6 4h6l6-4v7q4 12-9 12T3 10M8 13h1m6 0h1m-5 3 1 1 1-1',
  panels: 'M3 4h18v16H3zM14 4v16M3 10h11',
  layers: 'M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5',
  picture: 'M3 4H21V20H3ZM3 16l5-5 5 5 3-3 5 5M16 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
  undo: 'M9 5 3 11l6 6M3 11h11q7 0 7 8',
  redo: 'M15 5l6 6-6 6m6-6H10q-7 0-7 8',
  grid: 'M3 3h18v18H3zM3 9h18M3 15h18M9 3v18M15 3v18',
  screen: 'M2 4H22V18H2zM12 18v3M8 21h8',
  copy: 'M8 8h13v13H8zM15 5V3H3v12h2',
  pin: 'M7 3h10l-1 9 4 3H4l4-3zM12 15v7',
  exit: 'M10 4H4v16h6M9 12h12m-5-5 5 5-5 5',
  spark: 'M11 3l2 6 6 2-6 2-2 7-2-7-6-2 6-2zM19 3v4m-2-2h4',
  stop: 'M5 5h14v14H5Z',
})
function logo() {
  return document.querySelector('#mark')?.content.firstElementChild.cloneNode(true) || icon('spark', 22)
}
const row = (...c) => div('row', ...c),
  spread = (...c) => div('spread', ...c)
const native = window.chrome?.webview
const send = (op, data = {}) => native?.postMessage({ op, ...data })
const onMessage = (fn) => native?.addEventListener('message', (e) => fn(e.data))
export {
  el,
  tree,
  div,
  span,
  txt,
  sub,
  paths,
  icon,
  button,
  pressed,
  logo,
  row,
  spread,
  native,
  send,
  onMessage,
}
