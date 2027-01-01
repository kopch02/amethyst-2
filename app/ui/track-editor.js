import { button, div, el, pressed, row, span, spread, sub, tree } from './ui.js'
import { trackLook, trackRanges } from './track-look.mjs'
import { renderTrack } from './track.js'

const presets = [
  ['Мята', trackLook()],
  ['От обложки', trackLook({ blur: true, background: '#170f29', accent: '#ffe2b7', radius: 25 })],
  ['Светлая', trackLook({ text: '#212331', background: '#faf8ff', accent: '#6641ad', opacity: 100 })],
  ['Без фона', trackLook({ cover: false, opacity: 0, size: 115, accent: '#ffce88', radius: 0 })],
]
const contentKeys = ['artist', 'source', 'progress', 'requester']

// The example never enters the playback queue or the OBS snapshot.
const example = {
  source: 'YouTube', by: 'Лиса', title: 'На краю лета', artist: 'Лунный берег',
  duration: 200000, elapsed: 78000,
}

export function editTrack(values, current, apply, close) {
  const modal = el('dialog', 'track-editor')
  modal.setAttribute('aria-label', 'Оформление «Сейчас играет»')
  const preview = div('track-preview')
  const stage = div('track-stage', preview)
  let draft = trackLook(values)
  let sample = false
  const liveButton = button('Текущий трек', () => { sample = false; update() }, 'flat')
  const sampleButton = button('Пример заказа', () => { sample = true; update() }, 'flat')
  const choices = div('track-presets')
  const colors = div('track-colors')
  const controls = div('track-controls')
  const toggles = div('track-toggles')
  const fields = []

  function update() {
    const showExample = sample || !current
    stage.classList.toggle('example', showExample)
    liveButton.disabled = !current
    pressed(liveButton, !showExample)
    pressed(sampleButton, showExample)
    presets.forEach(([, preset], index) => {
      pressed(choices.children[index], Object.keys(preset).every((key) =>
        contentKeys.includes(key) || draft[key] === preset[key]))
    })
    renderTrack(preview, showExample ? example : current, draft)
  }
  function load(value) {
    draft = trackLook(value)
    for (const sync of fields) sync()
    update()
  }
  for (const [title, preset] of presets) {
    const pick = button(title, () => {
      const next = { ...preset }
      for (const key of contentKeys) next[key] = draft[key]
      load(next)
    })
    const swatch = div('track-swatch')
    swatch.style.backgroundColor = preset.opacity ? preset.background : 'transparent'
    swatch.style.color = preset.accent
    pick.prepend(swatch)
    choices.append(pick)
  }
  function field(group, key, label, type, unit = '') {
    const input = el('input')
    input.type = type
    input.setAttribute('aria-label', label)
    const checkbox = type === 'checkbox'
    const control = tree('label', checkbox ? 'check' : '', span(label))
    const value = span('', 'track-value')
    if (type === 'range') {
      const [min, max] = trackRanges[key]
      input.min = min
      input.max = max
      control.append(value)
    }
    if (checkbox) control.prepend(input)
    else control.append(input)
    const displayValue = () => {
      if (!unit) return
      value.textContent = draft[key] + unit
      input.setAttribute('aria-valuetext', value.textContent)
    }
    fields.push(() => {
      if (checkbox) input.checked = draft[key]
      else input.value = draft[key]
      displayValue()
    })
    input.oninput = () => {
      draft[key] = checkbox ? input.checked : type === 'range' ? input.valueAsNumber : input.value
      displayValue()
      update()
    }
    group.append(control)
  }
  field(colors, 'background', 'Фон', 'color')
  field(colors, 'text', 'Текст', 'color')
  field(colors, 'accent', 'Акцент', 'color')
  field(controls, 'size', 'Размер текста', 'range', '%')
  field(controls, 'opacity', 'Непрозрачность фона', 'range', '%')
  field(controls, 'radius', 'Скругление', 'range', ' px')
  for (const [key, name] of [
    ['cover', 'Обложка'], ['blur', 'Фон из обложки'],
    ['artist', 'Исполнитель'], ['source', 'Сервис'],
    ['progress', 'Прогресс'], ['requester', 'Кто заказал'],
  ]) field(toggles, key, name, 'checkbox')
  controls.append(toggles)
  const cancel = () => modal.close()
  modal.append(
    spread(el('h2', '', 'Сейчас играет'), button('Закрыть', cancel, 'flat', 'cross', true)),
    div('track-layout',
      div('track-design',
        spread(row(liveButton, sampleButton), sub('480 × 144')),
        stage, choices, colors),
      controls),
    sub('Пример виден только здесь. «Применить» обновит карточку в ленте, доке «Музыка» и OBS.'),
    spread(button('Сбросить', () => load(), 'flat', 'rewind'),
      row(button('Отмена', cancel, 'flat'), button('Применить', () => {
        apply(draft)
        modal.close()
      }, 'primary', 'check'))),
  )
  modal.onclose = () => {
    modal.remove()
    close()
  }
  load(draft)
  document.body.append(modal)
  modal.showModal()
  return (track) => {
    current = track
    update()
  }
}
