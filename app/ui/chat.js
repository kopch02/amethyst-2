import { el, div, txt, sub, icon, button, pressed, row, spread, send, onMessage } from './ui.js'

import { appearance, renderLines, renderText } from './chat-style.js'
import { editChat } from './chat-editor.js'
import { viewerCard } from './viewer.js'
import { twitchChat } from './twitch-chat.js'

export function chatUI(root, actions = {}) {
  let state = {},
    look = appearance(),
    preview = null,
    only = false,
    editing = false,
    screenPreview = null,
    emoji = false,
    query = '',
    draft = '',
    reply = '',
    pin = false
  const bar = div('chatbar'),
    list = div('messages'),
    custom = div('custom'),
    field = el('input'),
    composer = div('compose')
  const popup = el('dialog', 'viewer'),
    top = div('chat-title'),
    picker = div('picker')
  const twitch = twitchChat(() => state.channel)
  const split = div('chatsplit', div('chat-body', bar, list, picker, composer))
  if (actions.sidebar) actions.sidebar.after(custom)
  else split.append(custom)
  custom.hidden = true
  const viewer = viewerCard(popup, (name) => {
    reply = name
    only = false
    redraw()
    field.focus()
  })
  function closeEditor() {
    screenPreview?.dispose()
    screenPreview = null
    editing = false
    preview = null
    if (actions.sidebar) actions.sidebar.hidden = false
    custom.hidden = true
    custom.replaceChildren()
    redraw()
  }
  function openEditor(overlay = false) {
    if (editing) { closeEditor(); return }
    editing = true
    if (actions.sidebar) actions.sidebar.hidden = true
    custom.hidden = false
    redraw()
    screenPreview = editChat(custom, {
      overlay,
      host: root,
      current: actions.currentOverlay,
      values: overlay ? state.overlayLook : state.look,
      library: state.presets || [],
      preview(value) { if (!overlay) { preview = value; fill() } },
      apply(value) {
        if (!overlay) look = appearance(value)
        action('theme', { value, overlay })
      },
      savePresets: (value) => action('presets', { value }),
      close: closeEditor,
    })
  }
  actions.editOverlay?.(() => openEditor(true))
  actions.signal?.addEventListener('abort', () => screenPreview?.dispose(), { once: true })
  root.classList.add('chatbox')
  root.replaceChildren(top, split, popup, twitch.dialog)
  function action(what, data) {
    actions.onAction?.(what, data)
  }
  function redraw() {
    root.classList.toggle('only', only)
    const controls = row(twitch.open)
    if (actions.window) {
      const messagesOnly = button('Только сообщения', () => {
        if (editing) closeEditor()
        only = true
        redraw()
      }, 'flat messages-only', 'eye')
      messagesOnly.title = 'Только сообщения'
      controls.append(
        pressed(
          button(
            'Поверх окон',
            () => {
              pin = !pin
              send('pin', { value: pin })
              redraw()
            },
            'flat',
            'pin',
            true,
          ),
          pin,
        ),
        messagesOnly,
      )
    } else if (actions.open) controls.append(button('Окно Аметиста', actions.open, '', 'panels'))
    if (actions.window && only) {
      editing = false
      emoji = false
      controls.replaceChildren(
        button(
          'Вернуть панели',
          () => {
            only = false
            redraw()
          },
          'flat',
          'back',
          true,
        ),
      )
    }
    top.replaceChildren(
      row(
        icon('chat'),
        txt(actions.window ? 'Чат' : 'Чат стримера'),
        sub(state.online ? 'Twitch' : state.live ? 'Нет связи' : 'Не в сети'),
      ),
      controls,
    )
    const search = el('input')
    search.type = 'search'
    search.placeholder = 'Поиск в чате'
    search.value = query
    search.oninput = () => {
      query = search.value
      fill()
    }
    bar.replaceChildren(
      search,
      pressed(
        button(
          'Вид',
          () => openEditor(),
          'flat',
          'dial',
        ),
        editing,
      ),
    )
    field.placeholder = state.online
      ? 'Сообщение в Twitch'
      : state.live
        ? 'Ожидание подключения Twitch'
        : 'Сообщение для локальной проверки'
    field.maxLength = 220
    field.value = draft
    field.oninput = () => (draft = field.value)
    const post = () => {
      if (!draft.trim() || field.disabled) return
      action('message', { text: (reply ? '@' + reply + ' ' : '') + draft.trim() })
      field.value = draft = reply = ''
      emoji = false
      redraw()
      field.focus({ preventScroll: true })
    }
    field.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.isComposing && !e.repeat) {
        e.preventDefault()
        post()
      }
    }
    composer.replaceChildren()
    if (reply)
      composer.append(
        spread(
          sub('Ответ · ' + reply),
          button(
            'Убрать ответ',
            () => {
              reply = ''
              redraw()
            },
            'flat',
            'cross',
            true,
          ),
        ),
      )
    composer.append(
      row(
        field,
        button(
          'Смайлы 7TV',
          () => {
            emoji = !emoji
            showPicker()
          },
          'flat',
          'smile',
          true,
        ),
        button(state.online ? 'Отправить в Twitch' : 'Отправить локально', post, 'primary', 'send', true),
      ),
    )
    showPicker()
    fill()
  }
  function showPicker() {
    picker.replaceChildren()
    picker.hidden = !emoji
    if (!emoji) return
    const search = el('input'),
      grid = div('emote-grid')
    search.placeholder = 'Найти смайл 7TV'
    function filter() {
      const keys = Object.keys(state.emotes || {})
        .filter((x) => x.toLowerCase().includes(search.value.toLowerCase()))
        .slice(0, 100)
      grid.replaceChildren()
      for (const name of keys) {
        const b = button(
          name,
          () => {
            draft = (draft + ' ' + name + ' ').trimStart().slice(0, 220)
            field.value = draft
            emoji = false
            showPicker()
            field.focus()
          },
          'flat',
          '',
          true,
        )
        b.append(renderText(name, state.emotes))
        grid.append(b)
      }
      if (!keys.length) grid.append(sub('Смайлы не найдены. Проверьте 7TV в сервисах.'))
    }
    search.oninput = filter
    picker.append(search, grid)
    filter()
  }
  function showUser(msg) { viewer.show(msg, state) }
  popup.onclick = (e) => {
    if (e.target === popup) {
      const b = popup.getBoundingClientRect()
      if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom)
        popup.close()
    }
  }
  function fill() {
    const bottom = list.scrollHeight - list.clientHeight - list.scrollTop < 7
    const old = list.scrollTop
    if (!state.enabled) {
      list.replaceChildren(sub('Чат выключен в сервисах'))
      return
    }
    const search = query.toLowerCase()
    const shown = (state.rows || []).filter((msg) => {
      if (!search) return true
      const text = msg.kind === 'raid' ? 'Рейд от ' + msg.name + ' · ' + msg.text :
        msg.text + ' ' + msg.name + ' ' + (msg.reward?.title || '')
      return text.toLowerCase().includes(search)
    })
    renderLines(list, shown, preview || look, state.emotes, { open: showUser, channel: state.channel || '' })
    if (!shown.length)
      list.append(
        sub(
          query
            ? 'Совпадений нет'
            : state.live
              ? 'Здесь появятся сообщения Twitch'
              : 'Отправьте пробную строку. Она останется на этом ПК.',
        ),
      )
    list.scrollTop = bottom ? list.scrollHeight : old
  }
  root.onkeydown = (e) => {
    if (e.key === 'Escape' && !popup.open && !root.querySelector('dialog[open]')) {
      only = false
      emoji = false
      if (editing) closeEditor()
      else redraw()
    }
  }
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape' && only && !popup.open && !twitch.dialog.open) {
        only = false
        redraw()
      }
    },
    { signal: actions.signal },
  )
  redraw()
  return (data) => {
    if (data.op === 'viewer' || data.op === 'moderationResult') return viewer.receive(data)
    if (data.op === 'twitchChatError') return twitch.showHint(data.text)
    if (data.op === 'pinned') {
      pin = data.value
      redraw()
      return
    }
    const updateStatus = state.online !== data.online || state.live !== data.live
    state = data
    look = appearance(data.look)
    viewer.update(data)
    screenPreview?.sync()
    if (!data.enabled || (data.live && !data.online)) {
      field.disabled = true
      popup.close()
    } else field.disabled = false
    if (updateStatus) return redraw()
    fill()
    if (emoji) showPicker()
  }
}

if (location.pathname === '/chat.html') {
  const update = chatUI(document.querySelector('main'), {
    window: true,
    onAction: (action, data) => send('chatAction', { action, ...data }),
  })
  let shown = false
  onMessage((m) => {
    if (['chatState', 'pinned', 'viewer', 'moderationResult', 'twitchChatError'].includes(m.op)) update(m)
    if (!shown && m.op === 'chatState') {
      shown = true
      send('rendered')
    }
  })
  send('ready')
}
