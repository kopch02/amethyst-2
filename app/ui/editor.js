import { el, tree, div, span, txt, sub, paths, icon, button, pressed, logo, native, send } from './ui.js'
import { pick } from './core.mjs'
import { legacyRules } from './legacy-alerts.mjs'
let board,
  root = document,
  save = () => {},
  db,
  opening,
  ready
function library() {
  return opening ??= new Promise((ok, no) => {
    const req = indexedDB.open('AmethystMedia', 1)
    req.onblocked = () => no(Error('library'))
    req.onupgradeneeded = () => req.result.createObjectStore('images')
    req.onerror = () => no(req.error)
    req.onsuccess = () => {
      db = req.result
      const get = db.transaction('images').objectStore('images').getAll()
      get.onsuccess = () => {
        assets.push(...get.result)
        ok()
      }
      get.onerror = () => no(get.error)
    }
  })
}
async function rememberImage(image) {
  if (!db) throw Error('library')
  await new Promise((ok, no) => {
    const t = db.transaction('images', 'readwrite')
    t.oncomplete = ok
    t.onabort = no
    t.onerror = no
    t.objectStore('images').put(image, assets.length)
  })
  assets.push(image)
}
const names = ['Кот', 'Кристалл', 'Сердце', 'Привидение', 'Подарок', 'Чашка чая', 'Планета', 'Корона']
const drawings = ['cat', 'gem', 'heart', 'ghost', 'gift', 'tea', 'orbit', 'crown']
const palette = ['#ffd585', '#80e6c6', '#a7ceff', '#c6a9ff', '#ff9fb8', '#ffac7b']
const services = ['DonationAlerts', 'DonateX', 'Фолловеры'],
  assets = []
const defaults = (type, amount, art, color) => ({
  type,
  amount,
  art,
  color,
  mode: 0,
  scale: 20,
  duration: 7,
  intro: 1,
  tail: 1,
  font: 0,
  voice: 75,
  sound: 55,
  order: 0,
  layout: 0,
})
const fresh = () => [
  defaults(0, 0, 2, palette[4]),
  defaults(1, 10000, 1, palette[1]),
  defaults(2, 50000, 0, palette[0]),
  defaults(1, 100000, 7, palette[3]),
]
const audioModes = ['widget', 'chime', 'file', 'off']
const freshFollow = () => ({
  ...defaults(0, 0, 2, palette[1]), scale: 22, duration: 5, sound: 75,
  caption: 'Новый фолловер', audio: 'widget',
})
let followTools = {}
let author = 'Лиса',
  phrase = 'Удачи с последним боссом!'
const families = ['Segoe UI', 'Verdana', 'Georgia', 'Tahoma', 'Consolas']
let lists = [fresh(), fresh(), [freshFollow()]],
  service = 0,
  selected = [2, 2, 0],
  edit = '',
  tab = 0,
  testing = false,
  example = 50000,
  note = '',
  undo = null,
  stamp = '',
  bad = false,
  job = 0
lists[1][2].art = 6
lists[1][2].color = palette[2]
const list = () => lists[service],
  active = () => list()[selected[service]]
const fmt = (n) => (n / 100).toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + ' ₽'
const label = (r) => (r.type ? (r.type === 1 ? 'От ' : 'Ровно ') + fmt(r.amount) : 'Остальные суммы')
const artName = (art) => names[art] || 'Свой файл ' + (art - 7)
function matches(sum) {
  return pick(list(), sum)
}
function money(val) {
  const p = val.trim().replace(',', '.').split('.')
  if (
    !p[0] ||
    p.length > 2 ||
    p[0].length > 7 ||
    (p[1] || '').length > 2 ||
    p.some((x) => /[^0-9]/.test(x))
  )
    return -1
  return Number(p[0]) * 100 + Number((p[1] || '').padEnd(2, '0'))
}
function persist() {
  save(structuredClone({ version: 2, lists: lists.slice(0, 2), follow: lists[2][0],
    service, selected: selected.slice(0, 2), tab, example }))
}
function followRule(raw = {}) {
  const r = freshFollow()
  if (!raw) return r
  for (const [key, min, max] of [
    ['art', 0, 7 + assets.length], ['mode', 0, 2], ['scale', 14, 30], ['layout', 0, 2],
    ['font', 0, families.length - 1], ['sound', 0, 100], ['duration', 3, 20],
  ]) if (Number.isInteger(raw[key]) && raw[key] >= min && raw[key] <= max) r[key] = raw[key]
  if (typeof raw.caption === 'string') r.caption = raw.caption.slice(0, 120)
  if (audioModes.includes(raw.audio)) r.audio = raw.audio
  if (/^#[0-9a-f]{6}$/i.test(raw.color)) r.color = raw.color
  return r
}
function restore(a) {
  const follow = followRule(a?.follow)
  lists[2] = [follow]
  if (
    a?.version === 2 &&
    JSON.stringify(a) !== stamp &&
    Array.isArray(a.lists) &&
    a.lists.length === 2 &&
    a.lists.every(
      (l) =>
        Array.isArray(l) &&
        l.length &&
        l[0].type === 0 &&
        l.every(
          (r) =>
            r &&
            Number.isInteger(r.art) &&
            r.art >= 0 &&
            r.art < 8 + assets.length &&
            [0, 1, 2].includes(r.type) &&
            Number.isSafeInteger(r.amount) &&
            /^#[0-9a-f]{6}$/i.test(r.color),
        ),
    )
  ) {
    lists = a.lists.map((l) => l.map((r) => ({ ...defaults(0, 0, 0, palette[0]), ...r })))
    lists.push([follow])
    service = [0, 1, 2].includes(a.service) ? a.service : 0
    selected = lists.map((l, i) =>
      Number.isInteger(a.selected?.[i]) && l[a.selected[i]] ? a.selected[i] : 0,
    )
    tab = [0, 1, 2].includes(a.tab) ? a.tab : 0
    testing = service !== 2 && !!a.testing
    if (service === 2 && tab > 1) tab = 0
    example = Number.isSafeInteger(a.example) ? a.example : 50000
    edit = ''
    stamp = JSON.stringify(a)
  }
}
function refresh(msg = '', error = false) {
  note = msg
  bad = error
  draw()
  persist()
}
function remember() {
  undo = { service, rows: list().map((r) => ({ ...r })), n: selected[service] }
}
function change(fn, msg = '') {
  remember()
  fn()
  refresh(msg)
}
function choose(r) {
  selected[service] = list().indexOf(r)
  edit = ''
  testing = false
  refresh()
}
function field(name, input) {
  input.setAttribute('aria-label', name)
  return tree('label', 'ar-control', span(name), input)
}
function dropdown(names, index) {
  const s = el('select', 'cursor-interaction')
  names.forEach((v, n) => s.add(new Option(v, n)))
  s.selectedIndex = index
  return s
}
function amountInput(value) {
  const t = el('input')
  t.type = 'text'
  t.inputMode = 'decimal'
  t.maxLength = 10
  t.placeholder = 'Например, 750'
  t.value = value ? String(value / 100).replace('.', ',') : ''
  t.autocomplete = 'off'
  return t
}
function ruleForm() {
  const r = active(),
    isNew = edit !== 'edit'
  const form = div('ar-form'),
    cancel = button(
      'Отмена',
      () => {
        edit = ''
        refresh()
      },
      'az-flat',
    )
  if (edit === 'remove') {
    form.append(
      txt('Удалить «' + label(r) + '»?'),
      div(
        'az-row',
        cancel,
        button(
          'Удалить',
          () =>
            change(() => {
              list().splice(selected[service], 1)
              selected[service] = 0
              edit = ''
            }, 'Вариант удалён'),
          'az-delete',
        ),
      ),
    )
    return form
  }
  const kind = dropdown(['От', 'Ровно'], r.type === 2 && edit !== 'add' ? 1 : 0),
    amount = amountInput(isNew ? 0 : r.amount)
  const message = sub('', 'ar-bad')
  message.setAttribute('role', 'alert')
  message.hidden = true
  function submit() {
    const a = money(amount.value),
      type = kind.selectedIndex + 1
    const conflict = list().find((x) => x.type === type && x.amount === a && (isNew || r !== x))
    if (a <= 0 || conflict) {
      message.hidden = false
      message.textContent = conflict
        ? 'Такой вариант уже есть'
        : 'Введите сумму больше нуля, до двух знаков после запятой'
      amount.focus({ preventScroll: true })
      return
    }
    const obj = edit === 'add' ? defaults(type, a, 4, palette[1]) : { ...r, type, amount: a }
    remember()
    if (isNew) list().push(obj)
    else list()[selected[service]] = obj
    tab = 0
    choose(obj)
  }
  amount.onkeydown = (e) => {
    if (e.key === 'Enter') submit()
  }
  form.append(
    txt(edit === 'copy' ? 'Копия варианта' : isNew ? 'Новый вариант' : 'Изменить сумму'),
    field('Условие', kind),
    field('Сумма, ₽', amount),
    message,
    div('az-row', cancel, button(isNew ? 'Создать' : 'Применить', submit, 'az-main')),
  )
  return form
}
function hero(r) {
  if (r.art < 8)
    return root.querySelector('.az-' + drawings[r.art]).content.firstElementChild.cloneNode(true)
  const a = assets[r.art - 8]
  if (!a) return hero({ ...r, art: 0 })
  if (!r.mode) {
    const img = el('img', 'ar-hero')
    img.alt = 'Своя картинка'
    img.src = a.url
    return img
  }
  const canvas = el('canvas', 'ar-hero')
  canvas.width = a.w
  canvas.height = a.h
  canvas.setAttribute('role', 'img')
  canvas.setAttribute('aria-label', 'Свой рисунок')
  const ctx = canvas.getContext('2d')
  const data = new ImageData(new Uint8ClampedArray(a.bytes), a.w, a.h),
    d = data.data
  const rgb = [1, 3, 5].map((k) => parseInt(r.color.slice(k, k + 2), 16))
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue
    const dist = Math.max(
      Math.abs(d[i] - a.target[0]),
      Math.abs(d[i + 1] - a.target[1]),
      Math.abs(d[i + 2] - a.target[2]),
    )
    const f = r.mode === 1 ? 1 : Math.max(0, Math.min(1, (108 - dist) / 44))
    for (let j = 0; j < 3; j++) d[i + j] = d[i + j] * (1 - f) + rgb[j] * f
  }
  ctx.putImageData(data, 0, 0)
  return canvas
}
async function decodeAsset(url, drawing) {
  const im = new Image()
  im.src = url
  await im.decode()
  if (!im.naturalWidth || im.naturalHeight * im.naturalWidth > 20000000) throw Error()
  const scale = Math.min(1, 330 / Math.max(im.naturalHeight, im.naturalWidth))
  const c = el('canvas'),
    w = (c.width = Math.max(1, Math.round(im.naturalWidth * scale))),
    h = (c.height = Math.max(1, Math.round(im.naturalHeight * scale)))
  const ctx = c.getContext('2d')
  ctx.drawImage(im, 0, 0, w, h)
  const bytes = ctx.getImageData(0, 0, w, h).data
  let alpha = false,
    top = 0,
    target = null
  const histogram = new Map()
  for (let j = 0; j < bytes.length; j += 4) {
    if (bytes[j + 3] < 12) {
      alpha = true
      continue
    }
    const rgb = [bytes[j], bytes[j + 1], bytes[j + 2]],
      key = rgb.map((v) => v >> 5).join('-')
    const count = (histogram.get(key) || 0) + 1
    histogram.set(key, count)
    const score = count * (1 + (Math.max(...rgb) - Math.min(...rgb)) / 32)
    if (score > top) {
      top = score
      target = rgb
    }
  }
  if (!target) throw Error()
  const mode = drawing ? (alpha ? 1 : 2) : 0
  return { url, bytes, w, h, target, alpha, mode }
}
async function loadAsset(file, drawing) {
  if (!file) return
  const dest = active(),
    ticket = ++job
  if (
    !['image/png', 'image/webp', 'image/jpeg', 'image/gif'].includes(file.type) ||
    file.size > 8 * 1024 * 1024
  ) {
    refresh('Нужны PNG, WebP, JPEG или GIF до 8 МБ', true)
    return
  }
  try {
    const url = await new Promise((ok, no) => {
      const reader = new FileReader()
      reader.onload = () => ok(reader.result)
      reader.onerror = no
      reader.readAsDataURL(file)
    })
    const image = await decodeAsset(url, drawing)
    if (ticket !== job || dest !== active()) return
    await rememberImage(image)
    if (ticket !== job || dest !== active()) return
    change(
      () => {
        dest.art = assets.length + 7
        dest.mode = image.mode
      },
      drawing ? 'Рисунок добавлен в «Мои»' : 'Картинка добавлена в «Мои»',
    )
  } catch {
    if (ticket === job) refresh('Не удалось прочитать изображение. Попробуйте другой файл.', true)
  }
}
function fileButton(drawing) {
  const input = el('input')
  input.type = 'file'
  input.accept = 'image/png,image/webp,image/jpeg,image/gif'
  input.hidden = true
  input.setAttribute('aria-label', drawing ? 'Выбрать рисунок' : 'Выбрать картинку')
  input.onchange = () => loadAsset(input.files[0], drawing)
  return [
    button(
      drawing ? 'Свой рисунок' : 'Загрузить картинку',
      () => input.click(),
      '',
      drawing ? 'plus' : 'photo',
    ),
    input,
  ]
}
paths.photo = 'M3 4h18v16H3zM3 16l5-5 5 5 3-3 5 5M17 8a1.4 1.4 0 1 1-2.8 0 1.4 1.4 0 1 1 2.8 0'
paths.copy = 'M8 8h13v13H8zM15 5V3H3v12h2'
paths.edit = 'M3 21l5-1 13-13-4-4L4 16zM14 6l4 4'
function draw() {
  const r = active(),
    isFollow = service === 2,
    box = div('az-box'),
    side = div('ar-sidebar'),
    right = div('ar-holder')
  board.style.setProperty('--tone', r.color)
  const svc = div(
    'ar-service',
    ...services.map((name, i) =>
      pressed(
        button(
          name,
          () => {
            if (service === 2 && i !== service) followTools.stopPreview()
            service = i
            if (i === 2 && tab > 1) tab = 0
            edit = ''
            testing = false
            undo = null
            refresh()
          },
          'az-flat',
        ),
        service === i,
      ),
    ),
  )
  box.append(
    div('az-head', div('az-brand', logo(), txt('Оповещения', 'az-title')), div('az-fill'), svc),
  )
  if (isFollow) {
    right.append(div('az-row ar-bar', icon('follow', 18), txt('Новый фолловер', 'az-title')))
  } else {
    side.append(
      txt('Варианты', 'az-title'),
      button(
        'Добавить вариант',
        () => {
          edit = 'add'
          testing = false
          refresh()
          board.querySelector('.ar-form input')?.focus({ preventScroll: true })
        },
        'az-main',
        'plus',
      ),
    )
    if (edit) side.append(ruleForm())
    const rules = div('ar-rules')
    for (const obj of list()
      .slice()
      .sort((x, y) => !x.type - !y.type || x.amount - y.amount || y.type - x.type)) {
      const b = pressed(
        button(label(obj), () => choose(obj), 'ar-rule'),
        r === obj,
      )
      b.style.setProperty('--tone', obj.color)
      b.replaceChildren(hero(obj), div('ar-label', txt(label(obj)), sub(artName(obj.art))))
      if (obj === r) b.append(icon('check', 14))
      rules.append(b)
    }
    side.append(rules)
    const ctrl = div('az-row ar-bar', txt(label(r), 'az-title'))
    if (r.type)
      ctrl.append(
        button(
          'Изменить сумму',
          () => {
            edit = 'edit'
            refresh()
          },
          'az-icon az-flat',
          'edit',
          true,
        ),
      )
    ctrl.append(
      button(
        'Создать копию',
        () => {
          edit = 'copy'
          refresh()
        },
        'az-icon az-flat',
        'copy',
        true,
      ),
    )
    if (r.type)
      ctrl.append(
        button(
          'Удалить вариант',
          () => {
            edit = 'remove'
            refresh()
          },
          'az-icon az-flat az-delete',
          'trash',
          true,
        ),
      )
    ctrl.append(
      div('az-fill'),
      pressed(
        button(
          'Проверить сумму',
          () => {
            testing = !testing
            edit = ''
            example = r.amount || 5000
            refresh()
          },
          '',
          'play',
        ),
        testing,
      ),
    )
    right.append(ctrl)
  }
  const scene = div('ar-canvas'),
    output = txt('', 'az-ink')
  output.setAttribute('aria-live', 'polite')
  function show() {
    const sum = testing ? example : r.amount || 5000
    const found = testing ? matches(sum) : r
    output.textContent = sum > 0 ? label(found) : 'Проверьте сумму'
    const art = hero(found)
    const heading = div('ar-heading', span((author.trim() || 'Гость') + (isFollow ? '' : ' · ' + fmt(sum))))
    const plate = div('ar-plaque', heading, el('p', '', isFollow ? r.caption : phrase))
    plate.style.fontFamily = families[found.font] + ',sans-serif'
    const rgb = [1, 3, 5].map((k) => parseInt(found.color.slice(k, k + 2), 16))
    if (0.21 * rgb[0] + 0.72 * rgb[1] + 0.07 * rgb[2] < 106) {
      plate.style.background = 'var(--cream)'
      plate.lastElementChild.style.color = 'var(--outline)'
    }
    const view = div('ar-view')
    view.style.setProperty('--tone', found.color)
    view.style.setProperty('--scale', found.scale + 'px')
    if (found.layout === 1) view.append(plate, art)
    else if (found.layout === 2) view.append(plate)
    else view.append(art, plate)
    scene.replaceChildren(sum > 0 ? view : sub('Введите сумму больше нуля'))
  }
  if (testing) {
    const amount = amountInput(example)
    amount.oninput = () => {
      example = money(amount.value)
      show()
    }
    amount.onchange = persist
    right.append(
      div(
        'az-row ar-tester',
        field('Пробный донат, ₽', amount),
        span('→'),
        output,
        div('az-fill'),
        button(
          'К варианту',
          () => {
            if (example > 0) choose(matches(example))
          },
          'az-flat',
        ),
        button(
          'Закрыть проверку',
          () => {
            testing = false
            refresh()
          },
          'az-flat az-icon',
          'cross',
          true,
        ),
      ),
    )
  }
  show()
  right.append(scene)
  if (!testing) {
    const tabs = div(
      'ar-set',
      ...(isFollow ? ['Оформление', 'Текст и вид'] : ['Оформление', 'Текст и вид', 'Порядок показа']).map((name, i) =>
        pressed(
          button(name, () => {
            tab = i
            refresh()
          }),
          i === tab,
        ),
      ),
    )
    const group = div('ar-editarea')
    function slide(name, key, lo, hi, unit) {
      const slider = el('input', 'cursor-interaction'),
        val = el('output', '', r[key] + unit)
      slider.type = 'range'
      slider.min = lo
      slider.max = hi
      slider.value = r[key]
      slider.setAttribute('aria-label', name)
      let start = true
      slider.oninput = () => {
        if (start) {
          remember()
          start = false
        }
        r[key] = +slider.value
        val.textContent = r[key] + unit
        show()
      }
      slider.onchange = () => {
        start = true
        persist()
        enableUndo()
      }
      return tree('label', 'ar-control', div('az-spread', span(name), val), slider)
    }
    if (isFollow) {
      side.classList.add('ar-follow')
      const source = dropdown(['DonationAlerts', 'Сигнал', 'Свой файл', 'Без звука'], audioModes.indexOf(r.audio))
      source.onchange = () => {
        followTools.stopPreview()
        change(() => { r.audio = audioModes[source.selectedIndex] })
      }
      side.append(div('az-row', icon('sound'), txt('Звук', 'az-title')), field('Звук фоллова', source))
      if (r.audio === 'file') {
        const loaded = followTools.hasFile()
        side.append(
          button(loaded ? 'Заменить звук' : 'Загрузить звук', followTools.importFile, '', 'plus'),
          sub(loaded ? 'Файл сохранён в профиле' : 'MP3, WAV или M4A до 8 МБ'),
        )
        if (loaded) side.append(button('Убрать файл', followTools.clearFile, 'az-flat az-delete', 'trash'))
      }
      if (r.audio === 'widget')
        side.append(sub(followTools.widget() ? 'Звук из виджета DonationAlerts для новых фолловеров.' :
          'Для звука из виджета включите «Звук DonationAlerts» или выберите сигнал.'))
      if (r.audio !== 'off') {
        side.append(slide('Громкость фоллова', 'sound', 0, 100, '%'))
        if (r.audio !== 'file' || followTools.hasFile()) side.append(listenButton())
      }
      side.append(
        div('az-row ar-follow-time', icon('clock'), txt('Показ', 'az-title')),
        slide('Время на экране', 'duration', 3, 20, ' с'),
        sub('Общая громкость для вас и OBS регулируется в микшере в строке «Донаты».'),
      )
    }
    if (tab === 0) {
      group.append(
        div(
          'az-row ar-uploads',
          txt('Рисунки'),
          span('· ' + artName(r.art), 'ar-current'),
          div('az-fill'),
          ...fileButton(false),
          ...fileButton(true),
        ),
      )
      function shelf(index, count) {
        const grid = div('ar-shelf')
        for (let j = index; j < index + count; j++) {
          const mode = assets[j - 8]?.mode || 0
          const pick = pressed(
            button(
              artName(j),
              () =>
                change(() => {
                  r.art = j
                  r.mode = mode
                }),
              '',
              '',
              true,
            ),
            r.art === j,
          )
          pick.append(hero({ ...r, art: j, mode: r.art === j ? r.mode : mode }))
          grid.append(pick)
        }
        return grid
      }
      const stock = shelf(0, 8)
      group.append(stock)
      if (assets.length) group.append(sub('Мои рисунки и картинки'), shelf(8, assets.length))
      if (r.art >= 8) {
        const modes = div('az-row ar-asset', txt('Своя картинка'))
        ;['Оригинал', 'Силуэт', 'Основной цвет'].forEach((name, m) => {
          if (m === 1 && !assets[r.art - 8].alpha) return
          modes.append(
            pressed(
              button(
                name,
                () =>
                  change(() => {
                    r.mode = m
                  }),
                'az-flat',
              ),
              m === r.mode,
            ),
          )
        })
        group.append(modes)
      }
      const colors = div('ar-colors')
      palette.forEach((c, j) => {
        const b = pressed(
          button(
            ['Мёд', 'Мята', 'Голубой', 'Сирень', 'Роза', 'Персик'][j],
            () =>
              change(() => {
                r.color = c
              }),
            '',
            '',
            true,
          ),
          r.color === c,
        )
        b.style.setProperty('--tone', c)
        const swatch = span('')
        if (r.color === c) swatch.append(icon('check', 14))
        b.append(swatch)
        colors.append(b)
      })
      const color = el('input', 'cursor-interaction')
      color.type = 'color'
      color.value = r.color
      color.setAttribute('aria-label', 'Свой цвет')
      let start = true
      color.oninput = () => {
        if (start) {
          remember()
          start = false
        }
        r.color = color.value
        board.style.setProperty('--tone', r.color)
        show()
        enableUndo()
      }
      color.onchange = () => refresh()
      colors.append(color)
      group.append(
        div(
          'ar-line',
          div(
            'ar-control',
            span(r.art >= 8 && !r.mode ? 'Цвет заголовка' : 'Цвет рисунка и заголовка'),
            colors,
          ),
          slide('Размер', 'scale', 14, 30, ' px'),
        ),
      )
    } else if (tab === 1) {
      const layout = dropdown(['Рисунок сверху', 'Рисунок снизу', 'Только текст'], r.layout)
      layout.onchange = () =>
        change(() => {
          r.layout = layout.selectedIndex
        })
      const font = dropdown(families, r.font)
      font.onchange = () =>
        change(() => {
          r.font = font.selectedIndex
        })
      const name = el('input'),
        message = el('input')
      name.type = 'text'
      name.maxLength = 35
      name.value = author
      message.type = 'text'
      message.maxLength = isFollow ? 120 : 260
      message.value = isFollow ? r.caption : phrase
      name.oninput = () => {
        author = name.value
        show()
      }
      let editingCaption = false
      message.oninput = () => {
        if (isFollow) {
          if (!editingCaption) remember()
          editingCaption = true
          r.caption = message.value
          persist()
          enableUndo()
        } else phrase = message.value
        show()
      }
      group.append(
        div(
          'ar-advanced',
          field('Расположение', layout),
          field('Шрифт', font),
          field('Пробное имя', name),
          slide('Размер текста и рисунка', 'scale', 14, 30, ' px'),
        ),
        field(isFollow ? 'Подпись фоллова' : 'Пробное сообщение', message),
      )
    } else {
      const order = dropdown(
        ['Вступление → голос', 'Вместе с голосом', 'Только голос', 'Без звука'],
        r.order,
      )
      order.onchange = () =>
        change(() => {
          r.order = order.selectedIndex
        })
      const row = div(
        'ar-advanced ar-hook',
        field('Звук', order),
        slide('Время на экране', 'duration', 3, 20, ' с'),
      )
      if (r.order < 2) row.append(slide('Вступление', 'sound', 0, 100, '%'))
      if (r.order < 3) row.append(slide('Голос', 'voice', 0, 100, '%'))
      if (r.order < 2) row.append(slide('Длина вступления', 'intro', 0, 4, ' с'))
      if (r.order < 3) row.append(slide('После голоса', 'tail', 0, 4, ' с'))
      group.append(row, sub('Пробный показ идёт без звука.'))
    }
    right.append(tabs, group)
  }
  const status = sub(note || 'Предпросмотр без эфира и звука', bad ? 'ar-bad' : '')
  status.setAttribute('role', bad ? 'alert' : 'status')
  const cancel = button(
    'Отменить',
    () => {
      if (!undo) return
      lists[service] = undo.rows
      selected[service] = undo.n
      undo = null
      edit = ''
      testing = false
      refresh('Последнее изменение отменено')
    },
    'az-flat',
    'rewind',
  )
  function enableUndo() {
    cancel.disabled = !undo
  }
  enableUndo()
  const test = button(
    'Показать',
    () => {
      if (!scene.firstElementChild || (testing && example <= 0)) return
      status.textContent = 'Локальный показ · ' + (isFollow ? 'Фолловеры' : label(testing ? matches(example) : active()))
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches)
        scene.firstElementChild.animate(
          [
            { transform: 'scale(.72)', opacity: 0 },
            { transform: 'scale(1.05)', opacity: 1, offset: 0.7 },
            { transform: 'scale(1)' },
          ],
          { duration: 480, easing: 'ease-out' },
        )
    },
    'az-main',
    'play',
  )
  right.append(div('ar-credit', status, cancel, test))
  box.append(div('ar-content', side, right))
  board.replaceChildren(box)
}
function stagedImage(file) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      native.removeEventListener('message', receive)
      reject(Error('legacyAlertImage'))
    }, 6000)
    function receive({ data }) {
      if (data?.op !== 'legacyAlertImage' || data.file !== file) return
      native.removeEventListener('message', receive)
      clearTimeout(timer)
      resolve(data.data)
    }
    native.addEventListener('message', receive)
    send('legacyAlertImage', { file })
  })
}
async function importImage(file) {
  // A previous run may have committed the image before profile.json was saved.
  const saved = assets.findIndex(a => a.legacyFile === file)
  if (saved >= 0) return saved + 8
  const encoded = await stagedImage(file)
  if (!encoded) return
  const ext = file.split('.').pop()
  const url = 'data:image/' + (ext === 'jpg' ? 'jpeg' : ext) + ';base64,' + encoded
  const same = assets.findIndex(a => a.url === url)
  if (same >= 0) return same + 8
  const image = await decodeAsset(url, false).catch(() => null)
  if (!image) return
  await rememberImage({ ...image, legacyFile: file })
  return assets.length + 7
}
export async function importLegacyAlerts(batch) {
  if (!batch || !native) return null
  try {
    await library()
    return await legacyRules(batch, defaults, importImage)
  } catch {
    note = 'Не удалось перенести оформление. Повторим при следующем запуске.'
    return null
  }
}
export function prepare(profile) {
  ready ??= library()
    .catch(() => {
      note = 'Библиотека недоступна'
    })
    .then(() => restore(profile))
  return ready
}
export async function mount(target, profile, update, tools, openFollow = false) {
  await prepare(profile)
  board = target
  save = update
  followTools = tools
  if (openFollow) {
    service = 2
    tab = 0
    edit = note = ''
    testing = bad = false
    undo = null
    persist()
  }
  board.className = 'az-board'
  board.onkeydown = (e) => {
    if (e.key === 'Escape') {
      edit = ''
      testing = false
      refresh()
    }
  }
  draw()
}
export function eventRule(provider, amount, currency = 'RUB') {
  if (provider === 'follow') return structuredClone(lists[2][0])
  const rules = lists[provider === 'dx' ? 1 : 0]
  return structuredClone(pick(rules.filter(r => !r.currency || r.currency === currency), amount) ||
    { ...rules[0], layout: 2 })
}
function listenButton() {
  const listening = followTools.listening()
  return button(listening ? 'Остановить' : 'Прослушать', listening ? followTools.stopPreview :
    () => followTools.listen(active()), 'ar-listen', listening ? 'stop' : 'play')
}
export function updateListening() {
  if (board?.isConnected && service === 2) board.querySelector('.ar-listen')?.replaceWith(listenButton())
}
export function updateFollowFile(m) {
  if (m.imported || m.cleared) {
    lists[2][0].audio = m.imported ? 'file' : 'off'
    if (service === 2) undo = null
    persist()
  }
  if (board?.isConnected && service === 2)
    refresh(m.text || (m.imported ? 'Звук сохранён' : m.cleared ? 'Файл убран' : ''), !!m.text)
}
export function illustration(rule) {
  return hero(rule)
}
// Rasterise only the selected illustration on an explicit OBS test.
export async function previewPNG(rule) {
  if (rule.layout === 2) return ''
  let node = hero(rule)
  if (node instanceof SVGElement) {
    node.setAttribute('width', '340')
    node.setAttribute('height', '256')
    const tokens = {
      tone: rule.color,
      outline: '#302238',
      cream: '#fff1ce',
      rose: '#ff9493',
      fur: '#ffb768',
    }
    let xml = new XMLSerializer().serializeToString(node)
    for (const [key, val] of Object.entries(tokens)) xml = xml.replaceAll('var(--' + key + ')', val)
    node = new Image()
    node.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml)
  }
  if (node instanceof HTMLImageElement) await node.decode()
  const canvas = document.createElement('canvas'),
    w = node.naturalWidth || node.width,
    h = node.naturalHeight || node.height
  const scale = Math.min(340 / w, 256 / h)
  canvas.width = Math.max(1, Math.round(w * scale))
  canvas.height = Math.max(1, Math.round(h * scale))
  canvas.getContext('2d').drawImage(node, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/png')
}
