import { button, div, el, icon, pressed, row, span, spread, sub, tree, txt } from './ui.js'
import { scoreFonts, scoreIds, scoreView } from './score.mjs'
import { renderScore, scorePalette } from './score-art.js'

const slots = scoreIds.filter(id => id.startsWith('name'))
const counters = ['generators', 'hooks', 'escapes']
const labels = { timer: 'Таймер', generators: 'Генераторы', hooks: 'Повесы', escapes: 'Сбежавшие' }
for (const id of slots) labels[id] = 'Плашка ' + id.slice(4)
const themes = ['След в тумане', 'Ночной гербарий', 'Хватка Сущности', 'Лунные фазы',
  'Яблоневый цвет', 'Лунные порезы', 'Котики']
const cats = ['Трёхцветный', 'Серый', 'Рыжий', 'Чёрный', 'Белый', 'Сиамский', 'Чёрно-белый']

function field(key, type, name) {
  const control = el(type === 'select' ? 'select' : 'input')
  if (type !== 'select') control.type = type
  control.setAttribute('aria-label', name)
  control.dataset.scoreField = key
  return control
}

function labelled(name, control) {
  return tree('label', 'sc-field', sub(name), control)
}

function choice(key, name, options, apply) {
  const control = field(key, 'select', name)
  for (const [value, label] of options) control.add(new Option(label, value))
  control.onchange = () => apply(control.value)
  return control
}

function check(key, name, apply) {
  const control = field(key, 'checkbox', name)
  control.onchange = () => apply(control.checked)
  return tree('label', 'check', control, name)
}

function integer(key, name, min, max, apply) {
  const control = field(key, 'number', name)
  control.min = min
  control.max = max
  control.onchange = () => {
    const n = Math.round(Math.min(max, Math.max(min, Number(control.value))))
    control.value = n
    apply(n)
  }
  control.onkeydown = e => { if (e.key === 'Enter') control.blur() }
  return control
}

function range(key, name, apply) {
  const control = field(key, 'range', name)
  const reading = txt('')
  control.oninput = () => { reading.textContent = control.value + '%' }
  control.onchange = () => apply(Number(control.value))
  return tree('label', 'sc-field', spread(sub(name), reading), control)
}

function assign(control, value) {
  if (control.type === 'checkbox') control.checked = value
  else if (control.value !== String(value)) control.value = value
  if (control.type === 'range') control.oninput()
}

function nameField(id, edit) {
  const input = field(id, 'text', 'Ник · ' + labels[id])
  input.placeholder = 'Введите ник'
  input.maxLength = 100
  input.autocomplete = 'off'
  input.spellcheck = false
  input.title = 'Enter — показать новый ник, Esc — отменить ввод'
  const mark = sub('Enter')
  const wrap = div('sc-nick', input, mark)
  let published = ''
  input.oninput = () => wrap.classList.toggle('sc-draft', input.value !== published)
  input.onkeydown = e => {
    if (e.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return
    e.preventDefault()
    if (e.key === 'Escape') input.value = published
    else if (input.value !== published) edit(id, { text: input.value })
    input.oninput()
  }
  return {
    wrap,
    sync(item) {
      // A timer or a counter can change in either panel while a nickname is being typed.
      if (!item.active || input.value === published) input.value = item.text
      published = item.text
      input.oninput()
    },
  }
}

function counterField(id, edit, command) {
  const input = field(id, 'text', labels[id])
  input.inputMode = 'numeric'
  input.maxLength = 9
  input.title = 'Нажмите, чтобы ввести число'
  let published
  input.onfocus = () => input.select()
  input.oninput = () => {
    input.style.setProperty('--digits', input.value.length)
    input.toggleAttribute('data-long', input.value.length > 4)
  }
  input.onkeydown = e => {
    if (e.key === 'Escape') input.value = published
    if (e.key === 'Escape' || e.key === 'Enter') input.blur()
  }
  input.onblur = () => {
    const next = /^\d{1,9}$/.test(input.value) ? String(Number(input.value)) : published
    input.value = next
    input.oninput()
    if (next !== published) edit(id, { text: next })
  }
  const step = delta => command({ op: 'step', id, delta })
  const minus = button('Уменьшить · ' + labels[id], () => step(-1), 'sc-minus', '', true)
  minus.append('−')
  const plus = button('Увеличить · ' + labels[id], () => step(1), 'sc-plus', 'plus', true)
  return {
    wrap: div('sc-counter', span(labels[id]), minus, input, plus),
    sync(item) {
      if (document.activeElement !== input || input.value === published) input.value = item.text
      published = item.text
      input.oninput()
      minus.disabled = Number(item.text) <= 0
      plus.disabled = Number(item.text) >= 999999999
    },
  }
}

function timeField(command) {
  const time = txt('', 'sc-time')
  const mode = sub('')
  const play = button('Старт', () => command({ op: 'timer', action: play.dataset.action }), 'sc-play primary')
  const reset = button('Сброс', () => command({ op: 'timer', action: 'reset' }), 'sc-reset', 'rewind')
  return {
    wrap: div('sc-clock', div('info', time, mode), div('sc-transport', play, reset)),
    sync(state) {
      const { status, reset: rules, mode: end } = state.timer
      const action = status === 'running' ? 'pause' : status === 'paused' ? 'resume' : 'start'
      if (play.dataset.action !== action) {
        const label = { pause: 'Пауза', resume: 'Продолжить', start: 'Старт' }[action]
        play.dataset.action = action
        play.setAttribute('aria-label', label)
        play.replaceChildren(icon(action === 'pause' ? 'pause' : 'play'), label)
      }
      mode.textContent = end === 'overtime' ? 'Превышение' : 'Стоп на нуле'
      const also = counters.filter(k => rules[k]).map(k => labels[k].toLowerCase())
      reset.title = also.length ? 'Сбросить таймер и обнулить ' + also.join(', ') : 'Сбросить только таймер'
    },
    tick(view) {
      if (time.textContent !== view.text) time.textContent = view.text
      time.dataset.phase = view.phase
    },
  }
}

function appearance(edit, command, current) {
  const patch = key => value => edit(current().id, { [key]: value })
  const title = el('h2')
  const dimensions = sub('')
  const artwork = div('sc-art')
  const stage = div('sc-preview', artwork)
  const hint = sub('')
  const theme = choice('theme', 'Тема', themes.map((name, i) => [i + 1, name]), v => patch('theme')(Number(v)))
  const match = button('Всем', () => command({ op: 'styleAll', patch: { theme: current().theme } }), '', 'panels')
  match.title = 'Применить тему ко всем элементам'
  const font = choice('font', 'Шрифт', [['', 'По теме'], ...scoreFonts.map(f => [f, f])], patch('font'))
  const killer = check('killer', 'Маньяк с черепом', patch('killer'))
  const cat = choice('cat', 'Котик', cats.map((color, i) => [i + 1, color]), n => patch('cat')(Number(n)))
  cat.title = 'Если этот котик уже занят, плашки обменяются котиками'
  function color(key, label) {
    const picker = field(key, 'color', label)
    picker.onchange = () => patch(key)(picker.value)
    const auto = button('По теме', () => patch(key)(''), 'flat')
    auto.title = 'Восстановить цвет темы'
    return div('sc-field', sub(label), div('sc-color', picker, auto))
  }
  const remove = button('Удалить плашку', () => {
    question.textContent = 'Удалить плашку ' + current().id.slice(4) + '?'
    confirm.showModal()
  }, 'flat sc-remove', 'trash', true)
  const question = el('h2')
  const confirm = tree('dialog', '', question,
    sub('Чтобы оставить ник и оформление на потом, скройте плашку кнопкой с глазом.'),
    spread(button('Отмена', () => confirm.close()), button('Удалить', () => {
      confirm.close()
      command({ op: 'remove', id: current().id })
    })))
  const root = div('sc-pane',
    spread(title, row(dimensions, remove)), stage, hint,
    div('sc-themed', labelled('Тема', theme), match),
    div('sc-pair', labelled('Шрифт', font), labelled('Размер текста, px', integer('size', 'Размер текста', 10, 120, patch('size')))),
    div('sc-pair', labelled('Ширина, px', integer('width', 'Ширина', 100, 900, patch('width'))),
      labelled('Высота, px', integer('height', 'Высота', 40, 240, patch('height')))),
    div('sc-pair', color('color', 'Текст'), color('background', 'Фон')),
    range('opacity', 'Непрозрачность фона', patch('opacity')),
    row(check('animated', 'Анимация', patch('animated')), killer, cat), confirm)
  function fit() {
    const item = current()
    if (!item) return
    const factor = Math.min(1, (stage.clientWidth - 16) / item.width, (stage.clientHeight - 12) / item.height)
    artwork.style.transform = 'scale(' + Math.max(0, factor) + ')'
  }
  const observer = new ResizeObserver(fit)
  observer.observe(stage)
  const fields = root.querySelectorAll('[data-score-field]')
  function preview(item) {
    const blank = slots.includes(item.id) && !item.text.trim()
    const clipped = item.size > item.height
    hint.textContent = clipped ? 'Текст выше плашки. Увеличьте высоту или уменьшите размер текста.' :
      blank ? 'Пример ника. Введите свой и нажмите Enter.' : ''
    hint.hidden = !hint.textContent
    renderScore(artwork, blank ? { ...item, text: 'Пример' } : item)
  }
  return {
    root, preview,
    dispose() {
      observer.disconnect()
      renderScore(artwork, null)
    },
    sync(item) {
      const name = slots.includes(item.id)
      title.textContent = labels[item.id] + (item.visible ? '' : ' · вне эфира')
      dimensions.textContent = item.width + ' × ' + item.height
      cat.hidden = !name || item.theme !== 7 || item.killer
      killer.hidden = remove.hidden = !name
      for (const input of fields) {
        const key = input.dataset.scoreField
        if (input.type === 'color') {
          pressed(input.nextElementSibling, !item[key])
          assign(input, item[key] || scorePalette[item.theme][key])
        } else assign(input, item[key])
      }
      artwork.style.width = item.width + 'px'
      artwork.style.height = item.height + 'px'
      preview(item)
      fit()
    },
  }
}

function timerSettings(command, current) {
  const settings = patch => command({ op: 'settings', patch })
  const patch = key => value => settings({ [key]: value })
  const duration = () => {
    const value = Number(minutes.value) * 60 + Number(seconds.value)
    if (value) settings({ duration: value })
  }
  const minutes = integer('duration', 'Минуты', 0, 5999, duration)
  const seconds = integer('seconds', 'Секунды', 0, 59, duration)
  // Allow 00:00 while moving from the minutes field to the seconds field.
  minutes.onblur = seconds.onblur = e => {
    if (e.relatedTarget === seconds || e.relatedTarget === minutes) return
    if (!Number(minutes.value) && !Number(seconds.value)) settings({ duration: 1 })
  }
  const locked = sub('Чтобы изменить длительность, сбросьте таймер.')
  const sound = sub('')
  const mode = choice('mode', 'На нуле', [['stop', 'Стоп'], ['overtime', 'Превышение']], patch('mode'))
  const tone = choice('tone', 'Сигнал', [['bell', 'Колокольчик'], ['beep', 'Гудок'], ['soft', 'Мягкий']], patch('tone'))
  const listen = button('Прослушать', () => command({ op: 'listen' }), '', 'play')
  listen.title = 'Прослушать на этом компьютере'
  const root = div('sc-pane',
    el('h2', '', 'Отсчёт'),
    div('sc-duration', labelled('Минуты', minutes), labelled('Секунды', seconds), labelled('На нуле', mode)),
    locked,
    spread(el('h2', '', 'Звуковое уведомление'), sound),
    div('sc-pair', check('warning', 'За 10 секунд', patch('warning')), check('zero', 'На нуле', patch('zero'))),
    div('sc-pair', check('self', 'У меня', patch('self')), check('obs', 'У зрителей', patch('obs'))),
    div('sc-themed', labelled('Сигнал', tone), listen),
    range('volume', 'Громкость сигнала', patch('volume')),
    sub('Зрители слышат сигнал через общий источник «Оверлей». При захвате рабочего стола в эфир может попасть и ваш звук.'),
    el('h2', '', 'Сброс таймера'), sub('Какие счётчики обнулять вместе с таймером?'),
    row(...counters.map(id => check('reset.' + id, labels[id], value =>
      settings({ reset: { ...current().reset, [id]: value } })))))
  const fields = root.querySelectorAll('[data-score-field]')
  return {
    root,
    sync(timer) {
      const busy = timer.status === 'running' || timer.status === 'paused'
      minutes.disabled = seconds.disabled = busy
      locked.hidden = !busy
      sound.textContent = (!timer.warning && !timer.zero) || !timer.volume || (!timer.obs && !timer.self)
        ? 'Выключено' : timer.obs && timer.self ? 'Всем' : timer.self ? 'Только мне' : 'Только зрителям'
      listen.disabled = !timer.volume
      for (const input of fields) {
        const key = input.dataset.scoreField
        if (key === 'duration') assign(input, Math.floor(timer.duration / 60))
        else if (key === 'seconds') assign(input, timer.duration % 60)
        else if (key.startsWith('reset.')) assign(input, timer.reset[key.slice(6)])
        else assign(input, timer[key])
      }
    },
  }
}

function addresses(copy, command) {
  const link = (name, path) => button(name, () => copy(location.origin + path), '', 'copy')
  const size = txt('', 'mint')
  const source = link('Скопировать адрес оверлея', '/score.html')
  source.classList.add('primary')
  const root = div('sc-pane',
    spread(el('h2', '', 'Один источник для OBS'), size),
    sub('Добавьте «Браузер», вставьте адрес и задайте размер холста. Для звука таймера включите «Управлять звуком через OBS».'),
    source,
    sub('Расставьте элементы в «Расположении» и нажмите «Сохранить». Если отдельные плашки уже добавлены в сцену, скройте их, чтобы избежать дублей.'),
    el('h2', '', 'Док управления'),
    sub('По желанию добавьте пользовательский браузерный док и подтвердите управление в «Аметисте».'),
    link('Скопировать адрес дока', '/score.html?dock=1'),
    el('h2', '', 'Коллекция для проверки'),
    sub('В отдельной сцене 1920 × 1080 уже есть общий источник. Импортируйте файл через меню «Коллекция сцен» в OBS.'),
    button('Сохранить коллекцию OBS…', () => command({ op: 'layout' }), '', 'down'))
  return {
    root,
    sync(state) {
      size.textContent = state.layout.width + ' × ' + state.layout.height
    },
  }
}

export function mountScorePanel(root, { dock, command, copy }) {
  let state, selected, editing, timer, urls, tab = 0, added = false, pairing
  const edit = (id, patch) => command({ op: 'edit', id, patch })
  const clock = timeField(command)
  function line(id, control) {
    const show = button('Показать', () => edit(id, { visible: !state.items[id].visible }), 'flat sc-show', 'eye', true)
    const look = dock ? null : button('Оформление · ' + labels[id], () => {
      selected = id
      chooseTab(0)
    }, 'flat sc-look', 'dial', true)
    const wrap = div('sc-line', show, control.wrap, look)
    wrap.dataset.scoreId = id
    if (!dock) control.wrap.addEventListener('focusin', event => {
      if (event.target.tagName !== 'INPUT' || tab !== 0 || selected === id) return
      selected = id
      chooseTab(0)
    })
    return {
      id, wrap,
      sync(item) {
        wrap.hidden = !item.active
        show.title = (item.visible ? 'Скрыть' : 'Показать') + ' · ' + labels[id]
        show.setAttribute('aria-label', show.title)
        pressed(show, item.visible)
        if (look) pressed(look, selected === id && tab === 0)
        if (slots.includes(id)) {
          wrap.dataset.killer = String(item.killer)
          control.wrap.dataset.index = id.slice(4)
        }
        control.sync(id === 'timer' ? state : item)
      },
    }
  }
  const transport = line('timer', clock)
  const scores = counters.map(id => line(id, counterField(id, edit, command)))
  const names = slots.map(id => line(id, nameField(id, edit)))
  const lines = [transport, ...scores, ...names]
  const count = sub('')
  const add = button('Добавить плашку', () => {
    added = slots.find(id => !state.items[id].active)
    command({ op: 'add' })
  }, 'flat sc-add', 'plus')
  const anyVisible = () => scoreIds.some(id => state.items[id].active && state.items[id].visible)
  const visibility = dock ? null : button('Скрыть всё', () =>
    command({ op: 'visibility', visible: !anyVisible() }), 'flat', 'eye')
  const live = div('sc-live', visibility && row(visibility), transport.wrap,
    div('sc-group', el('h2', '', 'Счётчики'), ...scores.map(l => l.wrap)),
    div('sc-group', spread(row(el('h2', '', 'Плашки'), count), add),
      ...names.map(l => l.wrap), sub('Enter — применить ник, Esc — отменить ввод.')))
  const tabs = div('sc-tabs')
  const side = div('sc-side', tabs)
  const request = button('Запросить управление', () => {
    request.disabled = true
    request.textContent = 'Подтвердите в «Аметисте»'
    pairing = setTimeout(clearRequest, 30000)
    command({ op: 'pair' })
  }, 'primary', 'shield')
  function clearRequest() {
    clearTimeout(pairing)
    request.disabled = false
    request.textContent = 'Запросить управление'
  }
  if (dock) root.replaceChildren(request, live)
  else {
    editing = appearance(edit, command, () => state?.items[selected])
    timer = timerSettings(command, () => state.timer)
    urls = addresses(copy, command)
    for (const [i, name] of ['Вид', 'Таймер и звук', 'Подключить OBS'].entries())
      tabs.append(button(name, () => chooseTab(i), 'flat'))
    side.append(editing.root, timer.root, urls.root)
    root.replaceChildren(div('sc-workspace', live, side))
  }
  function chooseTab(index) {
    tab = index
    update(state)
    side.scrollTop = 0
  }
  let previousTime, poll
  function tick() {
    const view = scoreView(state, 'timer')
    if (view.text === previousTime) return
    previousTime = view.text
    clock.tick(view)
    if (!dock && tab === 0 && selected === 'timer') editing.preview(view)
  }
  function update(next, paired = true) {
    state = next
    if (dock) {
      live.inert = !paired
      request.hidden = paired
      if (paired) clearRequest()
    }
    const active = slots.filter(id => state.items[id].active)
    if (!state.items[selected]?.active) selected = active[0] || 'timer'
    count.textContent = active.length + ' / ' + slots.length
    add.disabled = active.length === slots.length
    for (const line of lines) line.sync(state.items[line.id])
    if (!dock) {
      const label = anyVisible() ? 'Скрыть всё' : 'Показать всё'
      visibility.lastChild.textContent = label
      visibility.setAttribute('aria-label', label)
      for (const [i, panel] of [editing, timer, urls].entries()) {
        pressed(tabs.children[i], tab === i)
        panel.root.hidden = tab !== i
      }
      if (tab === 0) editing.sync(scoreView(state, selected))
      if (tab === 1) timer.sync(state.timer)
      if (tab === 2) urls.sync(state)
    }
    const view = scoreView(state, 'timer')
    clock.tick(view)
    previousTime = view.text
    if (state.timer.status === 'running') poll ??= setInterval(tick, 150)
    else {
      clearInterval(poll)
      poll = undefined
    }
    if (added && state.items[added].active) {
      const input = live.querySelector('[data-score-id="' + added + '"] input')
      added = false
      input.focus()
    }
  }
  update.dispose = () => {
    clearInterval(poll)
    clearTimeout(pairing)
    editing?.dispose()
  }
  return update
}
