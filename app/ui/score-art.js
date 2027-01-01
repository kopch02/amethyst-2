// Shared by the editor and each independent browser source. All SVG markup is
// generated from fixed shapes, theme constants and numbers. Names are text nodes.
export const scorePalette = {
  1: { background: '#0a090b', color: '#fff8ef', accent: '#e3242a', font: 'Bahnschrift, sans-serif' },
  2: { background: '#24131e', color: '#fff1d2', accent: '#d8ad67', font: 'Georgia, serif' },
  3: { background: '#090912', color: '#f9f6ff', accent: '#bf99ff', font: 'Bahnschrift, sans-serif' },
  4: { background: '#101127', color: '#ebe4ff', accent: '#c4bcff', font: 'Segoe UI, sans-serif' },
  5: { background: '#fff2dc', color: '#522437', accent: '#ad435f', font: 'Segoe UI, sans-serif' },
  6: { background: '#dae3f1', color: '#101426', accent: '#44258c', font: 'Bahnschrift, sans-serif' },
  7: { background: '#fff0d3', color: '#462819', accent: '#f18b23', font: 'Trebuchet MS, sans-serif' },
}

const repeat = (count, draw) => Array.from({ length: count }, (_, i) => draw(i)).join('')
const shape = (path, fill = 'currentColor') => `<path fill="${fill}" d="${path}"/>`
const dot = (x, y, r, color) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${color}"/>`
function gradient(id, ...colors) {
  return `<linearGradient id="${id}" x2="0" y2="1">${colors.map((color, i) =>
    `<stop offset="${i / (colors.length - 1)}" stop-color="${color}"/>`).join('')}</linearGradient>`
}

// Unique references allow several instances of one motif in the same preview.
let serial = 0
function svg(viewBox, body, className = '') {
  const prefix = 'score' + ++serial + '-'
  const drawing = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  drawing.setAttribute('viewBox', viewBox)
  drawing.setAttribute('aria-hidden', 'true')
  drawing.setAttribute('class', className)
  drawing.innerHTML = body.replaceAll('id="', 'id="' + prefix).replaceAll('url(#', 'url(#' + prefix)
  return drawing
}

// Repeatable dry-brush edges. The seed belongs to the design, not to the slot.
function brush(w, h, silver) {
  let seed = 907
  const rand = () => (seed = seed * 16807 % 2147483647) / 2147483647
  const side = Math.min(w * .108, h * .37)
  const edge = (left) => repeat(35, i => {
    const t = (left ? 34 - i : i) / 34
    const x = (left ? side * .18 : w - side) + (1 - t) * side * .55 + side * (.27 - rand() * .54)
    return `L${x.toFixed(1)} ${(h * (.11 + t * .78)).toFixed(1)}`
  })
  const horizontal = (top) => repeat(32, i => {
    const x = side + (w - side * 2) * (top ? i : 31 - i) / 31
    return `L${x.toFixed(1)} ${(h * ((top ? .10 : .9) + (rand() - .5) * .03)).toFixed(1)}`
  })
  const path = `M${side} ${h * .1}${horizontal(true)}${edge(false)}${horizontal(false)}${edge(true)}Z`
  const flecks = repeat(58, i => {
    const x = i < 29 ? rand() * side * 1.15 : w - side * (1.15 - rand())
    const y = (.07 + rand() * .86) * h
    return `M${x.toFixed(1)} ${y.toFixed(1)}l${(i < 29 ? 1 : -1) * Math.round(side * (rand() + .25))} ${(rand() * 4 - 2).toFixed(1)}l0 ${(rand() * 3).toFixed(1)}z`
  })
  return shape(path) + `<g opacity=".82">${shape(flecks)}</g>` + (silver ?
    `<defs>${gradient('steel', '#586887', '#ffffff', '#617497', '#ffffff')}</defs>
    <path d="${path}" fill="url(#steel)" opacity=".34"/>` : '')
}

function frame(theme, w, h) {
  if (theme === 1 || theme === 6) return brush(w, h, theme === 6)
  const u = Math.min(w / 3, h)
  const outline = (x, y, r, stroke, weight, fill) =>
    `<rect x="${x}" y="${y}" width="${w - x * 2}" height="${h - y * 2}" rx="${r}"
      stroke="${stroke}" stroke-width="${weight}" fill="${fill}"/>`
  if (theme === 2) {
    const x = u * .04, y = h * .13, r = u * .13
    const corner = `M${x + r} ${y}H${w - x - r}q1 ${r} ${r} ${r}V${h - y - r}q-${r} 0 -${r} ${r}
      H${x + r}q-1 -${r} -${r} -${r}V${y + r}q${r} 0 ${r} -${r}Z`
    return `<defs>${gradient('gold', '#ecc983', '#88633f', '#e7cc88')}</defs>
      <path d="${corner}" fill="currentColor" stroke="url(#gold)" stroke-width="${u * .028}"/>
      <path d="M${w - u * .35} ${h / 2}l${u * .08} -${u * .08}l${u * .08} ${u * .08}l-${u * .08} ${u * .08}z" fill="url(#gold)"/>`
  }
  if (theme === 3) return outline(.09*u, .13*h, u*.34, '#55536c', .018*u, 'currentColor')
  if (theme === 7) {
    return outline(.062*u, .136*h, .36*h, '#fff8e9', .105*u, 'currentColor') +
      outline(.062*u, .136*h, .36*h, '#593224', .046*u, 'none') +
      outline(.114*u, .188*h, .32*h, '#ebbd81', .016*u, 'none')
  }
  const moon = theme === 4
  return `<defs>${gradient('rim', ...(moon ? ['#d7dcff', '#6570a0', '#9994c8'] : ['#d27a82', '#f3aa94', '#a65664']))}
    <linearGradient id="wash">${moon ?
      '<stop stop-color="#96abff" stop-opacity=".24"/><stop offset=".5" stop-color="#6f7ce8" stop-opacity="0"/><stop offset="1" stop-color="#96abff" stop-opacity=".2"/>' :
      '<stop stop-color="#ffe2c6" stop-opacity="0"/><stop offset=".65" stop-color="#f8a5ae" stop-opacity="0"/><stop offset="1" stop-color="#ec7e90" stop-opacity=".66"/>'}
    </linearGradient></defs>` +
    outline(.04*u, .12*h, .38*h, 'url(#rim)', u * .026, 'currentColor') +
    outline(.06*u, .14*h, .36*h, 'none', 0, 'url(#wash)')
}

function scratches(silver) {
  const clip = 'M4 88L35 48L31 52L46 33L44 39L73 11L58 34L63 31L26 69L31 61Z M15 97L51 48L48 55L79 17L75 24L94 3L69 38L72 31L50 62L50 58Z M44 87L53 72L50 76L74 44L71 53L96 26L86 43L87 38Z'
  return `<defs>${gradient('scar', ...(silver ? ['#250d5b', '#55359d', '#180933'] : ['#b3050b', '#ff3b32', '#94000a']))}</defs>
    <path fill="url(#scar)" d="${clip}" stroke="${silver ? '#98befc' : '#520709'}" stroke-width="${silver ? 2 : .65}"/>
    <path d="M13 78L47 36M22 96L78 25M49 85L85 42" stroke="${silver ? '#eaebff' : '#ff5736'}" stroke-width="1"/>`
}

const claw = `<defs>${gradient('talon','#c1efff','#4595ef','#1a1135','#7746c9','#200e3e')}
  ${gradient('edge','#efffff','#5b89ff','#af54f1')}</defs>
  <g stroke="#0a071a" stroke-width="2" fill="url(#talon)">
    <path d="M8 62Q-1 35 50 2L27 29Q39 16 69 11Q32 26 31 43Z"/>
    <path d="M24 89Q-22 35 54 41Q26 46 25 61L33 66Z"/>
    <path d="M18 61Q25 57 41 68L66 96Q43 79 21 75Z"/>
  </g><path fill="none" stroke="url(#edge)" stroke-width="1.7" d="M5 57Q6 30 47 5L31 22M20 40Q41 16 63 13M12 54Q19 37 51 41M33 66L61 91M19 54L14 71L23 87"/>`

function flower(light) {
  const bloom = `<g transform="translate(48 43)">
    ${repeat(5, i => `<g transform="rotate(${i * 72 + 9})">
      <path d="M0 0C-34 -12 -15 -45 -2 -32Q9 -43 15 -31Q24 -10 0 0Z" fill="url(#petal)" stroke="${light ? '#b96761' : '#530e1d'}"/>
      <path d="M-5 -3Q-19 -12 -12 -28M2 -5L8 -24M4 -7Q13 -15 12 -23" stroke="${light ? '#f5ead1' : '#ffae7a'}" stroke-opacity=".46" fill="none"/>
    </g>`)}
    ${dot(0,0,9,'#7f361a')}
    ${repeat(13, i => `<g transform="rotate(${i * 27.69})"><path d="M0 0L-3 -${11 + i % 4}" stroke="#cf8737"/>${dot(-3, -11 - i % 4, 1.65, '#ffe988')}</g>`)}
    ${dot(0,0,4,'#e7a43c')}</g>`
  return `<defs>
    ${gradient('petal', ...(light ? ['#fff8e9','#ffb9b6','#dc5b73'] : ['#b95659','#742134','#390b21']))}
    ${gradient('leaf', ...(light ? ['#dfbf7d','#918a42','#6e662a'] : ['#bba46d','#686137','#282419']))}
    </defs>
    ${repeat(4, i => `<g transform="translate(48 48) rotate(${[8,66,119,155][i]})">
      <path d="M0 0Q15 -20 51 3Q27 17 0 0Z" fill="url(#leaf)" stroke="#66522c"/>
      <path d="M1 0Q23 -4 49 3L30 3L22 7M33 1L23 -6" stroke="#fff5be" stroke-opacity=".55" fill="none"/>
    </g>`)}
    ${bloom}
    ${light ? `<g transform="translate(41 37) scale(.52)">${bloom}</g>` : ''}`
}

const stars = `<g fill="#e1dcff">${repeat(3, i =>
  `<path transform="translate(${[61,23,70][i]} ${[20,57,79][i]}) scale(${[1,.76,.53][i]})" d="M0 -19L4 -4L17 0L4 4L0 19L-4 4L-17 0L-4 -4Z"/>`
)}</g>`
function moon(n) {
  const orbit = n === 0
  const side = n % 3
  const shadow = !orbit && side !== 2
  return `<defs>
    <radialGradient id="lunar" cx="30%" cy="25%" r="80%"><stop stop-color="#fff5ee"/><stop offset=".6" stop-color="#bbb7d6"/><stop offset="1" stop-color="#575678"/></radialGradient>
    <mask id="phase">${dot(50,50,37,'white')}${shadow ? dot(side ? 33 : 67, 45, 37, 'black') : ''}</mask>
    </defs>
    <g mask="url(#phase)">${dot(50,50,37,'url(#lunar)')}
    <g opacity=".23">${repeat(32, i => dot(16 + i * 41 % 69, 15 + i * 26 % 72, i * 11 % 7 + 1, i % 3 ? '#484572' : 'white'))}</g>
    <circle cx="50" cy="50" r="36" fill="none" stroke="#fff6f4" stroke-width="1.5"/></g>
    ${orbit ? '<path fill="none" stroke="#d3cef4" stroke-width="1.7" d="M14 55C-44 111 143 37 84 32"/>' : ''}`
}

// All coats share one outline so the label does not shift when the cat changes.
const coats = [
  ['#fff8ed', '#f79832', '#302531', '#d09034'],
  ['#c3b9b7', '#746669', '#746669', '#94b86a'],
  ['#ffbd60', '#d9681e', '#d9681e', '#9c6131'],
  ['#3d3743', '#282233', '#282233', '#fbb443'],
  ['#fffcfa', '#fff1df', '#fff1df', '#66beda'],
  ['#e7c7a6', '#503730', '#503730', '#68cbfa'],
  ['#fffaf3', '#322a2b', '#322a2b', '#93b461'],
]
function cat(n) {
  const [base, left, right, iris] = coats[n - 1]
  const ink = '#41261d'
  const pale = n === 4 || n === 6
  const ear = 'M13 44Q12 23 19 10Q23 3 43 26L37 39Z'
  const face = 'M7 56C9 31 33 23 50 23C70 23 91 34 93 56Q98 88 50 90Q2 88 7 56Z'
  const mirror = (i) => i ? 'translate(100 0) scale(-1 1)' : ''
  const patches = n === 1 || n === 7
  const pattern = patches ? repeat(2, i =>
    `<path transform="${mirror(i)}" fill="${i ? right : left}" d="M3 62Q31 62 44 31L53 20H0Z"/>`) :
    n === 6 ? '<ellipse cx="50" cy="57" rx="38" ry="28" fill="url(#mask)"/>' :
    n === 5 ? '' : `<path fill="${left}" d="M31 19Q35 55 42 21L47 20Q50 62 55 20L60 23Q63 52 70 17Z M2 54L24 58L6 62L22 66L10 73Z M98 54L76 58L94 62L78 66L90 73Z"/>`
  const eye = n === 1 || n === 7 ?
    '<path d="M25 55Q32 44 39 55" stroke="#2b1817" fill="none" stroke-width="4" stroke-linecap="round"/>' :
    `<g>${dot(32,53,8.2,'#24151b')}${dot(32,53,6.6,iris)}${dot(32,52,5,'#20151d')}${dot(29,50,2.4,'#fff')}${dot(34,55,1,'#fff')}</g>`
  return `<defs>
    <clipPath id="face">${shape(face)}</clipPath>
    <radialGradient id="mask"><stop stop-color="#31262b"/><stop offset=".72" stop-color="#57382d"/><stop offset="1" stop-color="#af8764"/></radialGradient>
    ${gradient('fur',base,base,n === 4 ? '#282232' : n === 3 ? '#eb8a29' : '#edc7a1')}
    </defs>
    ${repeat(2, i => `<g transform="${mirror(i)}"><g class="score-ear">
      <path d="${ear}" fill="${i ? right : left}" stroke="#fff9e9" stroke-width="10"/>
      <path d="${ear}" fill="${i ? right : left}" stroke="${ink}" stroke-width="3"/>
      <path d="M19 37Q18 20 23 15L35 28Z" fill="#ef8d85"/>
    </g></g>`)}
    <path d="M7 56Q3 88 50 90Q97 88 93 56" stroke="#fff9e9" stroke-width="10" fill="none"/>
    <path d="${face}" fill="url(#fur)"/>
    <g clip-path="url(#face)">${pattern}</g>
    <path d="${face}" fill="none" stroke="${ink}" stroke-width="2.8"/>
    ${repeat(2, i => `<g transform="${mirror(i)}">
      <ellipse cx="24" cy="65" rx="8.5" ry="4.3" fill="#f98379" opacity=".8"/>
      <path d="M23 63L4 59M24 67L3 68M24 70L8 76" stroke="${pale ? '#efc3a9' : ink}" stroke-width="1.45" stroke-linecap="round"/>
      <g class="score-eyes">${eye}</g>
    </g>`)}
    ${[1,3,7].includes(n) ? '<path d="M41 65Q51 86 59 65L50 62Z" fill="#fd8277" stroke="#56201d" stroke-width="2"/>' : ''}
    <path d="M40 64Q45 70 50 62Q55 70 60 64" fill="none" stroke="${pale ? '#ffeece' : ink}" stroke-width="2.2" stroke-linecap="round"/>
    <path d="M46 59Q50 57 54 59Q50 66 46 59" fill="#f77472" stroke="${ink}"/>`
}

const paw = `<g fill="currentColor">
  <ellipse cx="19" cy="42" rx="11" ry="14" transform="rotate(-22 19 42)"/>
  <ellipse cx="81" cy="42" rx="11" ry="14" transform="rotate(22 81 42)"/>
  <ellipse cx="37" cy="22" rx="11" ry="15"/><ellipse cx="63" cy="22" rx="11" ry="15"/>
  <path d="M50 41Q65 40 77 69Q85 100 50 88Q15 100 23 69Q35 41 50 41Z"/></g>`
const hourglass = `<g fill="none" stroke="currentColor" stroke-width="5.6" stroke-linejoin="round">
    <path d="M22 9H78V15H22ZM22 85H78V91H22ZM28 16C28 42 46 41 46 50S28 58 28 84M72 16C72 42 54 41 54 50S72 58 72 84"/>
    </g>${shape('M35 78L50 63L65 78ZM39 33L50 44L61 33Z')}`
const hook = shape('M63 1V9C48 12 50 30 63 32V66C63 86 35 93 27 72L37 74L19 48C-3 100 70 117 73 66V31C87 24 83 11 71 9V1ZM67 15A6 6 0 1 1 67 27A6 6 0 0 1 67 15Z')
const runner = dot(65,13,9.5,'currentColor') + shape('M46 21L60 25L71 43L84 34Q90 31 90 40L74 55Q69 58 58 46L51 56L69 65Q75 69 70 77L59 97L48 94L57 73L39 66L29 78L4 89L2 78L22 68L32 51L43 32L29 32L18 45Q11 47 11 39L22 23Q24 20 30 20Z')

// Matte the original PNGs at runtime. The generator is dark ink on a light
// checkerboard. Only the pale pixels of the skull are opaque on its black matte.
function original(killer) {
  const matrix = killer ? '1.14 0 0 0 -0.07' : '-3.6 0 0 0 3.34'
  return `<defs><filter id="ink" color-interpolation-filters="sRGB">
    <feColorMatrix type="matrix" values="0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 ${matrix}" result="ink"/>
    ${killer ? '' : '<feFlood flood-color="currentColor"/><feComposite in2="ink" operator="in"/>'}
    </filter></defs>
    ${killer ? shape('M95 11L135 21L161 47L175 74L168 131L176 134L176 158L151 180L136 173L134 202L116 225L110 215L77 214L66 221L57 201L56 166L36 172L17 165L10 138L23 125L16 73L29 43L61 19Z','#131016') : ''}
    <image filter="url(#ink)" href="score-${killer ? 'killer' : 'generator'}.png" width="${killer ? 201 : 142}" height="${killer ? 241 : 145}"/>`
}

function div(name) {
  const node = document.createElement('div')
  node.className = 'score-' + name
  return node
}

function compose(root, { width: w, height: h, theme, id, killer, cat: coat }) {
  const card = div('art')
  card.style.width = w + 'px'
  card.style.height = h + 'px'
  card.style.setProperty('--score-delay', '-' + coat * .71 + 's')
  const base = svg(`0 0 ${w} ${h}`, frame(theme, w, h), 'score-paper')
  const lane = div('window')
  const label = div('ink')
  lane.append(label)
  card.append(base)
  const timer = id === 'timer'
  const name = id.startsWith('name')
  const icon = timer || !name || killer
  // Scale ornaments with height, capping them on narrow cards to leave room for text.
  const unit = Math.min(h, w / (name ? 2.45 : timer ? 3.3 : 2))
  let left = .23, right = .23
  function place(content, x, size, className = '', view = '0 0 100 100') {
    const drawing = svg(view, content, 'score-motif ' + className)
    drawing.style.width = drawing.style.height = unit * size + 'px'
    drawing.style.left = unit * x + 'px'
    card.append(drawing)
    return drawing
  }

  if (theme === 1 || theme === 6) {
    if (!timer) {
      const size = killer ? .71 : name ? .86 : .48
      const x = killer ? w / unit - size - .02 : .01
      place(scratches(theme === 6), x, size, 'score-sheen')
      if (killer) right = size + .1
      else left = name ? .92 : .38
    }
    if (timer) { left = .19; right = .32 }
  }
  if (theme === 2 || theme === 5) {
    if (!icon) {
      place(flower(theme === 5), .01, .98, 'score-bloom')
      left = 1.02
    }
    right = theme === 2 ? .46 : .34
  }
  if (theme === 3) {
    const size = name ? .97 : .55
    place(claw, 0, size, 'score-sheen')
    place(`<g transform="translate(100 0) scale(-1 1)">${claw}</g>`, w / unit - size, size, 'score-sheen')
    left = right = size * .72
    if (killer) left -= .21
    else if (timer) left -= .1
  }
  if (theme === 4) {
    if (!icon) {
      place(moon(coat), .04, .81, 'score-moon')
      left = .9
    }
    if (name) {
      place(stars, w / unit - .67, .46, 'score-stars')
      right = .73
    }
  }
  if (theme === 7 && !icon) {
    place(cat(coat), 0, 1, 'score-cat')
    left = 1.03
    right = .28
  }
  if (killer) {
    place(original(true), theme === 3 ? left : .08, .93, 'score-symbol', '4 8 220 220')
    left = (theme === 3 ? left : .08) + .92
  } else if (timer) {
    const mark = theme === 7 ? paw : theme === 4 ? moon(0) : theme === 5 ? flower(true) : hourglass
    place(mark, left - .06, .62, 'score-clock')
    left += .62
  } else if (!name) {
    if (id === 'generators')
      place(original(false), left, .74, 'score-symbol score-generator', '10 24 105 105')
    else place(id === 'hooks' ? hook : runner, left, .67, 'score-symbol')
    left += .77
  }

  lane.style.left = Math.round(left * unit) + 'px'
  lane.style.right = Math.round(right * unit) + 'px'
  card.append(lane)
  let progress
  if (timer) {
    const rail = div('meter')
    rail.style.left = lane.style.left
    rail.style.right = lane.style.right
    progress = div('progress')
    rail.append(progress)
    card.append(rail)
    card.classList.add('score-timed')
  }
  root.replaceChildren(card)

  // Measurements use local CSS pixels, independent of the OBS/preview transform.
  // Watching the ink also catches font changes and initially hidden previews.
  const measure = () => {
    const overflow = label.offsetWidth - lane.clientWidth
    if (overflow <= 0 || !lane.clientWidth) {
      label.classList.remove('score-scroll')
      return
    }
    label.style.setProperty('--score-travel', -overflow + 'px')
    label.style.setProperty('--score-period', Math.max(3, overflow / 43 + 1.5) + 's')
    label.classList.add('score-scroll')
  }
  const observer = new ResizeObserver(measure)
  observer.observe(lane)
  observer.observe(label)
  return { card, base, label, progress, observer, measure }
}

const cache = new WeakMap()
export function renderScore(root, item) {
  if (!root) return
  let view = cache.get(root)
  const key = item && [item.id, item.theme, item.width, item.height, item.cat, item.killer].join('/')
  if (!item || view?.key !== key || view?.card !== root.firstChild) {
    view?.observer.disconnect()
    if (!item) {
      cache.delete(root)
      root.replaceChildren()
      return
    }
    view = compose(root, item)
    view.key = key
    cache.set(root, view)
  }
  const { card, base, label, progress } = view
  const palette = scorePalette[item.theme]
  const light = item.theme > 4
  const phase = item.phase || 'normal'
  const signal = phase === 'warning' ? (light ? '#b40020' : '#ff464f') :
    phase === 'overtime' ? (light ? '#a54000' : '#ffb24c') : ''
  base.style.color = item.background || palette.background
  base.style.opacity = item.opacity / 100
  card.style.color = signal || item.color || palette.color
  card.style.setProperty('--score-accent', signal || palette.accent)
  card.dataset.phase = phase
  card.classList.toggle('score-animated', !!item.animated)
  card.classList.toggle('score-light', light)
  label.style.fontFamily = item.font || palette.font
  label.style.fontSize = item.size + 'px'
  if (label.textContent !== item.text) {
    label.textContent = item.text
    // Equal-width replacements may not trigger a resize. Start a new name at its beginning.
    if (!progress) {
      view.measure()
      for (const motion of label.getAnimations()) motion.currentTime = 0
    }
  }
  if (progress) progress.style.transform = 'scaleX(' + (item.progress ?? 1) + ')'
}
