import { button, el, send } from './ui.js'

export function twitchChat(channel) {
  const dialog = el('dialog', 'twitch-chat-hint')
  dialog.setAttribute('aria-label', 'Чат Twitch')
  const hint = el('p')
  dialog.append(hint, button('Закрыть', () => dialog.close(), 'primary'))
  dialog.onclick = e => { if (e.target === dialog) dialog.close() }

  function showHint(text) {
    hint.textContent = text
    if (!dialog.open) dialog.showModal()
  }

  const open = button('Чат Twitch', () => {
    const login = channel()
    if (typeof login === 'string' && /^[a-z0-9_]{1,25}$/.test(login)) send('twitchChat')
    else showHint('Укажите логин Twitch в разделе «Настройки» Аметиста, чтобы открыть чат канала.')
  }, 'primary twitch-chat', 'pop')
  open.title = 'Открыть чат канала Twitch в браузере'
  return { open, dialog, showHint }
}
