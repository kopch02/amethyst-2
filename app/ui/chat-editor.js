import { el, div, span, sub, txt, tree, button, pressed, spread } from './ui.js'
import { presets, applyPreset, appearance, renderLines } from './chat-style.js'
import { screenPreview } from './screen-chat.js'

const samples = [
  { time: '19:27', name: 'Лиса', text: 'Привет!', color: '#b892ff' },
  { time: '19:28', name: 'Маяк', text: 'Успел к началу!', color: '#42e5b6' },
]
function previewOverlay(host, current) {
  const stage = div('preview-stage')
  const scale = sub('')
  const preview = screenPreview(stage, scale)
  const modal = el('dialog', 'preview-chat')
  const workspace = div('screen-workspace')
  const live = button('Из чата', () => { demo = null; clearInterval(timer); draw() })
  const sample = button('Примеры', replay, '', 'rewind')
  const hint = sub('')
  const close = button('Свернуть', () => modal.close(), 'flat', 'cross', true)
  close.hidden = true
  let look, demo = null, timer
  function draw() {
    const { rows, emotes } = current()
    preview.update(demo || rows, look, emotes)
    pressed(live, !demo)
    pressed(sample, Boolean(demo))
    hint.textContent = demo ? 'Примеры видны только здесь.' :
      'Сообщения после фильтров. Размер здесь меняет только предпросмотр.'
  }
  const input = (label, value, min, max) => {
    const n = el('input')
    n.type = 'number'
    n.min = min
    n.max = max
    n.value = value
    n.setAttribute('aria-label', label)
    n.oninput = () => { if (n.value && n.validity.valid) resize() }
    return n
  }
  const width = input('Ширина предпросмотра', 670, 200, 1920)
  const height = input('Высота предпросмотра', 600, 150, 1080)
  function resize() {
    preview.size(Number(width.value), Number(height.value))
  }
  function replay() {
    clearInterval(timer)
    demo = []
    const lines = [...samples,
      { name: 'Сова', text: 'А что за игра? Похоже, я тоже захочу пройти её целиком.', color: '#509af9' },
      { name: 'Лиса', text: 'За сундуком ещё один проход', color: '#b892ff' },
      { name: 'Маяк', text: 'Да, вот он!', color: '#42e5b6' }]
    function tick() {
      if (demo.length === lines.length) { clearInterval(timer); return }
      demo.push({ time: '19:29', ...lines[demo.length], seq: 'demo-' + demo.length, at: Date.now() })
      draw()
    }
    tick()
    timer = setInterval(tick, 730)
  }
  workspace.append(spread(txt('Экранный чат OBS'), div('row', live, sample, close)),
    div('preview-dimensions', width, span('×'), height, scale), stage, hint)
  host.classList.add('configuring')
  host.append(workspace, modal)
  modal.onclose = () => {
    close.hidden = true
    if (modal.isConnected) host.append(workspace)
  }
  return {
    expand() {
      close.hidden = false
      modal.append(workspace)
      modal.showModal()
    },
    update(value) {
      const first = !look
      look = value
      if (first && !current().rows.length) replay()
      else draw()
    },
    sync() { if (!demo) draw() },
    dispose() {
      clearInterval(timer)
      preview.dispose()
      modal.remove()
      workspace.remove()
      host.classList.remove('configuring')
    },
  }
}
export function editChat(panel, { overlay, values, library, preview, apply, savePresets, close, host, current }) {
  const screen = overlay ? previewOverlay(host, current) : null
  let draft = appearance(values, overlay)
  let custom = [...library]
  const stage = div('style-sample')
  const body = div('style-fields')
  const note = sub('')
  note.setAttribute('role', 'status')
  const done = button(overlay ? 'Применить в OBS' : 'Применить', () => {
    apply(draft)
    close()
  }, 'primary', 'check')
  const header = spread(txt(overlay ? 'Вид в OBS' : 'Вид чата'))
  if (screen) header.append(button('Предпросмотр OBS', screen.expand, 'flat', 'pop', true))
  header.append(button('Закрыть', close, 'flat', 'cross', true))
  panel.replaceChildren(
    header,
    ...(screen ? [] : [div('sample-mat', stage)]), body,
    div('style-actions', button('Отмена', close, 'flat'), done),
  )
  function update() {
    if (screen) return screen.update(draft)
    renderLines(stage, draft.layout === 'journal' ? samples.slice(0, 1) : samples, draft)
    stage.style.zoom = Math.min(1, (draft.layout === 'bubbles' ? 16 : 20) / draft.font)
    preview(draft)
  }
  function load(values) {
    draft = appearance(values, overlay)
    fields()
    update()
  }
  function fields() {
    const group = (title, open = false) => {
      const area = tree('details', 'style-group', el('summary', '', title))
      area.open = open
      body.append(area)
      return area
    }
    const add = (area, name, key, kind, opts = []) => {
      const ctrl = el(kind === 'select' ? 'select' : 'input')
      const label = tree('label', 'style-field ' + kind, span(name))
      const readout = el('output')
      ctrl.setAttribute('aria-label', name)
      if (kind === 'select') {
        for (const [id, desc] of opts) ctrl.add(new Option(desc, id))
      } else ctrl.type = kind
      if (kind === 'range' || kind === 'number') {
        ctrl.min = opts[0]
        ctrl.max = opts[1]
        if (overlay && key === 'gap') ctrl.step = '0.01'
        if (kind === 'range') {
          readout.textContent = draft[key]
          label.append(readout)
        }
      }
      if (kind === 'checkbox') ctrl.checked = draft[key]
      else ctrl.value = draft[key]
      ctrl.oninput = () => {
        if (kind === 'number' && !ctrl.validity.valid) return
        draft[key] = kind === 'checkbox' ? ctrl.checked :
          kind === 'number' || kind === 'range' ? Number(ctrl.value) : ctrl.value
        readout.textContent = ctrl.value
        update()
      }
      if (kind === 'number') {
        ctrl.required = true
        ctrl.onchange = () => {
          ctrl.value = Math.max(opts[0], Math.min(opts[1], Math.round(Number(ctrl.value) || 0)))
          ctrl.oninput()
        }
      }
      label.append(ctrl)
      area.append(label)
      return ctrl
    }
    const grid = div('preset-grid')
    for (const [key, p] of Object.entries(presets)) {
      const b = pressed(button(p.name, () => load(applyPreset(draft, key, overlay)), 'preset'), draft.layout === key)
      b.prepend(div('layout-icon ' + key, el('i'), el('i'), el('i')))
      grid.append(b)
    }
    body.replaceChildren(grid)
    const saved = group('Мои пресеты' + (custom.length ? ' · ' + custom.length : ''))
    for (const p of custom) {
      const remove = button('Удалить ' + p.name, () => {
        if (!remove.dataset.confirm) {
          remove.dataset.confirm = '1'
          remove.replaceChildren('Удалить?')
          return
        }
        custom = custom.filter((v) => v !== p)
        savePresets(custom)
        fields()
        body.querySelector('details').open = true
      }, 'flat', 'trash', true)
      saved.append(div('preset-row', button(p.name, () => load(p.values)), remove))
    }
    const title = el('input')
    title.placeholder = 'Имя пресета'
    title.maxLength = 36
    title.setAttribute('aria-label', title.placeholder)
    const save = button('Сохранить пресет', () => {
      const name = title.value.trim()
      if (!name) { title.focus(); return }
      if (custom.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
        note.textContent = 'Такое имя уже есть'
        return
      }
      if (custom.length >= 12) { note.textContent = 'Можно сохранить 12 пресетов'; return }
      custom = [...custom, { name, values: { ...draft } }]
      savePresets(custom)
      note.textContent = 'Пресет сохранён'
      fields()
      body.querySelector('details').open = true
    }, '', 'plus', true)
    saved.append(div('preset-row', title, save), note)
    const type = group('Текст и строки', true)
    const layout = add(type, 'Композиция', 'layout', 'select', [
      ['classic', 'Строка'], ['bubbles', 'Плашки'], ['journal', 'Ник сверху'], ['compact', 'Плотно'],
    ])
    layout.onchange = () => grid.querySelectorAll('button').forEach((b, i) =>
      pressed(b, Object.keys(presets)[i] === draft.layout))
    const font = add(type, 'Шрифт', 'family', 'text')
    const list = el('datalist')
    list.id = 'chat-typefaces'
    for (const f of ['Segoe UI', 'Arial', 'Verdana', 'Inter', 'Georgia', 'Consolas', 'Tahoma', 'Calibri', 'Trebuchet MS', 'Times New Roman'])
      list.append(new Option(f, f))
    font.maxLength = 100
    font.setAttribute('list', list.id)
    font.title = 'Выберите или введите название установленного шрифта'
    type.append(list)
    add(type, 'Край', 'align', 'select', [['left', 'Левый'], ['right', 'Правый']])
    add(type, 'Текст, px', 'font', 'range', [8, 120])
    add(type, 'Смайлы, px', 'size', 'range', [12, 72])
    add(type, 'Отступ, px', 'gap', 'range', [0, 20])
    add(type, 'Высота строки, %', 'line', 'range', [100, 200])
    const colors = group('Фон и цвета')
    add(colors, 'Подложка', 'panel', 'select', [
      ['transparent', 'Нет'], ['messages', 'Под строками'], ['chat', 'Под чатом'], ['window', 'Всё окно'],
    ])
    add(colors, 'Фон', 'bg', 'color')
    add(colors, 'Непрозрачность, %', 'opacity', 'range', [0, 100])
    add(colors, 'Сообщения', 'fg', 'color')
    add(colors, 'Цвет ников Twitch', 'color', 'checkbox')
    add(colors, 'Повышать контраст ников', 'readable', 'checkbox')
    add(colors, 'Чередовать строки', 'rows', 'checkbox')
    add(colors, 'Тёмная обводка', 'outline', 'checkbox')
    const extra = group(overlay ? 'Показ в OBS' : 'Отображение')
    add(extra, 'Время', 'time', 'checkbox')
    add(extra, 'Бейджи Twitch', 'badges', 'checkbox')
    add(extra, 'Анимация', 'animate', 'checkbox')
    add(extra, 'Затухание сверху', 'fade', 'checkbox')
    if (overlay) {
      add(extra, 'Лимит сообщений', 'limit', 'number', [1, 150])
      add(extra, 'Исчезают через, с', 'lifetime', 'number', [0, 86400])
      extra.append(sub('0 — оставлять сообщения на экране'))
    }
    body.append(button('Сбросить настройки', () => load({}), 'flat', 'rewind'))
    body.scrollTop = 0
  }
  fields()
  update()
  return screen
}
