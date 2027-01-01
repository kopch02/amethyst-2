import { el, div, span, sub, txt, button, row, spread, icon, send } from './ui.js'
import { appearance, badgeNames, badgeImages, nickColor, messageLine } from './chat-style.js'
import { moderation } from './moderation.js'

const date = (value) => {
  const d = new Date(value)
  return value && Number.isFinite(d.getTime())
    ? d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
    : ''
}

export function viewerCard(popup, reply) {
  let selected, pending, details, history, state, search, count, profile, avatar, badges, controls
  const look = appearance({ font: 14, gap: 4, size: 23 })
  popup.onclose = () => { if (!popup.open) selected = pending = details = controls = null }
  function update(data) {
    if (!selected || !popup.open) return
    if (state.channel !== data.channel || state.channelId !== data.channelId ||
        state.canModerate !== data.canModerate || state.live !== data.live) return popup.close()
    state = data
    const logs = state.rows.filter((m) => m.kind !== 'raid' && (selected.userId
      ? m.userId === selected.userId
      : !m.userId && (m.login || m.name) === (selected.login || selected.name)))
    const recent = logs.at(-1) || selected
    badges.replaceChildren(...badgeImages(recent))
    const query = search.value.trim().toLowerCase()
    const matches = query ? logs.filter((msg) => msg.text.toLowerCase().includes(query)) : logs
    count.textContent = query ? matches.length + ' из ' + logs.length : String(logs.length)
    const bottom = history.scrollHeight - history.clientHeight - history.scrollTop <= 8
    const top = history.scrollTop
    history.replaceChildren(...matches.map((m) => messageLine(m, look, state.emotes, { channel: state.channel || '' })))
    if (!matches.length) history.append(sub(query ? 'Совпадений нет' : 'В текущей истории сообщений нет'))
    history.scrollTop = bottom ? history.scrollHeight : top
    profile.replaceChildren()
    const info = (symbol, text) => profile.append(div('viewer-fact', icon(symbol, 15), span(text)))
    const roles = (recent.badgeInfo || []).filter((b) =>
      ['broadcaster', 'moderator', 'lead_moderator', 'vip', 'staff', 'artist'].includes(b.set))
      .map((b) => badgeNames[b.set])
    if (details?.type === 'partner') roles.push('Партнёр Twitch')
    if (details?.type === 'affiliate') roles.push('Компаньон Twitch')
    if (roles.length) info('shield', roles.join(' · '))
    if (date(details?.created)) info('clock', 'На Twitch с ' + date(details.created))
    if (date(details?.followed)) info('heart', 'Отслеживает канал с ' + date(details.followed))
    const subscription = recent.badgeInfo?.find((b) => ['subscriber', 'founder'].includes(b.set))
    const tier = { 1000: 1, 2000: 2, 3000: 3 }[details?.tier]
    if (subscription || tier) {
      const label = [subscription?.set === 'founder' ? 'Основатель' : 'Подписка']
      if (tier) label.push('уровень ' + tier)
      if (subscription?.months > 0) label.push(subscription.months + ' мес.')
      info('star', label.join(' · '))
    }
    if (details?.description) {
      const bio = sub(details.description)
      bio.className = 'viewer-bio'
      bio.title = details.description
      profile.append(bio)
    }
    if (!selected.userId) profile.append(sub('Локальное сообщение'))
    else if (pending) profile.append(sub('Загружаем профиль Twitch…'))
    else if (!details) profile.append(sub('Данные профиля Twitch недоступны'))
  }
  function show(msg, data) {
    state = data
    selected = msg
    pending = details = null
    const live = data.online && /^\d{1,20}$/.test(msg.userId || '')
    const login = live && /^[a-z0-9_]{1,25}$/.test(msg.login) ? msg.login : ''
    const nick = txt(msg.name)
    nick.style.color = nickColor(msg, look)
    avatar = div('viewer-avatar', Array.from(msg.name)[0]?.toUpperCase() || '?')
    badges = div('viewer-badges')
    profile = div('viewer-profile')
    const close = button('Закрыть', () => popup.close(), 'flat', 'cross', true)
    const title = div('viewer-name', nick, login && msg.name.toLowerCase() !== login ? sub('@' + login) : null, badges)
    const head = div('viewer-head', avatar, title, close)
    controls = moderation(popup, msg, data)
    const buttons = div('viewer-buttons')
    buttons.append(button('Ответить', () => { popup.close(); reply(msg.login || msg.name) }, 'primary', 'reply'))
    if (login) {
      buttons.append(button('Карточка Twitch', () => send('twitchCard', { login }), '', 'pop'))
      const copy = button('Скопировать логин', async () => {
        try {
          await navigator.clipboard.writeText(login)
          copy.replaceChildren(icon('check'))
          copy.title = 'Логин скопирован'
        } catch { copy.replaceChildren(span(login)) }
      }, 'flat', 'copy', true)
      buttons.append(copy)
    }
    history = div('viewer-log')
    count = txt('')
    search = el('input')
    search.type = 'search'
    search.placeholder = 'Поиск в сообщениях зрителя'
    search.setAttribute('aria-label', search.placeholder)
    search.oninput = () => { update(state); history.scrollTop = 0 }
    popup.setAttribute('aria-label', 'Зритель ' + msg.name)
    popup.replaceChildren(head, profile, div('viewer-tools',
      spread(row(txt('Сообщения'), count), sub('За этот запуск')), search), history, ...(controls ? [controls.root] : []), buttons)
    popup.showModal()
    if (live) {
      pending = crypto.randomUUID()
      send('viewer', { userId: msg.userId, request: pending })
    }
    update(data)
    history.scrollTop = history.scrollHeight
  }
  function receive(m) {
    if (popup.open && m.op === 'moderationResult') return controls?.receive(m)
    if (!popup.open || !pending || m.request !== pending) return
    pending = null
    details = m.details
    if (details?.avatar?.startsWith('https://static-cdn.jtvnw.net/')) {
      const img = el('img')
      img.alt = ''
      const target = avatar
      img.onload = () => target.replaceChildren(img)
      img.src = details.avatar
    }
    const stick = history.scrollHeight - history.clientHeight - history.scrollTop <= 8
    update(state)
    if (stick) history.scrollTop = history.scrollHeight
  }
  return { show, update, receive }
}
