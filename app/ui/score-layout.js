import { button, div, el, icon, pressed, row, span, spread, sub, tree, txt } from './ui.js'
import { fitPosition, maxScale, resizeLayout, scoreIds, scoreLayout, scoreView } from './score.mjs'
import { renderScore } from './score-art.js'

// Keep the reference image in this WebView only. Never copy it into a profile,
// a scene, the clipboard or an OBS message. Blob URLs expire with the window.
let reference
const labels = { generators: 'Генераторы', hooks: 'Повесы', escapes: 'Сбежавшие', timer: 'Таймер' }
const sizes = [[1280, 720], [1920, 1080], [2560, 1440], [3440, 1440], [3840, 2160], [1080, 1920]]
const px = value => value + 'px'

function numberField(key, label, apply) {
  const field = el('input')
  field.type = 'number'
  field.dataset.layoutField = key
  field.setAttribute('aria-label', label)
  field.min = key === 'scale' ? 10 : 0
  field.onchange = () => apply(field.valueAsNumber)
  field.onkeydown = e => { if (e.key === 'Enter') field.blur() }
  return field
}

export function editScoreLayout(state, onClose) {
  const { items } = state
  let draft = { layout: structuredClone(state.layout), visibility: {} }
  const past = [], future = []
  const visible = id => draft.visibility[id] ?? items[id].visible
  let selected = scoreIds.find(id => items[id].active && visible(id)) || 'timer'
  let zoom = 1, gesture, timer, loading = 0, closed = false
  const nodes = new Map()
  const dialog = el('dialog')
  dialog.id = 'score-layout'
  dialog.setAttribute('aria-label', 'Расположение элементов')
  const backdrop = el('img', 'sl-backdrop')
  backdrop.alt = ''
  backdrop.draggable = false
  const screen = div('sl-screen', backdrop)
  const work = div('sl-work', screen)
  const list = div('sl-list')
  const count = sub('')
  const selectedLabel = txt('', 'sl-selected')
  const dimensions = sub('')
  const status = sub('', 'sl-status')
  const message = sub('', 'sl-message')
  message.setAttribute('role', 'status')
  const file = el('input')
  file.type = 'file'
  file.hidden = true
  file.accept = 'image/png,image/jpeg,image/webp'
  const resolution = el('select')
  resolution.setAttribute('aria-label', 'Размер холста')
  const remove = button('Убрать скриншот', () => setReference(null), 'flat', 'trash', true)
  const upload = button('Скриншот', () => file.click(), '', 'picture')
  upload.title = 'Выбрать скриншот для подложки или вставить через Ctrl+V'
  const grid = pressed(button('Сетка', () => {
    pressed(grid, screen.classList.toggle('sl-grid'))
  }, 'flat', 'grid'), false)
  const undo = button('Отменить действие', () => restore(past, future), 'flat', 'undo', true)
  const redo = button('Вернуть действие', () => restore(future, past), 'flat', 'redo', true)
  const reset = button('По умолчанию', () => {
    remember()
    const { width, height } = draft.layout
    draft.layout = scoreLayout(items, { width, height })
    refresh()
  }, 'flat', 'rewind')
  reset.title = 'Вернуть исходное расположение и масштаб всех элементов'
  const save = button('Сохранить', () => finish(true), 'primary', 'check')
  const cancel = button('Отмена', () => finish(false), 'flat')
  const fields = {}
  for (const [key, label] of [['x', 'Координата X'], ['y', 'Координата Y'], ['scale', 'Масштаб в процентах']]) {
    fields[key] = numberField(key, label, value => {
      if (Number.isFinite(value)) {
        remember()
        move({ [key]: key === 'scale' ? value / 100 : value })
      }
      const position = draft.layout.positions[selected]
      fields[key].value = key === 'scale' ? Math.round(position.scale * 100) : position[key]
    })
  }
  const slider = el('input')
  slider.type = 'range'
  slider.setAttribute('aria-label', 'Масштаб')
  slider.min = 10
  slider.onpointerdown = remember
  slider.onkeydown = e => { if (!e.repeat && e.key.startsWith('Arrow')) remember() }
  slider.oninput = () => move({ scale: slider.valueAsNumber / 100 })
  const inspector = div('sl-inspect',
    spread(selectedLabel, dimensions),
    div('sl-xy', ...['x', 'y'].map(key => tree('label', '', span(key.toUpperCase()), fields[key]))),
    spread(span('Масштаб'), tree('label', 'sl-percent', fields.scale, span('%'))), slider)
  const header = div('sl-header',
    row(icon('layers', 20), el('h1', '', 'Расположение'), status),
    row(undo, redo, cancel, save))
  const tools = div('sl-tools', row(upload, remove, file, grid), row(icon('screen'), resolution))
  const help = div('sl-help', sub('Перетащите элемент или двигайте стрелками. Shift — шаг 10 пикселей.'), reset)
  dialog.append(header, div('sl-body',
    div('sl-main', tools, work, message, help),
    div('sl-sidebar', spread(el('h2', '', 'Элементы'), count), list, inspector)))

  function remember() {
    past.push(structuredClone(draft))
    if (past.length > 50) past.shift()
    future.length = 0
  }
  function restore(from, to) {
    if (!from.length || gesture) return
    to.push(draft)
    draft = from.pop()
    refresh()
  }
  function inspect() {
    const layout = draft.layout
    const item = items[selected]
    const { x, y, scale } = layout.positions[selected]
    const w = item.width * scale, h = item.height * scale
    selectedLabel.textContent = labelFor(selected)
    dimensions.textContent = Math.round(w) + ' × ' + Math.round(h)
    fields.x.max = Math.floor(layout.width - w)
    fields.y.max = Math.floor(layout.height - h)
    fields.scale.max = Math.round(maxScale(item, layout) * 100)
    slider.max = Math.min(fields.scale.max, Math.max(250, Math.round(scale * 100)))
    if (document.activeElement !== fields.x) fields.x.value = x
    if (document.activeElement !== fields.y) fields.y.value = y
    if (document.activeElement !== fields.scale) fields.scale.value = Math.round(scale * 100)
    slider.value = Math.round(scale * 100)
    undo.disabled = !past.length
    redo.disabled = !future.length
    const changed = Object.keys(draft.visibility).length || JSON.stringify(layout) !== JSON.stringify(state.layout)
    status.textContent = changed ? 'Не сохранено' : ''
  }
  function move(patch) {
    const { positions } = draft.layout
    positions[selected] = fitPosition(items[selected], draft.layout, { ...positions[selected], ...patch })
    place(selected)
    inspect()
  }
  function place(id) {
    const { layer, art } = nodes.get(id)
    const { x, y, scale } = draft.layout.positions[id]
    const factor = scale * zoom
    layer.style.left = px(x * zoom)
    layer.style.top = px(y * zoom)
    layer.style.width = px(items[id].width * factor)
    layer.style.height = px(items[id].height * factor)
    art.style.transform = 'scale(' + factor + ')'
  }
  function resize() {
    const { width, height } = draft.layout
    zoom = Math.min(work.clientWidth / width, work.clientHeight / height)
    screen.style.width = px(width * zoom)
    screen.style.height = px(height * zoom)
    for (const id of scoreIds) place(id)
  }
  function labelFor(id) {
    return labels[id] || items[id].text.trim() || 'Плашка ' + id.slice(4)
  }
  function select(id) {
    selected = id
    refresh()
    nodes.get(id).entry.scrollIntoView({ block: 'nearest' })
  }
  function toggle(id) {
    remember()
    const next = !visible(id)
    if (next === items[id].visible) delete draft.visibility[id]
    else draft.visibility[id] = next
    refresh()
  }
  function refresh() {
    if (closed) return
    const active = scoreIds.filter(id => items[id].active)
    const displayed = active.filter(id => visible(id) && (labels[id] || items[id].text.trim()))
    count.textContent = displayed.length + ' из ' + active.length
    const { width, height } = draft.layout
    selectResolution(width, height)
    for (const [id, { entry, pick, name, eye, layer, art }] of nodes) {
      entry.hidden = !items[id].active
      layer.hidden = !displayed.includes(id)
      const current = selected === id
      const label = labelFor(id)
      name.textContent = label
      pick.title = label
      pick.setAttribute('aria-label', label)
      eye.title = (visible(id) ? 'Скрыть' : 'Показать') + ' · ' + label
      eye.setAttribute('aria-label', eye.title)
      pressed(pick, current)
      pressed(eye, visible(id))
      entry.classList.toggle('sl-current', current)
      layer.classList.toggle('sl-current', current)
      layer.setAttribute('aria-label', label)
      if (!layer.hidden) renderScore(art, scoreView(state, id))
    }
    resize()
    inspect()
  }

  function pointerDown(event, id) {
    if (event.button !== 0 || gesture || !event.isPrimary) return
    event.preventDefault()
    const { layer } = nodes.get(id)
    layer.focus({ preventScroll: true })
    select(id)
    const { x, y, scale } = draft.layout.positions[id]
    gesture = {
      id, pointer: event.pointerId, x, y, scale, startX: event.clientX, startY: event.clientY,
      resizing: event.target.classList.contains('sl-handle'), changed: false,
    }
    layer.setPointerCapture(event.pointerId)
  }
  function pointerMove(event) {
    if (!gesture || event.pointerId !== gesture.pointer) return
    const dx = (event.clientX - gesture.startX) / zoom
    const dy = (event.clientY - gesture.startY) / zoom
    if (!gesture.changed) {
      if (Math.abs(dx) + Math.abs(dy) < 1) return
      remember()
      gesture.changed = true
    }
    if (gesture.resizing) {
      const { width, height } = items[gesture.id]
      const delta = (dx * width + dy * height) / (width ** 2 + height ** 2)
      move({ scale: gesture.scale + delta })
    } else {
      const step = event.shiftKey ? 10 : 1
      const snap = n => Math.round(n / step) * step
      move({ x: snap(gesture.x + dx), y: snap(gesture.y + dy) })
    }
  }
  function pointerEnd(event) {
    if (event.pointerId === gesture?.pointer) gesture = null
  }
  function nudge(event, id) {
    const delta = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key]
    if (!delta || gesture) return
    event.preventDefault()
    if (id !== selected) select(id)
    const { x, y } = draft.layout.positions[id]
    const step = event.shiftKey ? 10 : 1
    if (!event.repeat) remember()
    move({ x: x + step * delta[0], y: y + step * delta[1] })
  }
  for (const id of scoreIds) {
    const name = span('')
    const mark = labels[id] ? icon(id === 'timer' ? 'clock' : 'dial') : span(id.slice(4), 'sl-index')
    const pick = button('', () => select(id), 'flat sl-pick')
    pick.append(mark, name)
    pick.onkeydown = event => nudge(event, id)
    const eye = button('Видимость', () => toggle(id), 'flat sl-eye', 'eye', true)
    const entry = div('sl-entry', pick, eye)
    const art = div('sl-art')
    const handle = div('sl-handle')
    handle.title = 'Потяните за угол, чтобы изменить масштаб'
    const layer = div('sl-layer', art, handle)
    layer.dataset.layerId = id
    layer.tabIndex = 0
    layer.setAttribute('role', 'button')
    layer.onpointerdown = event => pointerDown(event, id)
    layer.onpointermove = pointerMove
    layer.onlostpointercapture = layer.onpointercancel = layer.onpointerup = pointerEnd
    layer.onkeydown = event => {
      if (event.key === 'Enter' || event.key === ' ') select(id)
      else nudge(event, id)
    }
    screen.append(layer)
    list.append(entry)
    nodes.set(id, { entry, pick, name, eye, layer, art })
  }

  function selectResolution(width, height) {
    const value = width + 'x' + height
    if (![...resolution.options].some(o => o.value === value))
      resolution.add(new Option(width + ' × ' + height, value))
    resolution.value = value
  }
  function syncReference() {
    const { width, height } = draft.layout
    const options = [...sizes, [width, height]]
    if (reference) {
      backdrop.src = reference.url
      if (reference.width >= 640 && reference.width <= 7680 && reference.height >= 360 && reference.height <= 4320)
        options.push([reference.width, reference.height])
    } else backdrop.removeAttribute('src')
    resolution.replaceChildren()
    for (const [w, h] of options) selectResolution(w, h)
    selectResolution(width, height)
    remove.hidden = backdrop.hidden = !reference
    message.textContent = reference ? 'Скриншот виден только здесь. В OBS попадут только элементы оверлея.'
      : 'Можно перетащить скриншот игры сюда или вставить его из буфера обмена (Ctrl+V).'
  }
  function setReference(next) {
    loading++
    if (reference) URL.revokeObjectURL(reference.url)
    reference = next
    syncReference()
  }
  async function loadImage(image) {
    if (!image) return
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(image.type)) {
      message.textContent = 'Для подложки выберите PNG, JPEG или WebP.'
      return
    }
    const ticket = ++loading
    const probe = new Image()
    const url = URL.createObjectURL(image)
    probe.src = url
    try {
      await probe.decode()
      if (ticket === loading && !closed) {
        setReference({ url, width: probe.naturalWidth, height: probe.naturalHeight })
        return
      }
    } catch {
      if (ticket === loading) message.textContent = 'Не удалось открыть скриншот. Попробуйте другое изображение.'
    }
    URL.revokeObjectURL(url)
  }
  file.onchange = () => {
    loadImage(file.files[0])
    file.value = ''
  }
  dialog.onpaste = event => {
    const image = event.clipboardData.files[0]
    if (image) { event.preventDefault(); loadImage(image) }
  }
  dialog.ondragover = event => event.preventDefault()
  dialog.ondrop = event => {
    event.preventDefault()
    loadImage(event.dataTransfer.files[0])
  }
  resolution.onchange = () => {
    const [width, height] = resolution.value.split('x').map(Number)
    remember()
    draft.layout = resizeLayout(items, draft.layout, width, height)
    refresh()
  }
  function finish(commit) {
    if (closed) return
    closed = true
    observer.disconnect()
    clearInterval(timer)
    for (const { art } of nodes.values()) renderScore(art, null)
    dialog.close()
    dialog.remove()
    onClose(commit ? { op: 'arrange', ...draft } : null)
  }
  dialog.oncancel = event => { event.preventDefault(); finish(false) }
  dialog.onkeydown = event => {
    if (!event.ctrlKey) return
    if (event.code === 'KeyS') { event.preventDefault(); save.focus(); finish(true) }
    else if (event.target.tagName !== 'INPUT' && ['KeyZ', 'KeyY'].includes(event.code)) {
      event.preventDefault()
      if (event.code === 'KeyY' || event.shiftKey) restore(future, past)
      else restore(past, future)
    }
  }
  const observer = new ResizeObserver(resize)
  document.body.append(dialog)
  syncReference()
  dialog.showModal()
  observer.observe(work)
  refresh()
  let lastTime
  timer = setInterval(() => {
    const { art, layer } = nodes.get('timer')
    if (layer.hidden || state.timer.status !== 'running') return
    const view = scoreView(state, 'timer')
    if (lastTime !== view.text) renderScore(art, view)
    lastTime = view.text
  }, 150)
  return { refresh, cancel: () => finish(false) }
}
