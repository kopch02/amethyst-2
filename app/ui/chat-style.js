import { el, div, span, sub, button, icon } from './ui.js'

export const presets = {
  classic: { name: 'Классика', family: 'Segoe UI', font: 16, bg: '#171b1f', panel: 'window', opacity: 100, gap: 5 },
  bubbles: { name: 'Дымка', family: 'Segoe UI', font: 23, bg: '#171619', panel: 'messages', opacity: 68, gap: 5 },
  journal: { name: 'Журнал', family: 'Georgia', font: 22, bg: '#211c26', panel: 'chat', opacity: 91, gap: 3 },
  compact: { name: 'Субтитры', family: 'Arial', font: 20, bg: '#171619', panel: 'transparent', opacity: 0, gap: 1, outline: true },
}
// Visual settings from twitch-chat-overlay.html. No channel data or tokens.
export const classicOverlay = {
  layout: 'bubbles', family: 'Segoe UI', font: 23, line: 121, size: 36, gap: 6.72,
  panel: 'messages', bg: '#171619', opacity: 68, fg: '#ffffff', time: false, align: 'left',
  outline: false, fade: true, animate: true, badges: true, limit: 40, lifetime: 60,
}
export function appearance(values = {}, overlay = false) {
  return {
    layout: 'classic', family: 'Segoe UI', font: 16, size: 28, gap: 6, line: 145,
    fg: '#edf1f4', bg: '#171b1f', panel: 'window', opacity: 100, align: 'left',
    time: !overlay, color: true, readable: true, badges: true, rows: false, outline: false,
    animate: false, fade: false, limit: 8, lifetime: 0,
    ...(overlay ? classicOverlay : {}),
    ...values,
  }
}
export function applyPreset(look, key, overlay = false) {
  const { name, ...values } = presets[key]
  const style = { ...look, outline: false, line: key === 'compact' ? 118 : 130, rows: false, ...values, layout: key }
  if (overlay) {
    style.line = { bubbles: 121, compact: 118, journal: 132, classic: 132 }[key]
    style.gap = { bubbles: 6.72, compact: 1.28, journal: 4.8, classic: 4 }[key]
    style.size = Math.round(style.font * 1.55)
  }
  return style
}
export const badgeNames = {
  broadcaster: 'Владелец канала', moderator: 'Модератор', vip: 'VIP', founder: 'Основатель',
  subscriber: 'Подписчик', staff: 'Сотрудник Twitch', partner: 'Партнёр Twitch', premium: 'Prime Gaming',
  'sub-gifter': 'Даритель подписок', bits: 'Bits', turbo: 'Twitch Turbo', artist: 'Художник',
  'no_audio': 'Без звука', 'no_video': 'Без видео', 'lead_moderator': 'Старший модератор',
}
export function badgeImages(msg) {
  const images = []
  for (const url of msg.badges || []) {
    if (typeof url !== 'string' || !url.startsWith('https://static-cdn.jtvnw.net/')) continue
    const info = msg.badgeInfo?.find((b) => b.url === url)
    const badge = el('img', 'twitch-badge')
    badge.title = badgeNames[info?.set] || info?.set || 'Twitch'
    if (info?.months > 0) badge.title += ' · ' + info.months + ' мес.'
    badge.alt = ''
    badge.src = url
    images.push(badge)
  }
  return images
}
function appendToken(body, token, channel) {
  // Only the streamer's chat supplies a channel. Keep links and the OBS overlay intact.
  if (channel === undefined || !token.includes('@') || /:\/\/|www\.|\.[a-z]+[/?#]|mailto:/i.test(token)) {
    body.append(token)
    return
  }
  const mentions = /(?<![\p{L}\p{M}\p{N}_@/])@([a-zA-Z0-9_]{1,25})(?![\p{L}\p{M}\p{N}_@])/gu
  let start = 0
  for (const match of token.matchAll(mentions)) {
    if (match.index > start) body.append(token.slice(start, match.index))
    const self = match[1].toLowerCase() === channel.toLowerCase()
    body.append(span(match[0], self ? 'msg-mention mention-self' : 'msg-mention'))
    start = match.index + match[0].length
  }
  if (start < token.length) body.append(token.slice(start))
}
export function renderText(value, emotes, twitch = {}, channel) {
  const body = span('', 'msg-content')
  for (const token of value.split(/(\s+)/)) {
    const id = emotes?.[token]
    const native = twitch[token]
    if (typeof native === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(native)) {
      const img = el('img', 'emote')
      img.alt = token
      img.title = token + ' · Twitch'
      img.loading = 'lazy'
      img.src = 'https://static-cdn.jtvnw.net/emoticons/v2/' + native + '/default/dark/2.0'
      body.append(img)
    } else if (typeof id === 'string' && /^[a-zA-Z0-9]{24,26}$/.test(id)) {
      const img = el('img', 'emote')
      img.alt = token
      img.title = token + ' · 7TV'
      img.loading = 'lazy'
      img.src = 'https://cdn.7tv.app/emote/' + id + '/2x.webp'
      body.append(img)
    } else appendToken(body, token, channel)
  }
  return body
}

const isHex = (value) => /^#[0-9a-f]{6}$/i.test(value)
function channels(hex) {
  return hex.slice(1).match(/../g).map((part) => parseInt(part, 16))
}
function light(rgb) {
  return rgb.reduce((sum, v, i) => sum + [0.2126, 0.7152, 0.0722][i] *
    (v <= 10 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4), 0)
}
export function nickColor(msg, look) {
  if (!look.color) return 'inherit'
  const color = isHex(msg.color) ? msg.color :
    ['#7fe6c5', '#ffc078', '#bba3ff', '#ff91bd'][msg.name.length % 4]
  if (!look.readable) return color
  const base = light(channels(look.panel !== 'transparent' && isHex(look.bg) ? look.bg : '#171b1f'))
  const rgb = channels(color)
  const target = base > 0.179 ? 0 : 255
  for (let i = 0; i <= 20; i++) {
    const mix = rgb.map((v) => Math.round(v + (target - v) * i / 20))
    const value = light(mix)
    if ((Math.max(value, base) + 0.05) / (Math.min(value, base) + 0.05) >= 4.5)
      return i ? 'rgb(' + mix.join(',') + ')' : color
  }
  return color
}

export function paint(host, look) {
  host.classList.add('chat-lines')
  host.dataset.layout = look.layout
  host.dataset.panel = look.panel
  host.dataset.align = look.align
  host.classList.toggle('stripe', look.rows)
  host.classList.toggle('outlined', look.outline)
  host.classList.toggle('fading', look.fade)
  host.style.color = look.fg
  host.style.fontSize = look.font + 'px'
  host.style.fontFamily = (look.family || 'Segoe UI') + ', sans-serif'
  host.style.lineHeight = look.line / 100
  host.style.textAlign = look.align
  host.style.setProperty('--emoji', look.size + 'px')
  host.style.setProperty('--space', look.gap + 'px')
  const bg = isHex(look.bg) ? look.bg : '#171b1f'
  host.style.setProperty('--chat-bg', bg + Math.round(look.opacity * 2.55).toString(16).padStart(2, '0'))
}
const pointForms = new Intl.PluralRules('ru')
const pointNames = { one: 'балл', few: 'балла', many: 'баллов' }
export function pointCost(cost) {
  return cost.toLocaleString('ru-RU') + ' ' + pointNames[pointForms.select(cost)]
}
function rewardLabel({ title, cost }) {
  const label = div('msg-reward', icon('gift'), span(title || 'Награда за баллы'))
  if (Number.isSafeInteger(cost) && cost > 0) {
    label.append(span(pointCost(cost), 'msg-reward-cost'))
  }
  return label
}
export function messageLine(msg, look, emotes, { open, channel } = {}) {
  if (msg.kind === 'raid') {
    const line = div('msg msg-raid')
    if (look.time && msg.time) line.append(sub(msg.time))
    line.append('Рейд от ', el('b', 'raid-name', msg.name), ' · ', msg.text)
    return line
  }
  const nick = open ? button(msg.name, () => open(msg), 'nickname') : el('b', 'nickname', msg.name)
  nick.style.color = nickColor(msg, look)
  if (isHex(msg.color)) nick.title = 'Цвет Twitch · ' + msg.color.toUpperCase()
  const line = div('msg')
  if (msg.reward) line.append(rewardLabel(msg.reward))
  if (look.time && msg.time) line.append(sub(msg.time))
  if (look.badges) line.append(...badgeImages(msg))
  line.append(nick)
  if (msg.reward && !msg.text?.trim()) line.classList.add('reward-only')
  else line.append(' ', renderText(msg.text, emotes, msg.twitch, channel))
  return line
}
export function renderLines(host, rows, look, emotes, options) {
  paint(host, look)
  const stack = div('chat-stack')
  const last = rows.at(-1)
  for (const msg of rows) {
    const line = messageLine(msg, look, emotes, options)
    if (look.animate && msg === last && msg.seq && host.dataset.last !== String(msg.seq))
      line.classList.add('arrival')
    stack.append(line)
  }
  host.dataset.last = String(last?.seq || '')
  host.replaceChildren(stack)
}


