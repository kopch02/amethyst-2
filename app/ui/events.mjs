export function videoId(text) {
  const match = text.match(/https?:\/\/[^\s]+/i)
  if (!match) return ''
  try {
    const url = new URL(match[0])
    if (url.username || url.password || url.port) return ''
    const parts = url.pathname.split('/').filter(Boolean)
    let id = ''
    if (url.hostname === 'youtu.be') id = parts[0]
    else if (
      ['youtube.com', 'm.youtube.com', 'www.youtube.com', 'music.youtube.com'].includes(url.hostname)
    )
      id =
        parts[0] === 'watch'
          ? url.searchParams.get('v')
          : ['shorts', 'embed', 'live'].includes(parts[0])
            ? parts[1]
            : ''
    return /^[\w-]{11}$/.test(id || '') ? id : ''
  } catch {
    return ''
  }
}

export function classify({ login = '', text = '' }, owner, bots = []) {
  if (
    [
      'nightbot',
      'streamelements',
      'streamlabs',
      'moobot',
      'fossabot',
      'wizebot',
      'botrix',
      'tangia',
      'sery_bot',
      'soundalerts',
      ...bots,
    ].includes(login.toLowerCase())
  )
    return 'bots'
  if (
    /^!?(?:питомец|питомцы|пет|pet|статус|уровень|опыт|стрик|level|xp|кормить|покормить|накормить|покорми|накорми|покушать|кушать|еда|корм|feed|food|(?:играть|поиграть|сыграть|игра|поиграем|играй|погладить|гладить|погладь|play)(?:\s+@[a-z0-9_]{1,25})?)$/iu.test(
      text.trim(),
    )
  )
    return 'commands'
  if (
    login === owner &&
    /^(?:Личный кабинет питомца:|(?:@\w+, )?так говорить нехорошо\..*питом)/iu.test(text.trim())
  )
    return 'replies'
  return 'normal'
}

const viewerForms = new Intl.PluralRules('ru')
const viewerWords = { one: 'зритель', few: 'зрителя', many: 'зрителей' }
export function raidViewers(viewers) {
  return viewers.toLocaleString('ru-RU') + ' ' + viewerWords[viewerForms.select(viewers)]
}

export function rewardKey(event, rules, enabled) {
  for (const key of ['tts', 'audio', 'music']) {
    if (!enabled(key)) continue
    const id = rules[key + 'Id']
    if (
      id
        ? id === event.rewardId
        : rules[key]?.trim() && rules[key].trim().toLowerCase() === event.title?.trim().toLowerCase()
    )
      return key
  }
  return ''
}

// Twitch sends separate chat and redemption notifications. The reward ID identifies
// the reward, not a particular redemption. Keep the two original streams intact.
export function chatRows(rows) {
  const result = rows.slice()
  const rewards = [], messages = []
  rows.forEach((row, i) => {
    if (!row.rewardId) return
    if (row.reward) rewards.push(i)
    else messages.push(i)
  })
  if (!rewards.length || !messages.length) return result
  const text = (i) => rows[i].text?.trim() || ''
  function pair(i, j) {
    const a = rows[i], b = rows[j]
    const gap = Math.abs(a.at - b.at)
    if (a.rewardId !== b.rewardId || !Number.isFinite(gap) || gap > 30000) return false
    if (a.userId && b.userId) return a.userId === b.userId
    return a.login && b.login && a.login.toLowerCase() === b.login.toLowerCase()
  }
  function merge(i, j) {
    const reward = rows[i], message = rows[j], first = rows[Math.min(i, j)]
    result[Math.min(i, j)] = {
      ...message, reward: reward.reward, text: text(j) ? message.text : reward.text || '',
      userId: message.userId || reward.userId, login: message.login || reward.login,
      name: message.name || reward.name, seq: first.seq, at: first.at, time: first.time,
    }
    result[Math.max(i, j)] = null
  }
  const pending = (i) => result[i] === rows[i]
  // Match repeated identical orders in arrival order, once per notification.
  for (const i of rewards) {
    const j = messages.find((j) => pending(j) && pair(i, j) && text(i) === text(j))
    if (j !== undefined) merge(i, j)
  }
  // Missing text is only safe to fill when neither side has another candidate.
  for (const i of rewards.filter(pending)) {
    const matches = messages.filter((j) => pending(j) && pair(i, j))
    if (matches.length !== 1) continue
    const [j] = matches
    if (text(i) && text(j)) continue
    if (!rewards.some((k) => k !== i && pending(k) && pair(k, j))) merge(i, j)
  }
  return result.filter(Boolean)
}

export class Recent {
  ids = new Set()
  accept({ op, eventId, key }) {
    if (!eventId) return false
    const id = [op, key, eventId].join('/')
    if (this.ids.has(id)) return false
    this.ids.add(id)
    if (this.ids.size > 4096) this.ids.delete(this.ids.values().next().value)
    return true
  }
}
