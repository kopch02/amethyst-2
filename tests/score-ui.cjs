// Real Kestrel sockets, a simulated WebView bridge, no system audio or live profile.
const { chromium } = require('playwright')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const path = require('node:path')
const fs = require('node:fs')
const readline = require('node:readline')
const folder = path.resolve('artifacts/ui')
fs.mkdirSync(folder, { recursive: true })
const proc = spawn(path.resolve('tests/bin', process.env.CONFIGURATION || 'Debug',
  'net10.0-windows/win-x64/Checks.exe'), ['--score-serve'], { windowsHide: true })
proc.stderr.pipe(process.stderr)
const lines = readline.createInterface({ input: proc.stdout })
const errors = []
const field = (page, key) => page.locator('[data-score-field="' + key + '"]')
const line = (page, key) => page.locator('[data-score-id="' + key + '"]')
const stageItem = key => '#score-stage [data-stage-id="' + key + '"]'
const click = (p, label) => p.getByRole('button', { name: label, exact: true }).click()
const capture = (page, name) => page.screenshot({ path: path.join(folder, 'score-' + name + '.png'), omitBackground: true })
async function shown(page, selector, text) {
  await page.waitForFunction(([selector, text]) => {
    const n = document.querySelector(selector)
    return n && (n.value ?? n.textContent) === text
  }, [selector, text], { polling: 40 })
}
async function checkWidth(p) {
  const issues = await p.evaluate(() => Array.from(document.querySelectorAll(
    'body, .navigation, .content, .sc-workspace, .sc-live, .sc-clock, .sc-side, .sc-group, .sc-line, .sc-tabs'))
    .filter(n => n.clientWidth && n.scrollWidth > n.clientWidth + 2).map(n => [n.className, n.scrollWidth, n.clientWidth]))
  assert.deepEqual(issues, [])
}

// This synthetic game frame exists in memory only. Do not read the user's screen or clipboard.
async function makeBackdrop(app) {
  const png = await app.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 1920
    canvas.height = 1080
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#294452'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.fillStyle = '#193341'
    ctx.fillRect(0, 860, canvas.width, 220)
    ctx.fillStyle = '#162634'
    ctx.fillRect(1440, 736, 432, 288)
    ctx.strokeStyle = ctx.fillStyle = '#cfeedf'
    ctx.lineWidth = 4
    ctx.setLineDash([14, 14])
    ctx.strokeRect(1440, 736, 432, 288)
    ctx.font = '32px Segoe UI'
    ctx.textAlign = 'center'
    ctx.fillText('Веб-камера', 1656, 892)
    return canvas.toDataURL('image/png').split(',')[1]
  })
  return { name: 'overlay-test-webcam.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') }
}

async function drag(app, target, x, y) {
  const start = await target.boundingBox()
  await app.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
  await app.mouse.down()
  await app.mouse.move(x, y, { steps: 10 })
  await app.mouse.up()
}

async function checkLayout(app, stage, dock) {
  const dialog = app.locator('dialog#score-layout[open]')
  const screen = dialog.locator('.sl-screen')
  const layer = screen.locator('[data-layer-id="name1"]')
  const input = k => dialog.locator('[data-layout-field="' + k + '"]')
  const number = async k => Number(await input(k).inputValue())
  const source = stage.locator(stageItem('name1'))
  const neighbour = stage.locator(stageItem('name2'))
  const profile = () => app.evaluate(() => JSON.parse(localStorage.settings).score.layout)
  const initial = await profile()
  const original = await source.boundingBox()
  const unaffected = await neighbour.boundingBox()
  const open = async () => {
    await click(app, 'Расположение')
    await layer.waitFor()
  }
  const checkFrame = async () => {
    // Allow the editor's ResizeObserver to fit the preview after a viewport change.
    await app.waitForFunction(() => {
      const box = document.querySelector('#score-layout .sl-screen')?.getBoundingClientRect()
      return box?.width && box.right <= innerWidth + 1 && box.bottom <= innerHeight + 1
    })
    const box = await screen.boundingBox()
    const size = app.viewportSize()
    assert(box.x >= 0 && box.y >= 0 && box.x + box.width <= size.width + 1 && box.y + box.height <= size.height + 1)
    assert(Math.abs(box.width / box.height - 16 / 9) < .02)
    return box
  }
  assert.equal(initial.width, 1920)
  assert.equal(initial.height, 1080)
  await open()
  const box = await checkFrame()
  await input('x').fill('-56')
  await input('x').press('Enter')
  assert.equal(await number('x'), 0)
  await input('scale').fill('')
  await input('scale').blur()
  assert.equal(await input('scale').inputValue(), String(Math.round(initial.positions.name1.scale * 100)))
  const handle = layer.locator('.sl-handle')
  const grip = await handle.boundingBox()
  await drag(app, handle, grip.x + 45, grip.y + 20)
  assert((await number('scale')) > initial.positions.name1.scale * 100)
  await app.keyboard.press('Control+z')
  assert.equal(await number('scale'), Math.round(initial.positions.name1.scale * 100))
  // The pointer reaches the edge before the centre of a layer can reach the same point.
  await drag(app, layer, box.x + box.width - 1, box.y + box.height - 1)
  const bounded = await layer.boundingBox()
  assert(bounded.x > box.x + box.width / 2 && bounded.y > box.y + box.height / 2)
  assert(bounded.x + bounded.width <= box.x + box.width + 1)
  assert(bounded.y + bounded.height <= box.y + box.height + 1)
  const luna = screen.locator('[data-layer-id="name2"]')
  await click(dialog, 'Скрыть · Luna')
  assert.equal(await luna.isVisible(), false)
  await click(dialog, 'Отменить действие')
  assert.equal(await luna.isVisible(), true)
  await click(dialog, 'Вернуть действие')
  assert.equal(await luna.isVisible(), false)
  await dialog.getByLabel('Размер холста').selectOption('1280x720')
  assert.deepEqual(await neighbour.boundingBox(), unaffected)
  assert.deepEqual(await source.boundingBox(), original)
  await click(dialog, 'Отмена')
  await dialog.waitFor({ state: 'detached' })
  assert.deepEqual(await profile(), initial)
  assert.deepEqual(await source.boundingBox(), original)

  await open()
  const backdrop = await makeBackdrop(app)
  const upload = dialog.locator('input[type=file]')
  const image = dialog.locator('img.sl-backdrop')
  const load = async () => {
    await upload.setInputFiles(backdrop)
    await image.waitFor()
    await image.evaluate(img => img.decode())
  }
  await load()
  await click(dialog, 'Убрать скриншот')
  await image.waitFor({ state: 'hidden' })
  // Paste a generated image without reading or changing the system clipboard.
  await dialog.evaluate((node, data) => {
    const clipboardData = new DataTransfer()
    clipboardData.items.add(new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))],
      'overlay-test-webcam.png', { type: 'image/png' }))
    node.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true }))
  }, backdrop.buffer.toString('base64'))
  await image.waitFor()
  await image.evaluate(img => img.decode())
  const frame = await checkFrame()
  await drag(app, layer, frame.x + frame.width * .32, frame.y + frame.height * .45)
  const x = await number('x'), y = await number('y')
  assert(x > 0 && y > 0 && y !== initial.positions.name1.y)
  await layer.press('ArrowLeft')
  assert.equal(await number('x'), x - 1)
  await layer.press('Shift+ArrowRight')
  assert.equal(await number('x'), x + 9)
  const oldWidth = (await layer.boundingBox()).width
  await input('scale').fill('125')
  await input('scale').blur()
  assert.equal(await number('scale'), 125)
  assert((await layer.boundingBox()).width > oldWidth)
  const position = { x: await number('x'), y: await number('y'), scale: 1.25 }
  await capture(app, 'layout')
  await app.setViewportSize({ width: 840, height: 600 })
  await checkFrame()
  await capture(app, 'layout-compact')
  await app.setViewportSize({ width: 1130, height: 760 })
  assert.deepEqual(await source.boundingBox(), original)
  // An unrelated live command publishes the committed layout, never the draft.
  await line(dock, 'hooks').locator('.sc-plus').click()
  await shown(stage, stageItem('hooks') + ' .score-ink', '1')
  await line(dock, 'name5').locator('.sc-show').click()
  await stage.locator(stageItem('name5')).waitFor({ state: 'detached' })
  assert.deepEqual(await profile(), initial)
  assert.deepEqual(await source.boundingBox(), original)
  assert.deepEqual({ x: await number('x'), y: await number('y'), scale: await number('scale') / 100 }, position)
  await click(dialog, 'Сохранить')
  await dialog.waitFor({ state: 'detached' })
  await stage.waitForFunction(([selector, pos]) => {
    const box = document.querySelector(selector)?.getBoundingClientRect()
    return box && Math.abs(box.x - pos.x) < 1 && Math.abs(box.y - pos.y) < 1 &&
      Math.abs(box.width - 300 * pos.scale) < 1 && Math.abs(box.height - 80 * pos.scale) < 1
  }, [stageItem('name1'), position])
  // Hidden and unoccupied slots keep their positions too. Saving must not undo the dock action.
  assert.deepEqual(await profile(), { ...initial, positions: { ...initial.positions, name1: position } })
  assert.equal(await stage.locator(stageItem('name5')).count(), 0)
  await line(dock, 'name5').locator('.sc-show').click()
  await shown(stage, stageItem('name5') + ' .score-ink', 'Vega')
  assert.deepEqual(await neighbour.boundingBox(), unaffected)
  assert.equal(await stage.locator('.sl-backdrop, input, button, dialog').count(), 0)
  await capture(stage, 'stage')
  await open()
  await image.waitFor()
  await click(dialog, 'Отмена')
  return { position, box: await source.boundingBox() }
}
;(async () => {
  let browser
  try {
    const origin = await new Promise((ok, no) => {
      proc.once('error', no)
      proc.once('exit', () => no(new Error('Server unavailable')))
      lines.once('line', ok)
    })
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
    browser = await chromium.launch({
      executablePath: process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
      args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'], headless: true,
    })
    const ctx = await browser.newContext({ viewport: { width: 1130, height: 760 } })
    ctx.setDefaultTimeout(5000)
    await ctx.route('https://**', r => r.abort())
    const soundFrames = []
    const checkPrivacy = (text, destination) => {
      if (/overlay-test-webcam\.png|data:image\/|blob:http|iVBORw0KGgo/.test(text))
        errors.push('Unexpected backdrop in ' + destination)
    }
    ctx.on('page', p => {
      p.on('pageerror', e => errors.push(e.stack))
      p.on('websocket', ws => {
        ws.on('framesent', ({ payload }) => checkPrivacy(payload, 'outgoing WebSocket'))
        ws.on('framereceived', ({ payload }) => {
          checkPrivacy(payload, 'WebSocket')
          if (/"op"\s*:\s*"scoreSound"/.test(payload)) soundFrames.push(p.url())
        })
      })
    })
    // Record playback on detached Audio nodes without routing any sound to the system.
    await ctx.addInitScript(() => {
      window.heard = []
      const Native = window.Audio
      window.Audio = function (...args) {
        const node = new Native(...args)
        node.addEventListener('playing', () => window.heard.push(node.volume))
        return node
      }
    })
    const app = await ctx.newPage()
    const notifications = [], exports = [], video = [], dockPackets = []
    await app.exposeFunction('postDesktop', m => {
      if (m.op === 'scoreSound') notifications.push(m)
      if (m.op === 'scoreLayout') exports.push(m)
      if (m.op === 'score') checkPrivacy(JSON.stringify(m), 'score packet')
      if (m.op === 'save') checkPrivacy(JSON.stringify(m.data), 'profile')
      if (m.op === 'video') video.push(m)
      if (['pair', 'score', 'scoreSound', 'publish'].includes(m.op)) proc.stdin.write(JSON.stringify(m) + '\n')
    })
    await app.addInitScript(() => {
      window.copied = []
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async url => window.copied.push(url) } })
      const receive = data => queueMicrotask(() => window.handler({ data }))
      window.chrome.webview = {
        addEventListener(type, cb) { window.handler = cb },
        postMessage(m) {
          if (m.op === 'ready') receive({ op: 'init', data: JSON.parse(localStorage.settings || 'null')
            || { configured: true, services: { seven: { enabled: false } } }, cat: '', root: '', rules: {} })
          if (m.op === 'save') localStorage.settings = JSON.stringify(m.data)
          if (m.op === 'check') receive({ ...m, op: 'checked', text: 'Тест' })
          if (m.op === 'publish') window.lastMusicOrder = m.view.musicOrder
          window.postDesktop(m)
        },
      }
    })
    lines.on('line', line => {
      const data = JSON.parse(line)
      if (data.op === 'dock') dockPackets.push(data)
      app.evaluate(data => window.handler({ data }), data).catch(e => errors.push(e.message))
    })
    await app.goto(origin)
    await click(app, 'Оверлей')
    await checkWidth(app)
    await capture(app, 'desktop')
    const page = async (path, width, height) => {
      const p = await ctx.newPage()
      await p.setViewportSize({ width, height })
      if (path === 'dock.html?dock=quick') await p.addInitScript(() => {
        window.WebSocket = class extends WebSocket {
          constructor(...args) {
            super(...args)
            window.testDock = this
          }
        }
      })
      await p.goto(origin + '/' + path)
      return p
    }
    const dock = await page('score.html?dock=1', 308, 590)
    const name = await page('score.html?item=name1', 300, 80)
    const timer = await page('score.html?item=timer', 240, 82)
    const audio = await page('player.html', 100, 100)
    const stage = await page('score.html', 1920, 1080)
    const ink = key => stageItem(key) + ' .score-ink'
    await shown(stage, ink('name1'), 'Игрок 1')
    assert.equal(await stage.locator('[data-stage-id]').count(), 3)
    assert.deepEqual(await stage.evaluate(() => [document.documentElement, document.body].map(
      n => getComputedStyle(n).backgroundColor)), ['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)'])
    const standby = await page('score.html', 960, 540)
    await shown(standby, ink('name1'), 'Игрок 1')
    const full = await stage.locator(stageItem('name1')).boundingBox()
    const half = await standby.locator(stageItem('name1')).boundingBox()
    for (const key of ['x', 'y', 'width', 'height']) assert(Math.abs(half[key] * 2 - full[key]) < 1)
    await shown(name, '.score-ink', 'Игрок 1')
    assert.equal(await timer.locator('.score-art').count(), 0)
    await click(dock, 'Запросить управление')
    await click(app, 'Разрешить')
    await dock.locator('.sc-live:not([inert])').waitFor()
    assert.equal(await dock.locator('.sc-look, .sc-side').count(), 0)
    const nick = field(app, 'name1')
    await nick.fill('Мята')
    await line(dock, 'hooks').locator('.sc-plus').click()
    await shown(app, '[data-score-field="hooks"]', '1')
    assert.equal(await nick.inputValue(), 'Мята')
    assert.equal(await field(dock, 'name1').inputValue(), 'Игрок 1')
    assert.equal(await name.locator('.score-ink').textContent(), 'Игрок 1')
    assert.equal(await stage.locator(ink('name1')).textContent(), 'Игрок 1')
    await nick.press('Enter')
    await shown(dock, '[data-score-field="name1"]', 'Мята')
    await shown(name, '.score-ink', 'Мята')
    await shown(stage, ink('name1'), 'Мята')
    await field(app, 'killer').check()
    const long = 'Очень длинный ник <b>Тест</b> 12345'
    await field(dock, 'name1').fill(long)
    await field(dock, 'name1').press('Enter')
    await shown(name, '.score-ink.score-scroll', long)
    assert.equal(await name.locator('.score-ink b').count(), 0)
    const symbol = name.locator('.score-symbol')
    const before = await symbol.boundingBox()
    await name.waitForTimeout(500)
    assert.deepEqual(await symbol.boundingBox(), before)
    await field(dock, 'name1').fill('Raven')
    await field(dock, 'name1').press('Enter')
    await shown(name, '.score-ink:not(.score-scroll)', 'Raven')
    await line(dock, 'name1').locator('.sc-show').click()
    await name.locator('.score-art').waitFor({ state: 'detached' })
    await stage.locator(stageItem('name1')).waitFor({ state: 'detached' })
    await line(app, 'name1').locator('.sc-show').click()
    await shown(name, '.score-ink', 'Raven')
    await capture(name, 'killer')
    for (const [i, text] of ['Luna', 'KiraFox', 'Мята', 'Vega'].entries()) {
      if (i > 1) await click(dock, 'Добавить плашку')
      const input = field(dock, 'name' + (i + 2))
      await input.fill(text)
      await input.press('Enter')
      await shown(app, '[data-score-field="name' + (i + 2) + '"]', text)
    }
    for (const [key, value] of Object.entries({ generators: '3', hooks: '6', escapes: '2' })) {
      await field(dock, key).fill(value)
      await field(dock, key).press('Enter')
      await shown(app, '[data-score-field="' + key + '"]', value)
      await line(app, key).locator('.sc-show').click()
    }
    await line(app, 'timer').locator('.sc-show').click()
    await shown(timer, '.score-ink', '10:00')
    await shown(stage, ink('timer'), '10:00')
    assert.equal(await stage.locator('[data-stage-id]').count(), 9)
    await shown(stage, ink('name1'), 'Raven')
    const scoreProfile = () => app.evaluate(() => JSON.parse(localStorage.settings).score)
    const beforeHide = await scoreProfile()
    await click(app, 'Скрыть всё')
    await stage.locator('[data-stage-id]').first().waitFor({ state: 'detached' })
    await name.locator('.score-art').waitFor({ state: 'detached' })
    await timer.locator('.score-art').waitFor({ state: 'detached' })
    assert(Object.values((await scoreProfile()).items).every(item => !item.visible))
    await click(app, 'Показать всё')
    await shown(stage, ink('timer'), '10:00')
    await shown(name, '.score-ink', 'Raven')
    const afterShow = await scoreProfile()
    assert.deepEqual(afterShow, {
      ...beforeHide,
      items: Object.fromEntries(Object.entries(beforeHide.items).map(([id, item]) =>
        [id, { ...item, visible: item.active }])),
    })
    await capture(stage, 'stage-team')
    await checkWidth(dock)
    await capture(dock, 'dock')
    await capture(app, 'team')
    await click(app, 'Таймер и звук')
    await field(app, 'reset.hooks').check()
    await field(app, 'mode').selectOption('overtime')
    await field(app, 'self').check()
    await field(app, 'obs').check()
    await capture(app, 'settings')
    await click(app, 'Прослушать')
    await field(app, 'seconds').fill('2')
    await field(app, 'seconds').press('Enter')
    await field(app, 'duration').fill('0')
    await field(app, 'duration').press('Enter')
    await shown(timer, '.score-ink', '00:02')
    assert.equal(notifications.length, 1)
    assert(notifications[0].self && !notifications[0].obs)
    await click(dock, 'Старт')
    await shown(timer, '.score-art[data-phase="warning"] .score-ink', '00:01')
    await shown(timer, '.score-ink', '00:00')
    await shown(timer, '.score-art[data-phase="overtime"] .score-ink', '+00:01')
    await click(dock, 'Пауза')
    await dock.locator('[data-action="resume"]').waitFor()
    // On a slow system the pause click can cross a second boundary.
    const frozen = await dock.locator('.sc-time').textContent()
    assert.match(frozen, /^\+00:0[1-9]$/)
    await shown(timer, '.score-ink', frozen)
    await shown(stage, ink('timer'), frozen)
    await timer.reload()
    await shown(timer, '.score-ink', frozen)
    await capture(timer, 'overtime')
    await stage.waitForFunction(() => window.heard.length === 1)
    assert.deepEqual(await stage.evaluate(() => window.heard), [0.6])
    for (const p of [audio, standby, name, timer, dock]) assert.deepEqual(await p.evaluate(() => window.heard), [])
    assert.deepEqual(soundFrames, [stage.url()])
    await standby.close()
    await stage.reload()
    await shown(stage, ink('timer'), frozen)
    assert.equal(notifications.length, 2)
    assert(notifications[1].self && notifications[1].obs)
    await click(app, 'Продолжить')
    await timer.waitForFunction(value => document.querySelector('.score-ink').textContent > value, frozen)
    await click(dock, 'Сброс')
    await shown(app, '[data-score-field="hooks"]', '0')
    await shown(timer, '.score-ink', '00:02')
    await shown(stage, ink('timer'), '00:02')
    assert.deepEqual(await stage.evaluate(() => window.heard), [])
    assert.equal(await field(app, 'generators').inputValue(), '3')
    assert.equal(await field(app, 'escapes').inputValue(), '2')
    assert.equal(notifications.length, 2)
    await click(app, 'Подключить OBS')
    assert.equal(await app.locator('.sc-addresses button').count(), 0)
    await capture(app, 'addresses')
    await click(app, 'Скопировать адрес оверлея')
    await click(app, 'Скопировать адрес дока')
    assert.deepEqual(await app.evaluate(() => window.copied), [origin + '/score.html', origin + '/score.html?dock=1'])
    await click(app, 'Сохранить коллекцию OBS…')
    assert.deepEqual(exports, [{ op: 'scoreLayout' }])
    const saved = await checkLayout(app, stage, dock)
    await stage.close()
    // With no composite source, existing scenes must still get one signal via player.html.
    await click(dock, 'Старт')
    await audio.waitForFunction(() => window.heard.length === 1)
    await click(dock, 'Сброс')
    await shown(timer, '.score-ink', '00:02')
    assert.deepEqual(await audio.evaluate(() => window.heard), [0.6])
    assert.deepEqual(soundFrames, [origin + '/score.html', audio.url()])
    await app.reload()
    await click(app, 'Оверлей')
    assert.equal(await nick.inputValue(), 'Raven')
    assert.equal(await field(app, 'killer').isChecked(), true)
    const restored = await page('score.html', 1920, 1080)
    await shown(restored, ink('name1'), 'Raven')
    assert.deepEqual(await restored.locator(stageItem('name1')).boundingBox(), saved.box)
    await click(app, 'Расположение')
    const editor = app.locator('dialog#score-layout[open]')
    await editor.locator('[data-layer-id="name1"]').click()
    assert.equal(await editor.locator('img.sl-backdrop').isVisible(), false)
    for (const key of ['x', 'y', 'scale']) {
      const actual = Number(await editor.locator('[data-layout-field="' + key + '"]').inputValue())
      assert.equal(actual, saved.position[key] * (key === 'scale' ? 100 : 1))
    }
    await click(editor, 'Отмена')
    await app.setViewportSize({ width: 840, height: 600 })
    await checkWidth(app)
    await capture(app, 'compact')
    await dock.setViewportSize({ width: 232, height: 440 })
    await checkWidth(dock)
    await dock.reload()
    await dock.locator('.sc-live[inert]').waitFor()
    // Compare all themes at their actual CSS sizes, including the two original PNGs.
    const sheet = await page('score.html?sheet=1', 1400, 756)
    await sheet.evaluate(async () => {
      const { renderScore } = await import('./score-art.js')
      const { scoreProfile } = await import('./score.mjs')
      const { items } = scoreProfile()
      document.documentElement.style.background = '#333b46'
      document.body.style.cssText = 'display:grid;gap:14px;padding:24px'
      document.body.replaceChildren()
      for (let theme = 1; theme <= 7; theme++) {
        const row = document.createElement('div')
        row.style.cssText = 'display:flex;align-items:center;justify-content:space-between'
        document.body.append(row)
        const values = { name1: 'Raven', name2: 'Мята', generators: '3', hooks: '6', escapes: '2', timer: '08:42' }
        for (const [id, text] of Object.entries(values)) {
          const element = document.createElement('div')
          row.append(element)
          renderScore(element, { ...items[id], theme, text, killer: id === 'name1', animated: false, progress: .87 })
        }
      }
    })
    await sheet.waitForFunction(() => document.querySelectorAll('.score-art').length === 42)
    await sheet.waitForTimeout(300)
    await capture(sheet, 'themes')
    assert.equal(await sheet.locator('.score-scroll').count(), 0)
    await sheet.setViewportSize({ width: 1572, height: 110 })
    await sheet.evaluate(async () => {
      const { renderScore } = await import('./score-art.js')
      const { scoreProfile } = await import('./score.mjs')
      const { items } = scoreProfile()
      document.body.replaceChildren()
      document.body.style.cssText = 'display:flex;justify-content:space-evenly;align-items:center;height:100vh'
      for (const [i, text] of ['Luna', 'KiraFox', 'Мята', 'Vega', 'Nika', 'Milo', 'Eva'].entries()) {
        const root = document.createElement('div')
        document.body.append(root)
        renderScore(root, { ...items['name' + (i + 1)], text, theme: 7, width: 212, height: 72, size: 29 })
      }
    })
    assert.equal(await sheet.locator('.score-cat').count(), 7)
    await capture(sheet, 'cats')
    const quick = await page('dock.html?dock=quick', 280, 400)
    await quick.getByText('Сейчас нет активного заказа').waitFor()
    await click(app, 'Музыка')
    await app.getByLabel('Сразу на странице YouTube').check()
    for (const [id, title] of [['TEST-id_000', 'Первый тестовый заказ'], ['TEST-id_001', 'Второй тестовый заказ']]) {
      await app.getByRole('textbox', { name: 'Ссылка на YouTube', exact: true }).fill('https://youtu.be/' + id)
      await click(app, 'Добавить в очередь')
      await app.evaluate(data => window.handler({ data }), { op: 'videoInfo', video: id, title })
    }
    await quick.getByText('Первый тестовый заказ').waitFor()
    const first = video.findLast(m => m.action === 'watch')
    assert.equal(first.video, 'TEST-id_000')
    assert.equal(await quick.getByRole('button', { name: 'Пауза', exact: true }).count(), 0)
    await click(quick, 'Запросить управление')
    await click(app, 'Разрешить')
    await click(quick, 'Пауза')
    await quick.getByRole('button', { name: 'Продолжить', exact: true }).waitFor()
    assert.equal(video.at(-1).action, 'pause')
    await click(quick, 'Продолжить')
    await quick.getByRole('button', { name: 'Пауза', exact: true }).waitFor()
    assert.equal(video.at(-1).action, 'resume')
    await click(quick, 'Повторить')
    const replayId = await app.waitForFunction(id => {
      const item = window.lastMusicOrder
      return item && item.id !== id && item.id
    }, first.id).then(result => result.jsonValue())
    const replay = video.findLast(m => m.action === 'watch')
    assert.equal(replay.id, replayId)
    assert.equal(replay.video, first.video)
    assert.equal(replay.offset, 0)
    await quick.evaluate(id => {
      const socket = window.testDock
      socket.send('music:skip:' + id)
    }, first.id)
    await click(quick, 'Пропустить заказ')
    await quick.getByText('Второй тестовый заказ').waitFor()
    assert.equal(video.findLast(m => m.action === 'watch').video, 'TEST-id_001')
    assert(dockPackets.some(m => m.msg === 'music:skip:' + first.id))
    await click(quick, 'Пропустить заказ')
    await quick.getByText('Сейчас нет активного заказа').waitFor()
    assert.deepEqual(errors, [])
    console.log('OK score panel, bulk visibility, paired docks, ordered music controls, combined stage, layout, legacy sources, timer, single audio')
  } finally {
    await browser?.close()
    proc.stdin.end()
  }
})().catch(err => { console.error(err, errors); process.exitCode = 1 })
