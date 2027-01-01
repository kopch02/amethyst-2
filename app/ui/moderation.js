import { button, div, el, icon, pressed, send, sub, txt } from './ui.js'

const periods = [
  [1, '1 с'], [10, '10 с'], [30, '30 с'], [60, '1 мин'],
  [300, '5 мин'], [600, '10 мин'], [1800, '30 мин'], [3600, '1 ч'],
  [28800, '8 ч'], [86400, '24 ч'], [604800, '7 дн.'], [1209600, '14 дн.'],
]

// Bound to one open viewer card. Chat redraws must not reset a pending
// confirmation or change its target as new messages arrive.
export function moderation(popup, msg, data) {
  const { channelId, canModerate } = data
  const { userId, login } = msg
  if (!data.live || !data.online || !data.enabled || !/^[1-9]\d{0,19}$/.test(channelId) ||
      !/^[1-9]\d{0,19}$/.test(userId) || userId === channelId || login === data.channel ||
      msg.badgeInfo?.some(b => b.set === 'broadcaster')) return null

  const root = div('viewer-mod')
  root.setAttribute('role', 'group')
  root.setAttribute('aria-label', 'Модерация')
  const who = login ? '@' + login : msg.name
  let pending

  function actions() {
    const timeout = button('Тайм-аут', () => confirm('timeout'), 'mod-timeout', 'clock')
    timeout.append(icon('down', 13))
    const ban = button('Бан навсегда', () => confirm('ban'), 'mod-ban', 'ban')
    const undo = button('Снять бан или тайм-аут', () => confirm('unban'), 'flat', 'rewind', true)
    root.replaceChildren(div('mod-actions', timeout, ban, undo))
    if (!canModerate) {
      timeout.disabled = ban.disabled = undo.disabled = true
      root.append(div('mod-access', sub('Для модерации нужен доступ'), button('Войти в Twitch', () => {
        popup.close()
        send('moderationLogin')
      }, 'flat', 'pop')))
    }
  }

  function confirm(action) {
    const timed = action === 'timeout', undo = action === 'unban'
    const heading = timed ? 'Тайм-аут для ' : undo ? 'Снять ограничение с ' : 'Забанить навсегда '
    const title = txt(heading + who + (timed ? '' : '?'), 'mod-title')
    const reason = el('input')
    reason.maxLength = 500
    reason.placeholder = 'Причина (необязательно)'
    reason.setAttribute('aria-label', 'Причина')
    const status = sub('', 'mod-status')
    status.setAttribute('role', 'status')
    const cancel = button('Отмена', actions, 'flat')
    let [seconds, label] = periods.find(([value]) => value === 600)
    const apply = button(timed ? 'Выдать на ' + label : undo ? 'Снять ограничение' : 'Подтвердить бан', submit,
      timed ? 'mod-timeout' : undo ? 'primary' : 'mod-ban', timed ? 'clock' : undo ? 'rewind' : 'ban')
    root.replaceChildren(title)
    if (timed) {
      const grid = div('mod-periods')
      for (const [value, text] of periods) {
        const option = button(text, () => {
          seconds = value
          label = text
          for (const child of grid.children) pressed(child, child === option)
          apply.replaceChildren(icon('clock'), 'Выдать на ' + label)
          apply.setAttribute('aria-label', 'Выдать на ' + label)
        })
        grid.append(pressed(option, value === seconds))
      }
      root.append(grid)
    }
    if (!undo) root.append(reason)
    root.append(status, div('mod-confirm', cancel, apply))
    cancel.focus({ preventScroll: true })
    function submit() {
      if (pending || !canModerate || !popup.open || !root.isConnected) return
      const request = crypto.randomUUID()
      const payload = { request, channelId, userId, action }
      if (timed) payload.duration = seconds
      if (!undo && reason.value.trim()) payload.reason = reason.value.trim()
      pending = { request, action, label, status }
      for (const control of root.querySelectorAll('button,input')) control.disabled = true
      status.classList.remove('error')
      status.textContent = 'Ждём ответ Twitch…'
      send('moderate', payload)
    }
  }

  function receive(m) {
    if (!pending || pending.request !== m.request) return
    const { action, label, status } = pending
    pending = null
    if (!m.ok) {
      for (const control of root.querySelectorAll('button,input')) control.disabled = false
      status.textContent = m.text || 'Twitch не подтвердил действие.'
      status.classList.add('error')
      return
    }
    const message = action === 'timeout' ? 'Тайм-аут на ' + label : m.text
    const result = div('mod-result', icon('check'), txt(message))
    result.setAttribute('role', 'status')
    if (action !== 'unban') result.append(button('Снять', () => confirm('unban'), 'flat', 'rewind'))
    result.append(button('Готово', actions, 'flat', 'cross', true))
    root.replaceChildren(result)
  }
  actions()
  return { root, receive }
}
