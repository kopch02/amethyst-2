import { scoreProfile } from './score.mjs'

export const catalog = {
  chat: ['Чат Twitch', 'Сообщения канала, бейджи и ответы', 'chat'],
  follow: ['Фолловеры Twitch', 'Новые фолловеры в ленте и на экране', 'follow'],
  seven: ['7TV', 'Смайлы и обновления наборов', 'smile'],
  da: ['DonationAlerts', 'События в ленте и оповещения в OBS', 'heart'],
  dx: ['DonateX', 'События в ленте и оповещения в OBS', 'gift'],
  tts: ['Озвучка', 'Голоса из вашей библиотеки TTS', 'voice'],
  audio: ['Аудионаграды', 'Звуки за баллы канала', 'sound'],
  music: ['YouTube', 'Заказы за баллы канала', 'play'],
  spotify: ['Spotify', 'Плеер и пауза на время заказа', 'music'],
  pets: ['Питомцы', 'Стримерская панель домашнего сервера', 'paw'],
  cat: ['BongoCat', 'Гардероб и последняя выбранная модель', 'cat'],
}
export const tracks = { alert: 'Донаты', tts: 'Озвучка', audio: 'Аудионаграды', music: 'Музыка' }
export const voicePools = [
  { id: 'old', label: 'Только старые' },
  { id: 'new', label: 'Только новые' },
  { id: 'all', label: 'Все' },
]
export const voiceDevices = [
  {
    id: 'cpu', label: 'Процессор (CPU)',
    hint: 'Одно логическое ядро с пониженным приоритетом. Видеопамять для голоса не нужна.',
  },
  {
    id: 'cpu_fast', label: 'Процессор (быстрый)',
    hint: 'Два логических ядра. Речь готовится быстрее, видеопамять не нужна.',
  },
  {
    id: 'cuda', label: 'Видеокарта (NVIDIA GPU)',
    hint: 'Модель занимает видеопамять до смены режима или отключения озвучки.',
  },
]
export const defaultLevels = {
  alert: [75, 100, 3],
  tts: [80, 100, 3],
  audio: [75, 85, 3],
  music: [35, 55, 1],
}
export const dockNames = {
  all: 'Всё в одном',
  quick: 'Быстрые кнопки',
  events: 'Лента',
  alert: 'Донаты',
  music: 'Музыка',
  tts: 'Озвучка',
  mix: 'Микшер',
  chat: 'Чат',
  audio: 'Награды',
  state: 'Состояние',
  cat: 'BongoCat',
}
export function profile(data = {}) {
  const services = {}
  for (const k of Object.keys(catalog)) {
    const s = data.services?.[k] || {},
      enabled = s.enabled ?? ['tts', 'chat', 'audio', 'seven', 'music', 'spotify'].includes(k)
    services[k] = {
      enabled: k === 'follow' ? s.enabled ?? (data.services?.chat?.enabled !== false) : enabled,
      auto: s.auto ?? (k === 'seven' || k === 'cat'),
      check: s.check ?? !['chat', 'audio', 'follow'].includes(k),
      mode: s.mode ?? 3,
    }
  }
  const levels = structuredClone(defaultLevels)
  for (const k of Object.keys(levels)) {
    const saved = data.levels?.[k]
    if (
      Array.isArray(saved) &&
      saved.length === 3 &&
      saved.every((v, i) => Number.isInteger(v) && v >= 0 && v <= (i === 2 ? 63 : 100))
    )
      levels[k] = [...saved]
  }
  return {
    version: 2,
    migration: !data.configured && Array.isArray(data.migration) ? data.migration.filter(x => typeof x === 'string').slice(0, 30) : [],
    legacyRewards: data.legacyRewards || {},
    legacySeen: Array.isArray(data.legacySeen) ? data.legacySeen.filter(x => typeof x === 'string').slice(-2100) : [],
    legacyOrders: Array.isArray(data.legacyOrders) ? data.legacyOrders.filter(x => /^[\w-]{11}$/.test(x?.video || '')).slice(0, 50) : [],
    score: scoreProfile(data.score),
    live: !!data.live,
    rewards: data.rewards || {},
    readDonation: { da: false, dx: false, ...data.readDonation },
    daWidget: data.daWidget ?? !data.readDonation?.da,
    bots: data.bots || [],
    voice: data.voice === 'Осёл (сервер)' ? 'Осёл (локально)'
      : data.voice === 'Геральт (сервер)' ? 'Геральт (локально)' : data.voice || '',
    voicePool: voicePools.some(p => p.id === data.voicePool) ? data.voicePool : 'old',
    voiceDevice: voiceDevices.some(d => d.id === data.voiceDevice) ? data.voiceDevice : 'cpu',
    pauseSpotify: data.pauseSpotify ?? false,
    watchFirst: data.watchFirst === true,
    obsClip: ['on', 'off'].includes(data.obsClip) ? data.obsClip : 'auto',
    login: data.login || '',
    twitchId: data.twitchId || '',
    configured: !!data.configured,
    tray: !!data.tray,
    closeToTray: data.closeToTray === true,
    services,
    levels,
    filters: { bots: true, commands: true, replies: true, ...data.filters },
    looks: data.looks || {},
    rules: data.rules || null,
  }
}
export const active = (s, k) =>
  !!s.services[k]?.enabled && (!['da', 'dx'].includes(k) || s.services[k].mode > 1)
export function planSources(s, existing = []) {
  return Object.entries(tracks)
    .filter(([k]) => (k === 'alert' ? active(s, 'da') || active(s, 'dx') ||
      (active(s, 'follow') && s.services.follow.mode === 3 && ['file', 'chime'].includes(s.rules?.follow?.audio)) : active(s, k)))
    .map(([key, title]) => {
      const found = existing.filter((r) => r.key === key)
      const mask = s.levels[key][2]
      return {
        key,
        title,
        mask,
        action:
          found.length > 1
            ? 'conflict'
            : !found.length
              ? 'create'
              : mask === found[0].mask
                ? 'keep'
                : 'review',
      }
    })
}
export function pick(rules, amount) {
  return (
    rules.find((r) => r.type === 2 && r.amount === amount) ||
    rules.filter((r) => r.type === 1 && r.amount <= amount).sort((a, b) => b.amount - a.amount)[0] ||
    rules.find((r) => r.type === 0)
  )
}
export class Plays {
  #seen = new Set()
  queue = []
  current = null
  history = []
  constructor(onChange = () => {}) {
    this.onChange = onChange
  }
  add(event, { repeat = false } = {}) {
    const key = event.provider + ':' + event.eventId
    if (!event.eventId || !event.provider || (!repeat && this.#seen.has(key)) || this.queue.length >= 100)
      return null
    this.#seen.add(key)
    if (this.#seen.size > 2048) this.#seen.delete(this.#seen.values().next().value)
    const item = { ...event, id: crypto.randomUUID(), repeat, state: 'В очереди', time: Date.now() }
    this.queue.push(item)
    this.history.unshift(item)
    this.history.length = Math.min(150, this.history.length)
    this.advance()
    return item
  }
  advance() {
    if (!this.current && this.queue.length) {
      this.current = this.queue.shift()
      this.current.state = 'На экране'
    }
    this.onChange(this.current)
  }
  finish(id, state = 'Завершено') {
    if (this.current?.id !== id) return false
    this.current.state = state
    this.current = null
    this.advance()
    return true
  }
  disable(provider) {
    for (const item of this.queue) if (item.provider === provider) item.state = 'Отменено'
    this.queue = this.queue.filter((e) => e.provider !== provider)
    if (this.current?.provider === provider) this.finish(this.current.id, 'Отключено')
    else this.advance()
  }
}
export function visible(rows, filters) {
  return rows.filter((x) => !(filters.bang && /^\s*!/.test(x.text)) &&
    (!['bots', 'commands', 'replies'].includes(x.kind) || !filters[x.kind]))
}
const valid = (key) => typeof key === 'string' && /^[a-zA-Z0-9]{24,26}$/.test(key)
export class Emotes {
  sets = new Map()
  snapshot({ id, emotes }) {
    if (!valid(id) || !Array.isArray(emotes)) return false
    const map = new Map()
    for (const e of emotes) if (valid(e.id) && typeof e.name === 'string') map.set(e.name, e.id)
    this.sets.set(id, map)
    return true
  }
  delta(event) {
    const b = event?.body,
      map = this.sets.get(b?.id)
    if (event?.type !== 'emote_set.update' || !map) return false
    let dirty = false
    for (const field of ['pulled', 'removed', 'updated', 'pushed', 'added']) {
      for (const change of b[field] || []) {
        if (change.key !== 'emotes') continue
        const before = change.old_value,
          after = change.value
        if (field === 'updated' || field === 'removed' || field === 'pulled') {
          const prev = before || after
          if (prev?.name && (!prev.id || map.get(prev.name) === prev.id))
            dirty = map.delete(prev.name) || dirty
        }
        if (
          ['updated', 'pushed', 'added'].includes(field) &&
          valid(after?.id) &&
          typeof after.name === 'string'
        ) {
          map.set(after.name, after.id)
          dirty = true
        }
      }
    }
    return dirty
  }
  merged() {
    return Object.fromEntries([...this.sets.values()].flatMap((m) => [...m]))
  }
}
export function subscribe(ids, onChange, onState) {
  let closed = false,
    ws,
    delay = 1500,
    retry,
    idle,
    first = true
  function connect() {
    if (closed) return
    ws = new WebSocket('wss://events.7tv.io/v3')
    ws.onmessage = (e) => {
      let m
      try {
        m = JSON.parse(e.data)
      } catch {
        return
      }
      clearTimeout(idle)
      idle = setTimeout(() => ws.close(), 90000)
      if (m.op === 1) {
        if (!first) {
          onChange({ type: 'emote_set.update', body: {} })
          return
        }
        first = false
        for (const id of ids)
          ws.send(JSON.stringify({ op: 35, d: { type: 'emote_set.update', condition: { object_id: id } } }))
      }
      if (m.op === 5) {
        delay = 1500
        onState('Обновления подключены')
      }
      if (m.op === 0) onChange(m.d)
      if (m.op === 4) ws.close()
    }
    ws.onclose = () => {
      clearTimeout(idle)
      if (!closed) {
        onState('Повторное подключение')
        retry = setTimeout(connect, delay)
        delay = Math.min(60000, delay * 2)
      }
    }
  }
  connect()
  return () => {
    closed = true
    clearTimeout(idle)
    clearTimeout(retry)
    ws?.close()
  }
}
