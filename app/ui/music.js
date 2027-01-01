import { button, div, el, icon, row, span, spread, sub, tree, txt } from './ui.js'
import { renderTrack } from './track.js'

function duration(ms) {
  const seconds = Math.floor(ms / 1000)
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
}

function field(name, placeholder, limit) {
  const input = el('input')
  input.placeholder = placeholder
  input.setAttribute('aria-label', name)
  input.autocomplete = 'off'
  input.maxLength = limit
  return input
}

function orderTitle(item) {
  return item.track?.title || item.meta?.title || (item.video ? 'youtu.be/' + item.video : item.text)
}

function orderInfo(item) {
  const title = txt(orderTitle(item))
  title.title = title.textContent
  const name = span(item.title)
  name.title = item.title
  return div('order-info', title, div('order-by', name, sub(item.manual ? 'Вручную' : 'Twitch')))
}

function queuedOrder(item, index, change) {
  const controls = row()
  if (index > 0) controls.append(button('Поставить следующим', () => change(item, true), 'flat', 'up', true))
  controls.append(button('Убрать из очереди', () => change(item, false), 'flat', 'cross', true))
  return div('music-order', sub(String(index + 1), 'order-number'), orderInfo(item), controls)
}

function recentOrder(item, recovery) {
  const time = new Date(item.time).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
  const status = sub(item.state, 'order-status')
  if (item.state === 'Воспроизведение') status.textContent = 'Играет'
  const line = div('music-order', orderInfo(item), div('order-log', sub(time), status))
  if (item.problem) {
    line.classList.add('failed')
    line.append(recovery(item))
  }
  return line
}

// Keep the iframe attached to the same parent on every tab. Moving a playing
// iframe between DOM parents would reload it and restart the order.
export function musicPage(videoBox, actions) {
  const preview = div('track-preview')
  const emptyTitle = txt('Сейчас ничего не играет')
  const emptyHint = sub('')
  const idle = div('music-idle', div('record'), div('info', emptyTitle, emptyHint))
  const time = sub('', 'music-time')
  const source = sub('', 'music-source')
  const toggle = button('Пауза', actions.pause, 'primary', 'pause')
  const skip = button('Пропустить', actions.skip, '', 'skip')
  const transport = div('music-transport', toggle, skip, time)
  const watchStatus = sub('', 'watch-status')
  const watchBar = div('watch-bar', button('Показать YouTube', actions.showWatch, '', 'pop'), watchStatus)
  const now = div('music-now',
    spread(el('h2', '', 'Сейчас играет'), button('Вид', actions.edit, 'flat', 'dial')),
    div('music-stage', preview, idle), transport, source, watchBar)

  const link = field('Ссылка на YouTube', 'Ссылка на YouTube', 2048)
  const by = field('Кто заказал', 'Кто заказал', 40)
  const add = button('Добавить в очередь', null, 'primary', 'plus')
  add.type = 'submit'
  const feedback = sub('', 'order-error')
  feedback.setAttribute('role', 'alert')
  const outputs = sub('')
  const form = tree('form', 'music-request', spread(el('h2', '', 'Ручной заказ'), outputs), link,
    div('request-row', by, add), feedback)
  const disabled = spread(sub('Для заказов включите YouTube.'), button('Сервисы', actions.services, 'flat'))
  form.onsubmit = e => {
    e.preventDefault()
    const error = actions.add(link.value.trim(), by.value)
    feedback.textContent = error
    link.setAttribute('aria-invalid', String(!!error))
    if (!error) link.value = by.value = ''
    link.focus()
  }
  link.oninput = () => {
    feedback.textContent = ''
    link.removeAttribute('aria-invalid')
  }
  function replaceLink(item) {
    // Keep an unrelated draft in the manual order form intact.
    const url = field('Новая ссылка на YouTube', 'Новая ссылка на YouTube', 2048)
    const submit = button('Добавить в очередь', null, 'primary', 'plus')
    submit.type = 'submit'
    const error = sub('', 'order-error')
    error.setAttribute('role', 'alert')
    const replacement = tree('form', 'music-replacement', sub('Заказ от ' + item.title), url, error, submit)
    replacement.onsubmit = e => {
      e.preventDefault()
      error.textContent = actions.add(url.value.trim(), item.title)
      if (!error.textContent) replacement.closest('dialog').close()
      else url.focus()
    }
    actions.dialog('Заменить ссылку', replacement)
    url.focus()
  }
  function recovery(item) {
    const open = button('На YouTube', () => actions.openVideo(item.video), '', 'pop')
    open.title = 'Открыть в браузере. Звук этой вкладки не передаётся через источник заказов OBS.'
    const controls = row(open)
    if (!form.hidden) {
      if (item.problem.retry) controls.append(button('Повторить', () => {
        const error = actions.add('https://youtu.be/' + item.video, item.title)
        if (error) actions.say(error)
      }, 'flat', 'rewind'))
      else controls.append(button('Заменить ссылку', () => replaceLink(item), 'flat'))
    }
    return div('order-problem', sub(item.problem.text), controls)
  }
  const count = span('0', 'music-count')
  const list = div('music-queue')
  const importedText = sub('')
  const restore = button('Продолжить очередь', () => actions.resumeImported(), 'flat', 'play')
  const importedBox = spread(importedText, restore)
  importedBox.hidden = true
  const waiting = div('music-waiting', row(el('h2', '', 'Очередь'), count), importedBox, list)
  const main = div('music-main', now, form, disabled, waiting)

  const levels = ['У меня', 'В OBS'].map((label, i) => {
    const input = el('input')
    input.type = 'range'
    input.min = 0
    input.max = 100
    input.setAttribute('aria-label', 'YouTube · ' + label)
    const value = sub('')
    const set = n => {
      input.value = n
      value.textContent = n + '%'
    }
    input.oninput = () => {
      set(input.valueAsNumber)
      actions.level(i, input.valueAsNumber)
    }
    input.onchange = actions.saveLevels
    return { element: tree('label', 'music-level', sub(label), input, value), set }
  })
  const muted = sub('Тишина', 'music-muted')
  function showOutputs() {
    const [local, obs] = levels.map(entry => entry.element.querySelector('input').valueAsNumber)
    outputs.textContent = !muted.hidden || (!local && !obs) ? 'Без звука' :
      local && obs ? 'У меня и в OBS' : local ? 'У меня' : 'В OBS'
  }
  const direct = el('input')
  direct.type = 'checkbox'
  direct.onchange = () => actions.watchFirst(direct.checked)
  const preferPage = tree('label', 'check prefer-page', direct, span('Сразу на странице YouTube'))
  preferPage.title = 'Для следующих заказов. Если выключить, Аметист откроет страницу при отказе встроенного плеера.'
  const clip = el('select')
  clip.setAttribute('aria-label', 'Клип в OBS')
  for (const [mode, title] of [['on', 'Показывать'], ['off', 'Только звук'], ['auto', 'Авто']]) {
    const option = el('option', '', title)
    option.value = mode
    clip.append(option)
  }
  clip.onchange = () => actions.obsClip(clip.value)
  const clipHint = sub('', 'clip-hint')
  clipHint.setAttribute('role', 'status')
  const clipControl = div('music-clip', tree('label', '', span('Клип в OBS'), clip), clipHint)
  const volume = div('music-levels', spread(el('h2', '', 'Плеер YouTube'), muted),
    ...levels.map(entry => entry.element), clipControl, preferPage)
  volume.oninput = showOutputs
  const recent = div('music-recent')
  const history = div('music-history', el('h2', '', 'Последние заказы'), recent)
  const aside = div('music-aside', videoBox)
  const root = div('music-page', aside)
  let playing, timer, queueStamp, historyStamp, newestId
  function tick() {
    if (!playing?.duration) { time.textContent = ''; return }
    const progress = (playing.elapsed || 0) + (playing.paused || !playing.at ? 0 : Date.now() - playing.at)
    time.textContent = duration(Math.min(playing.duration, Math.max(progress, 0))) + ' / ' + duration(playing.duration)
  }
  function show(visible) {
    if (visible === root.classList.contains('open')) return
    root.classList.toggle('open', visible)
    if (visible) {
      root.prepend(main)
      aside.append(volume, history)
      timer = setInterval(tick, 1000)
    } else {
      clearInterval(timer)
      main.remove()
      volume.remove()
      history.remove()
    }
  }

  // Progress reports must not reset the form, scroll position or list focus.
  const stamp = items => JSON.stringify(items.map(item => [item.id, item.state, orderTitle(item)]))
  function update({ current, track, orders, imported = [], recent: log, enabled, login, look, spotify, spotifyPlaying, spotifyCanSkip, levels: values, mute, receiver, videoClips, watchFirst, obsClip }) {
    playing = track
    renderTrack(preview, track, look)
    tick()
    idle.hidden = !!track
    emptyTitle.textContent = current ? 'Загрузка заказа…' : spotify && !spotifyPlaying ? 'Spotify на паузе' :
      spotifyPlaying ? 'Играет Spotify' : 'Сейчас ничего не играет'
    emptyHint.textContent = current && !track ? orderTitle(current) : enabled
      ? 'Добавьте ролик по ссылке или дождитесь заказа зрителя.'
      : 'Подключите музыку в «Сервисах».'
    source.textContent = current && (!track || look?.requester === false)
      ? 'Заказ от ' + current.title + (current.manual ? ' · Вручную' : ' · Twitch') : ''
    direct.checked = watchFirst
    clip.value = obsClip
    const oldSource = receiver !== 'offline' && !videoClips
    const unavailable = obsClip === 'on' && current?.watch && current.clip === 'unavailable'
    clipHint.classList.toggle('warning', oldSource || unavailable)
    let hint = ''
    if (oldSource) hint = obsClip === 'off' && current && !current.watch
      ? 'Источник остановлен. Обновите страницу «Заказы YouTube» в OBS, чтобы вернуть звук.'
      : 'Для управления клипом обновите страницу источника «Заказы YouTube» в OBS.'
    else if (obsClip === 'auto') hint = current?.watch || (!current && watchFirst)
      ? 'Со страницы идёт только звук.' : 'Клип только во встроенном плеере.'
    else if (unavailable) hint = 'YouTube не передаёт изображение этого ролика.'
    else if (obsClip === 'on' && current?.watch && receiver === 'ready' && !current.paused && !current.ad)
      hint = current.clip === 'ok' ? 'Клип передаётся в OBS' : 'Ожидание изображения…'
    if (clipHint.textContent !== hint) clipHint.textContent = hint
    watchBar.hidden = !current?.watch
    if (current?.watch) {
      const help = current.watchState === 'blocked' ? 'Нажмите «Воспроизвести» в окне YouTube.' :
        receiver === 'legacy' ? 'Обновите страницу источника «Заказы YouTube» в OBS.' :
        receiver !== 'ready' ? 'Источник «Заказы YouTube» в OBS не подключён.' :
        current.audio === 'unavailable' ? 'Не удалось передать звук в OBS.' : ''
      watchStatus.classList.toggle('warning', !!help)
      watchStatus.textContent = help || (mute || !values[1] ? 'Звук в OBS выключен' :
        current.paused ? 'На паузе' : current.ad ? 'Реклама YouTube' :
        current.audio === 'ok' ? 'Звук передаётся в OBS' : 'Ожидание звука для OBS…')
    }
    const paused = current ? current.paused : !spotifyPlaying
    const label = paused ? 'Продолжить' : 'Пауза'
    if (toggle.getAttribute('aria-label') !== label) {
      toggle.replaceChildren(icon(paused ? 'play' : 'pause'), label)
      toggle.setAttribute('aria-label', label)
    }
    transport.hidden = !current && !spotify
    skip.disabled = !current && !spotifyCanSkip
    skip.title = current ? 'Пропустить заказ YouTube' : 'Следующий трек Spotify'
    form.hidden = volume.hidden = !enabled
    disabled.hidden = enabled
    importedBox.hidden = !enabled || !imported.length
    if (imported.length) {
      importedText.textContent = 'Из старой панели · ' + imported.length + (current ? '' : ' · начнётся воспроизведение')
      restore.disabled = orders.length >= 50
    }
    by.placeholder = 'Кто заказал · ' + (login || 'Стример')
    muted.hidden = !mute
    levels.forEach((level, i) => level.set(values[i]))
    showOutputs()
    const nextQueue = stamp(orders)
    if (nextQueue !== queueStamp) {
      count.textContent = String(orders.length)
      list.replaceChildren(...orders.map((item, i) => queuedOrder(item, i, actions.change)))
      if (!orders.length) list.append(sub('В очереди пока нет заказов.', 'music-empty'))
      queueStamp = nextQueue
    }
    const nextHistory = enabled + stamp(log)
    if (nextHistory !== historyStamp) {
      recent.replaceChildren(...log.map(item => recentOrder(item, recovery)))
      if (!log.length) recent.append(sub('Здесь будут имена заказчиков и время заказа.', 'music-empty'))
      if (newestId !== log[0]?.id) recent.scrollTop = 0
      newestId = log[0]?.id
      historyStamp = nextHistory
    }
  }
  return { root, show, update }
}
