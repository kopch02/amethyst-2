const { chromium } = require('playwright')
const { spawn } = require('node:child_process')
const path = require('node:path')
const fs = require('node:fs')
const assert = require('node:assert/strict')
const build = process.env.CONFIGURATION || 'Debug'
const proc = spawn(path.resolve('tests/bin', build, 'net10.0-windows/win-x64/Checks.exe'), ['--serve'], {
  windowsHide: true,
})
const folder = path.resolve('artifacts/ui')
fs.mkdirSync(folder, { recursive: true })
proc.stderr.on('data', (v) => process.stderr.write(v))
;(async () => {
  const base = await new Promise((ok, no) => {
    proc.once('error', no)
    proc.stdout.once('data', (v) => ok(v.toString().trim()))
  })
  const browser = await chromium.launch({
    executablePath: process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true,
  })
  const problems = []
  try {
    const p = await browser.newPage({ viewport: { width: 1130, height: 760 }, colorScheme: 'dark' })
    p.setDefaultTimeout(3000)
    p.on('pageerror', (err) => problems.push(err.message))
    p.on('console', (m) => {
      if (m.type() === 'error') problems.push(m.text())
    })
    await p.route('https://**', (r) => r.abort())
    const coverUrl = 'https://i.scdn.co/image/sampleAlbum'
    for (const url of [coverUrl, 'https://i.ytimg.com/**'])
      await p.route(url, (r) => r.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><rect fill="#7753ae" width="120" height="120"/><circle fill="#ffcb9f" cx="70" cy="50" r="32"/><path fill="#291747" d="M0 50L120 105V120H0Z"/><path fill="#453174" d="M0 115L120 48V120H0Z"/></svg>',
      }))
    await p.route('https://www.youtube.com/embed/**', (r) =>
      r.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><meta charset="utf-8"><style>
          body{margin:0;display:grid;place-items:center;height:100vh;background:#101316;color:#96a3b0;font:13px system-ui}
        </style>Тестовый плеер YouTube<script>
       window.playerCommands=[]
       let volume=100
       onmessage=e=>{
        const m=JSON.parse(e.data)
        if(m.event==='listening')parent.postMessage(JSON.stringify({event:'initialDelivery',info:{volume}}),e.origin)
        if(m.func==='setVolume')volume=m.args[0]
        if(m.func==='pauseVideo'||m.func==='playVideo')playerCommands.push(m.func)
        if(m.func==='pauseVideo')parent.postMessage(JSON.stringify({event:'onStateChange',info:2}),e.origin)
        if(m.func==='playVideo'){
          if(/TEST-id_(150|005|100|101)$/.test(location.pathname)){
            parent.postMessage(JSON.stringify({event:'onError',info:Number(location.pathname.slice(-3))}),e.origin)
            return
          }
          parent.postMessage(JSON.stringify({event:'infoDelivery',info:{duration:128,currentTime:8,videoData:{title:'Sample video',author:'Demo channel'}}}),e.origin)
          parent.postMessage(JSON.stringify({event:'onStateChange',info:1}),e.origin)
          if(!location.pathname.endsWith('TEST-id_002'))
            setTimeout(()=>parent.postMessage(JSON.stringify({event:'onStateChange',info:0}),e.origin),50)
        }
       }
    </script>`,
      }),
    )
    await p.addInitScript(() => {
      const listeners = new Set()
      window.calls = []
      const reply = (data) => queueMicrotask(() => {
        for (const fn of [...listeners]) fn({ data })
      })
      window.receive = reply
      window.chrome.webview = {
        addEventListener: (type, fn) => listeners.add(fn),
        removeEventListener: (type, fn) => listeners.delete(fn),
        postMessage: (m) => {
          calls.push(m)
          if (m.op === 'warmVoice') reply({ op: 'voiceReady', request: m.request, text: 'Голос готов' })
          if (m.op === 'video' && m.action === 'watch' && m.video === 'TEST-id_005')
            reply({ op: 'watchState', id: m.id, state: 'error' })
          if (m.op === 'legacyAlertImage')
            reply({ ...m, data: 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==' })
          if (m.op === 'ready')
            reply({
              op: 'init',
              data: JSON.parse(localStorage.settings || '{}'),
              legacyAlerts: JSON.parse(sessionStorage.legacyAlerts || 'null'),
              cat: sessionStorage.catName || '',
              root: 'C:/sample',
              rules: { tts: 'озвучка', audio: 'запись', music: 'музыка' },
            })
          if (m.op === 'save') localStorage.settings = JSON.stringify(m.data)
          if (m.op === 'check') reply({ ...m, op: 'checked', text: 'Тестовая проверка',
            ...(m.key === 'cat' ? { name: sessionStorage.catName || '' } : {}) })
        },
      }
    })
    const press = (name) => p.getByRole('button', { name, exact: true }).first().click()
    const capture = async (name) => {
      await p.waitForTimeout(100)
      await p.screenshot({ path: path.join(folder, name + '.png') })
      const issues = await p.evaluate(() =>
        Array.from(
          document.querySelectorAll(
            '#shell,.workspace,.content,.setup,.left,.live,.sidebox,.service-list,.service,.chatbox,.chat-title,.twitch-chat-hint[open],' +
            '.ar-content,.ar-holder,.mix-grid,.voice-controls,.music-page.open,.music-now,.music-queue,.music-recent',
          ),
        )
          .filter((x) => x.offsetWidth && x.scrollWidth > x.clientWidth + 1)
          .map((x) => [x.className, x.scrollWidth, x.clientWidth]),
      )
      assert.deepEqual(issues, [], name)
    }
    await p.goto(base + '/index.html')
    await capture('welcome')
    await p.getByLabel('Логин Twitch').fill('sample')
    await press('Далее')
    await capture('services')
    for (const name of ['7TV', 'YouTube', 'Spotify'])
      assert(await p.getByLabel(name, { exact: true }).isChecked())
    assert.equal(await p.locator('.setup select').count(), 0)
    await p.getByLabel('DonationAlerts', { exact: true }).check()
    await p.setViewportSize({ width: 840, height: 600 })
    const scroller = p.locator('.service-list')
    await scroller.evaluate((n) => (n.scrollTop = n.scrollHeight))
    const scroll = await scroller.evaluate((n) => n.scrollTop)
    assert(scroll > 0)
    await p.getByLabel('Питомцы', { exact: true }).check()
    assert.equal(await scroller.evaluate((n) => n.scrollTop), scroll)
    await press('Далее')
    await p.setViewportSize({ width: 1130, height: 760 })
    await capture('sound')
    await press('Открыть Аметист')
    await press('Пока без входа')
    await capture('feed')
    const warmups = () => p.evaluate(() => calls.filter(c => c.op === 'warmVoice').map(c => c.voice))
    assert.deepEqual(await warmups(), [''])
    await press('Звук')
    await p.locator('.voice-info').getByText(/Голос готов/).waitFor()
    assert(await p.evaluate(() => calls.some(c => c.op === 'voices')))
    await p.evaluate(() => receive({ op: 'voices', voices: ['Выбранный голос'] }))
    const voice = p.getByLabel('Голос озвучки', { exact: true })
    await voice.selectOption({ label: 'Выбранный голос' })
    assert.deepEqual(await warmups(), ['', 'Выбранный голос'])
    await capture('sound-warm')
    await voice.selectOption({ index: 0 })
    await press('Сервисы')
    const tts = p.getByRole('checkbox', { name: 'Озвучка', exact: true })
    await tts.uncheck()
    assert(await p.evaluate(() => calls.some(c => c.op === 'stopVoice')))
    await tts.check()
    assert.deepEqual(await warmups(), ['', 'Выбранный голос', '', ''])
    assert(!(await p.evaluate(() => calls.some(c => c.op === 'voice' || c.op === 'local'))))
    await press('Звук')
    const optionalVoices = [
      ['Ведьма (локально)', 'voice-witch'],
      ['Ли (локально)', 'voice-li'],
      ['Дядя Валера (локально)', 'voice-valera'],
      ['Баба Зина (локально)', 'voice-zina'],
      ['Задрот (локально)', 'voice-gamer'],
      ['Суккуб (локально)', 'voice-succubus'],
      ['Демон (локально)', 'voice-demon'],
      ['Футбольный комментатор (локально)', 'voice-football'],
      ['Оператор техподдержки (локально)', 'voice-support'],
    ]
    const library = ['Выбранный голос', 'Осёл (локально)', 'Геральт (локально)', ...optionalVoices.map(([v]) => v)]
    await p.evaluate(voices => receive({ op: 'voices', voices }), library)
    assert.deepEqual((await voice.locator('option').allTextContents()).slice(1), library)
    const device = p.getByLabel('Устройство синтеза речи', { exact: true })
    assert(!await device.isVisible())
    await voice.selectOption({ label: 'Осёл (локально)' })
    assert(await device.isVisible())
    assert.equal(await device.inputValue(), '0')
    assert.deepEqual(await device.locator('option').allTextContents(), [
      'Процессор (CPU)', 'Процессор (быстрый)', 'Видеокарта (NVIDIA GPU)',
    ])
    await device.selectOption({ index: 1 })
    assert.equal(await p.evaluate(() => JSON.parse(localStorage.settings).voiceDevice), 'cpu_fast')
    assert(await p.getByText(/Два логических ядра/).isVisible())
    await capture('voice-fast')
    await press('У меня')
    assert.equal(await p.evaluate(() => calls.filter(c => c.op === 'voice').at(-1).device), 'cpu_fast')
    const speechStops = () => p.evaluate(() => calls.filter(c => c.op === 'stop' || c.op === 'stopVoice').length)
    const beforeCpuSwitch = await speechStops()
    await device.selectOption({ index: 0 })
    await device.selectOption({ index: 1 })
    assert.equal(await speechStops(), beforeCpuSwitch)
    await device.selectOption({ index: 2 })
    assert.equal(await speechStops(), beforeCpuSwitch + 1)
    await voice.selectOption({ label: 'Геральт (локально)' })
    await capture('voice-local')
    await device.selectOption({ index: 0 })
    assert.deepEqual(await p.evaluate(() => calls.filter(c => c.op === 'warmVoice').slice(-7)
      .map(c => [c.voice, c.device])), [
      ['Осёл (локально)', 'cpu'], ['Осёл (локально)', 'cpu_fast'],
      ['Осёл (локально)', 'cpu'], ['Осёл (локально)', 'cpu_fast'], ['Осёл (локально)', 'cuda'],
      ['Геральт (локально)', 'cuda'], ['Геральт (локально)', 'cpu'],
    ])
    for (const [label, shot] of optionalVoices) {
      await device.selectOption({ index: 1 })
      await voice.selectOption({ label })
      assert(await device.isVisible())
      assert.equal(await device.inputValue(), '1')
      assert.deepEqual(await p.evaluate(() => {
        const { voice, voiceDevice } = JSON.parse(localStorage.settings)
        return [voice, voiceDevice]
      }), [label, 'cpu_fast'])
      await device.selectOption({ index: 2 })
      await device.selectOption({ index: 0 })
      assert.deepEqual(await p.evaluate(() => calls.filter(c => c.op === 'warmVoice').slice(-3)
        .map(c => [c.voice, c.device])), [
        [label, 'cpu_fast'], [label, 'cuda'], [label, 'cpu'],
      ])
      await capture(shot)
    }
    await p.setViewportSize({ width: 840, height: 600 })
    await capture('small-voice-support')
    await voice.selectOption({ label: 'Футбольный комментатор (локально)' })
    await capture('small-voice-football')
    await p.setViewportSize({ width: 1130, height: 760 })
    await voice.selectOption({ index: 0 })
    assert(!await device.isVisible())
    const fullLibrary = [...library, ...Array.from({ length: 46 }, (_, i) => 'Голос ' + (i + 2))]
    await p.evaluate(voices => receive({ op: 'voices', voices }), fullLibrary)
    const pool = name => p.getByRole('radio', { name, exact: true })
    const voiceRequest = (op) => p.evaluate(op => {
      const { voice, pool, device } = calls.findLast(c => c.op === op)
      return [voice, pool, device]
    }, op)
    assert(await pool('Только старые').isChecked())
    assert.deepEqual(await p.locator('.voice-pools small').allTextContents(), ['47', '11', '58'])
    assert.deepEqual(await voiceRequest('warmVoice'), ['', 'old', 'cpu'])
    await pool('Только новые').check()
    assert(await device.isVisible())
    assert.deepEqual(await voiceRequest('warmVoice'), ['', 'new', 'cpu'])
    await device.selectOption({ index: 1 })
    await press('У меня')
    assert.deepEqual(await voiceRequest('voice'), ['', 'new', 'cpu_fast'])
    await p.locator('.voice-controls').scrollIntoViewIfNeeded()
    await capture('voice-pool-new')
    await pool('Только новые').press('ArrowRight')
    assert(await pool('Все').isChecked())
    assert(await p.getByText('Синтез новых голосов', { exact: true }).isVisible())
    assert.deepEqual(await voiceRequest('warmVoice'), ['', 'all', 'cpu_fast'])
    await press('У меня')
    assert.deepEqual(await voiceRequest('voice'), ['', 'all', 'cpu_fast'])
    assert.equal(await p.evaluate(() => JSON.parse(localStorage.settings).voicePool), 'all')
    await p.setViewportSize({ width: 840, height: 600 })
    await p.locator('.voice-controls').scrollIntoViewIfNeeded()
    await capture('small-voice-pool-all')
    await p.setViewportSize({ width: 1130, height: 760 })
    await voice.selectOption({ label: 'Выбранный голос' })
    assert(!await p.locator('.voice-pools').isVisible())
    assert(!await device.isVisible())
    assert.deepEqual(await voiceRequest('warmVoice'), ['Выбранный голос', 'old', 'cpu'])
    await voice.selectOption({ index: 0 })
    assert(await pool('Все').isChecked())
    await device.selectOption({ index: 0 })
    await pool('Только старые').check()
    assert(!await device.isVisible())
    await press('У меня')
    assert.deepEqual(await voiceRequest('voice'), ['', 'old', 'cpu'])
    await press('Остановить')
    await pool('Только новые').check()
    await p.evaluate(() => receive({ op: 'voices', voices: ['Выбранный голос'] }))
    assert(await pool('Только новые').isDisabled())
    assert(await p.getByText('В этом наборе нет голосов. Выберите другой набор.').isVisible())
    await pool('Только старые').check()
    assert(!await p.getByText('В этом наборе нет голосов. Выберите другой набор.').isVisible())
    await p.evaluate(voices => receive({ op: 'voices', voices }), library)
    assert(await pool('Только новые').isEnabled())
    await press('Музыка')
    await capture('music-empty')
    assert.equal(await p.locator('.music-page.open form').count(), 1)
    assert.equal(await p.locator('.video-box iframe').count(), 0)
    await press('Лента')
    assert.equal(await p.locator('.sample,.live').count(), 0)
    const nowPlaying = p.locator('.now-playing')
    const appearance = p.locator('.track-editor')
    assert(await nowPlaying.getByText('Сейчас играет').isVisible())
    assert(await nowPlaying.locator('.track-idle').isVisible())
    await press('Вид')
    await capture('track-editor')
    await press('От обложки')
    await appearance.getByLabel('Кто заказал').uncheck()
    assert.equal(await appearance.locator('.track-source').innerText(), 'YouTube')
    await p.getByLabel('Прогресс', { exact: true }).uncheck()
    assert(await appearance.locator('.track-line').isHidden())
    await p.getByLabel('Размер текста', { exact: true }).fill('120')
    await p.setViewportSize({ width: 840, height: 600 })
    await capture('small-track-editor')
    assert(await appearance.evaluate((n) => n.scrollWidth <= n.clientWidth && n.scrollHeight <= n.clientHeight))
    await press('Отмена')
    assert(!(await p.evaluate(() => JSON.parse(localStorage.settings).looks.track)))
    await press('Доки и OBS')
    await press('Вид')
    await press('От обложки')
    await p.getByLabel('Акцент', { exact: true }).fill('#ffab76')
    await p.getByLabel('Непрозрачность фона').fill('87')
    await press('Применить')
    await appearance.waitFor({ state: 'detached' })
    assert(!(await p.evaluate(() => calls.some(c => c.op === 'track' && c.track))))
    assert.equal(await p.locator('.track-card').count(), 0)
    await p.setViewportSize({ width: 1130, height: 760 })
    await p.reload()
    await press('Вид')
    assert.equal(await p.getByLabel('Акцент', { exact: true }).inputValue(), '#ffab76')
    assert.equal(await p.getByLabel('Непрозрачность фона').inputValue(), '87')
    assert(await p.getByLabel('Фон из обложки').isChecked())
    await p.keyboard.press('Escape')
    await press('Проверить всё')
    assert(
      !(await p.evaluate(() =>
        calls.some(
          (c) => ['voice', 'local', 'startCat'].includes(c.op) || (c.op === 'check' && c.key === 'dx'),
        ),
      )),
    )
    await p.locator('.navigation').getByText('Донаты').click()
    await press('Пробный донат')
    await press('Только у меня')
    await capture('live')
    assert.equal(
      await p.evaluate(() => calls.filter((m) => m.op === 'publish').at(-1).overlay.current),
      null,
    )
    assert.equal(
      await p.evaluate(() => calls.filter((m) => m.op === 'publish').at(-1).view.history.length),
      0,
    )
    await press('Пропустить')
    await p.locator('.navigation').getByText('Донаты').click()
    await press('Пробный донат')
    await press('Показать в OBS')
    await p.waitForFunction(() =>
      window.calls.some(
        (m) => m.op === 'publish' && m.overlay.current?.picture?.startsWith('data:image/png'),
      ),
    )
    await press('Пропустить')
    await p.locator('.navigation').getByText('Донаты').click()
    await capture('editor')
    await press('Добавить вариант')
    await p.getByLabel('Сумма, ₽').fill('750')
    await press('Создать')
    await press('Планета')
    await press('Мята')
    await press('Проверить сумму')
    await p.getByLabel('Пробный донат, ₽').fill('751')
    assert.equal(await p.locator('.ar-tester b').innerText(), 'От 750 ₽')
    await press('К варианту')
    await p.reload()
    await p.locator('.navigation').getByText('Донаты').click()
    await p.getByRole('button', { name: 'От 750 ₽' }).waitFor()
    await press('Чат')
    await press('Добавить примеры')
    assert.equal(
      await p.evaluate(() => calls.filter((m) => m.op === 'publish').at(-1).overlay.overlay.length),
      2,
    )
    assert.equal(await p.evaluate(() => calls.filter((m) => m.op === 'publish').at(-1).view.rows.length), 5)
    await capture('chat')
    const field = p.locator('.compose input')
    const twitchButton = p.locator('.chat-title').getByRole('button', { name: 'Чат Twitch', exact: true })
    const chatHint = p.locator('.twitch-chat-hint[open]')
    const checkChatLink = async ({ missing = false, error = false } = {}) => {
      const draft = await field.inputValue()
      assert.equal(await p.locator('.compose > .row button').count(), 2)
      assert.match(await twitchButton.getAttribute('title'), /браузер/)
      const before = await p.evaluate(() => calls.length)
      await twitchButton.click()
      const requests = await p.evaluate(i => calls.slice(i).filter(c =>
        /twitchChat|reward|auth|login|chatWindow|postChat/i.test(c.op)), before)
      assert.deepEqual(requests, missing ? [] : [{ op: 'twitchChat' }])
      if (missing) {
        await chatHint.getByText(/логин Twitch.*Настройки/).waitFor()
      } else {
        assert.equal(await p.locator('dialog[open]').count(), 0)
        if (error) {
          await p.evaluate(() => receive({ op: 'twitchChatError', text: 'Не удалось открыть браузер' }))
          await chatHint.getByText('Не удалось открыть браузер').waitFor()
        }
      }
      if (missing || error) {
        assert.equal(await chatHint.getByRole('button').count(), 1)
        assert.equal(await chatHint.locator('input, iframe, a').count(), 0)
        await chatHint.getByRole('button', { name: 'Закрыть', exact: true }).click()
        await chatHint.waitFor({ state: 'hidden' })
      }
      assert.equal(await field.inputValue(), draft)
    }
    await field.fill('Мой черновик')
    assert.equal(await twitchButton.innerText(), 'Чат Twitch')
    await checkChatLink()
    await field.fill('ещё строка')
    await field.press('Enter')
    assert(await field.evaluate((e) => document.activeElement === e))
    await field.fill('и ещё')
    await press('Отправить локально')
    assert(await field.evaluate((e) => document.activeElement === e))
    assert(!(await p.evaluate(() => calls.some((c) => c.op === 'postChat'))))
    await p.getByLabel('Скрывать команды питомцев').uncheck()
    assert(
      await p.evaluate(() =>
        calls
          .filter((m) => m.op === 'publish')
          .at(-1)
          .overlay.overlay.some((m) => m.kind === 'commands'),
      ),
    )
    await press('Лиса')
    assert(await p.locator('.viewer').isVisible())
    await p.keyboard.press('Escape')
    await press('Вид')
    await capture('chat-style')
    await press('Журнал')
    assert.equal(await p.locator('.messages').getAttribute('data-layout'), 'journal')
    await p.getByText('Мои пресеты', { exact: true }).click()
    await p.getByLabel('Имя пресета').fill('Вечер')
    await press('Сохранить пресет')
    await press('Применить')
    await press('Вид в OBS')
    assert(await p.locator('.chatbox.configuring .messages').isHidden())
    const previewLines = p.locator('.screen-workspace .screen-chat .msg')
    assert.equal(await previewLines.first().evaluate((el) => getComputedStyle(el).fontSize), '23px')
    assert.deepEqual(await previewLines.evaluateAll((els) => [...new Set(els.map(e => e.offsetWidth))]), [642])
    await capture('chat-obs-original')
    await press('Дымка')
    await p.getByText('Показ в OBS', { exact: true }).click()
    await p.getByLabel('Лимит сообщений').fill('3')
    await p.getByLabel('Исчезают через, с').fill('30')
    await capture('chat-obs')
    await press('Предпросмотр OBS')
    await p.getByLabel('Ширина предпросмотра').fill('480')
    await p.locator('.preview-chat .preview-output .msg').nth(2).waitFor()
    assert.deepEqual(await previewLines.evaluateAll((els) => els.map(e => e.offsetWidth)), [452, 452, 452])
    await capture('chat-obs-preview')
    await p.keyboard.press('Escape')
    assert.equal(await p.evaluate(() => calls.findLast(c => c.op === 'publish').overlay.look.limit), 40)
    await press('Применить в OBS')
    const savedLooks = await p.evaluate(() => JSON.parse(localStorage.settings).looks)
    assert.equal(savedLooks.dock.layout, 'journal')
    assert.equal(savedLooks.presets[0].name, 'Вечер')
    assert.equal(savedLooks.overlay.layout, 'bubbles')
    assert.equal(savedLooks.overlay.lifetime, 30)
    assert.equal(savedLooks.overlay.limit, 3)
    assert.equal(await p.locator('.screen-mini .msg').count(), 3)
    assert.equal(await p.locator('.messages').getAttribute('data-layout'), 'journal')
    await press('Вид')
    await press('Субтитры')
    await press('Отмена')
    assert.equal(await p.locator('.messages').getAttribute('data-layout'), 'journal')
    await press('Вид')
    await press('Сбросить настройки')
    await press('Применить')
    await press('Окно Аметиста')
    assert(await p.evaluate(() => calls.some((c) => c.op === 'chatWindow')))
    await p.setViewportSize({ width: 840, height: 600 })
    for (const name of ['Лента', 'Сервисы', 'Донаты', 'Звук', 'Чат', 'Настройки', 'Доки и OBS']) {
      await p.locator('.navigation').getByText(name, { exact: true }).click()
      await capture('small-' + name)
    }
    await press('Настройки')
    await press('Проверить обновления')
    assert(await p.evaluate(() => calls.some(c => c.op === 'checkUpdates')))
    await p.evaluate(() => receive({ op: 'updateStatus', busy: true, text: 'Проверяем GitHub…' }))
    await p.locator('#app-updates button:disabled').waitFor()
    await p.evaluate(() => receive({ op: 'updateStatus', busy: false, text: 'Версия 0.5.0 готова. Установится при выходе из приложения.' }))
    await p.locator('#app-updates button:enabled').waitFor()
    await p.locator('#app-updates').scrollIntoViewIfNeeded()
    await capture('update-ready')
    const hideOnClose = p.getByLabel('Сворачивать в трей при нажатии на крестик')
    assert(!(await hideOnClose.isChecked()))
    await hideOnClose.check()
    await p.reload()
    await press('Настройки')
    assert(await hideOnClose.isChecked())
    assert(!(await p.getByLabel('Запускать Аметист в трее').isChecked()))
    await hideOnClose.uncheck()
    await press('Питомцы')
    await p.waitForFunction(() =>
      calls.some((c) => c.op === 'pets' && c.channel === 'sample' && c.w > 400 && c.h > 200),
    )
    assert.equal(p.context().pages().length, 1)
    await p.setViewportSize({ width: 1130, height: 760 })
    await p.waitForFunction(() => calls.filter((c) => c.op === 'pets').at(-1)?.w > 830)
    await p.evaluate(() => receive({ op: 'pet-error', text: 'Тест отсутствия сети' }))
    await press('Повторить')
    await press('Сервисы')
    assert(await p.evaluate(() => calls.some((c) => c.op === 'petsHide')))
    await press('Подключить выбранные')
    await press('Подключить')
    assert(await p.evaluate(() => calls.filter((m) => m.op === 'configure').at(-1).live))
    await p.evaluate(() => {
      receive({ op: 'identity', login: 'sample', id: '123' })
      receive({ op: 'connection', key: 'twitch', online: true, text: 'OK' })
      receive({ op: 'message', name: 'User', text: 'Hi', login: 'user', eventId: 'message-1' })
      receive({
        op: 'donation',
        eventId: 'alert-1',
        name: 'test',
        amount: 501,
        currency: 'RUB',
        key: 'da',
        text: 'Ура',
      })
      receive({
        op: 'donation',
        eventId: 'alert-1',
        name: 'test',
        amount: 501,
        currency: 'RUB',
        key: 'da',
        text: 'Ура',
      })
      for (let i = 0; i < 2; i++)
        receive({ op: 'reward', eventId: 'tts-1', title: 'озвучка', text: 'проверка', name: 'User' })
    })
    await p.waitForFunction(() =>
      calls
        .filter((c) => c.op === 'publish')
        .at(-1)
        .overlay.current?.title.includes('501'),
    )
    assert.equal(await p.evaluate(() => calls.filter((m) => m.op === 'voice').length), 1)
    assert.equal(
      await p.evaluate(
        () =>
          calls
            .filter((m) => m.op === 'publish')
            .at(-1)
            .view.history.filter((v) => v.kind === 'alert').length,
      ),
      1,
    )
    await press('Чат')
    await field.fill('Мой черновик')
    await checkChatLink({ error: true })
    await require('./raids-ui.cjs')(p, capture)
    await p.evaluate(() => {
      const event = { name: 'Зритель', login: 'viewer', userId: '4', rewardId: 'p', text: 'Следующая игра' }
      receive({ ...event, op: 'message', eventId: 's1' })
      receive({ ...event, op: 'reward', eventId: 'r1', title: 'Выбрать игру', cost: 5000 })
      receive({ ...event, op: 'reward', eventId: 'r1', title: 'Выбрать игру', cost: 5000 })
    })
    assert.equal(await field.inputValue(), 'Мой черновик')
    assert.equal(await p.locator('.messages .msg').filter({ hasText: 'Следующая игра' }).count(), 1)
    assert.equal(await p.locator('.messages .msg-reward').filter({ hasText: 'Выбрать игру' }).count(), 1)
    assert(await p.evaluate(() => {
      const pub = calls.findLast(m => m.op === 'publish')
      return pub.overlay.overlay.filter(r => r.text === 'Следующая игра').length === 1 &&
        !pub.view.rows.some(r => r.rewardId || r.reward || r.userId)
    }))
    await require('./mentions-ui.cjs')(p, capture)
    await p.evaluate(() => receive({ op: 'moderationLogin' }))
    await p.getByText(/Для модерации в карточке зрителя/).waitFor()
    await p.keyboard.press('Escape')
    await p.evaluate(() => receive({ op: 'connection', key: 'twitch', online: true, text: 'OK', channelId: '123', canModerate: true }))
    const badgeUrl = 'https://static-cdn.jtvnw.net/test-badge.svg'
    await p.route(badgeUrl, (r) => r.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18"><rect fill="#955dec" rx="3" width="18" height="18"/><circle fill="white" cx="9" cy="9" r="4"/></svg>',
    }))
    await p.evaluate((url) => {
      for (let i = 1; i <= 12; i++) receive({
        op: 'message', name: 'Лисёнок', login: 'littlefox', userId: '37', eventId: 'fox' + i,
        text: i === 1 ? 'Всем привет!' : 'За сундуком ещё один проход ' + i,
        badges: [url], badgeInfo: [{ url, set: 'subscriber', months: 4 }], color: '#0000FF',
      })
    }, badgeUrl)
    const fox = p.locator('.messages .nickname').last()
    await p.locator('.messages .twitch-badge').first().waitFor()
    assert.notEqual(await fox.evaluate((n) => n.style.color), 'rgb(0, 0, 255)')
    await fox.click()
    await p.evaluate(() => receive({ op: 'viewer', request: calls.findLast((c) => c.op === 'viewer').request,
      details: { created: '2017-06-27T15:00:00Z', followed: '2021-10-10T00:00:00Z', tier: '3000' } }))
    await p.getByText(/На Twitch с 27 июня 2017/).waitFor()
    await p.getByText(/уровень 3 · 4 мес/).waitFor()
    assert.equal(await p.locator('.viewer-log .msg').count(), 12)
    assert.equal(await p.locator('.viewer-log .twitch-badge').count(), 12)
    await capture('viewer-card')
    await require('./moderation-ui.cjs').panel(p)
    await p.getByLabel('Поиск в сообщениях зрителя').fill('привет')
    assert.equal(await p.locator('.viewer-log .msg').count(), 1)
    await press('Карточка Twitch')
    assert(await p.evaluate(() => calls.some(c => c.op === 'twitchCard' && c.login === 'littlefox')))
    await press('Ответить')
    assert(await p.evaluate(() => !calls.some(c => c.op === 'postChat')))
    assert(!(await p.evaluate(() => calls.findLast(c => c.op === 'publish').view.rows.some(r => r.userId))))
    await field.fill('проверка отправки')
    await field.press('Enter')
    assert(await field.evaluate((e) => document.activeElement === e))
    assert.equal(await p.evaluate(() => calls.filter((c) => c.op === 'postChat').length), 1)
    await press('Сервисы')
    const utterances = () => p.evaluate(() => calls.filter((m) => m.op === 'voice'))
    await p.getByLabel('Ставить Spotify на паузу во время заказов YouTube').check()
    await p.evaluate(() => {
      receive({ op: 'connection', key: 'spotify', online: true, text: 'Играет' })
      receive({ op: 'spotifyTrack', track: { title: 'Background', artist: 'Band', duration: 123000, elapsed: 900 } })
      receive({ op: 'ended', id: calls.find((m) => m.op === 'voice').id })
      receive({
        op: 'reward',
        eventId: 'video1',
        title: 'музыка',
        text: 'https://youtu.be/TEST-id_000',
        name: 'User',
      })
      receive({ op: 'reward', eventId: 'video2', title: 'музыка', text: 'https://youtu.be/TEST-id_001', name: 'Second' })
      receive({ op: 'spotifyTrack', track: null })
    })
    await p.waitForFunction(() => calls.filter((c) => c.op === 'video' && c.action === 'stop').length === 2)
    assert.deepEqual(await p.evaluate(() => calls.filter(c => c.op === 'spotify').map(c => c.action)), ['duck', 'restore'])
    const cards = await p.evaluate(() => calls.filter(c => c.op === 'track').map(c => c.track))
    assert.deepEqual(cards.filter(Boolean).map(c => c.title), ['Background', 'Sample video', 'Sample video'])
    assert.equal(cards.at(-2).by, 'Second')
    assert.equal(cards.at(-2).duration, 128000)
    assert.equal(cards.at(-1), null)
    assert.equal(p.context().pages().length, 1)
    await p.getByLabel('Озвучивать сообщения DonationAlerts').check()
    await capture('live-services')
    await p.evaluate(() =>
      receive({
        op: 'donation',
        eventId: 'alert2',
        name: 'test',
        amount: 501,
        currency: 'RUB',
        key: 'da',
        text: 'привет',
      }),
    )
    await press('Лента')
    if ((await utterances()).length === 1) await press('Пропустить')
    await p.waitForFunction(() => calls.filter((c) => c.op === 'voice').length === 2)
    assert.equal((await utterances())[1].text, 'привет')
    const song = { title: 'Вечерний свет', artist: 'Лунный берег', cover: coverUrl, duration: 123000, elapsed: 47000 }
    const spotify = (track) => p.evaluate(track =>
      receive({ op: 'spotifyTrack', track, playing: !!track, canSkip: !!track }), track)
    await spotify(song)
    await nowPlaying.getByText(song.title).waitFor()
    const lastTrack = () => p.evaluate(() => calls.findLast(c => c.op === 'track').track)
    assert.equal((await lastTrack()).look.accent, '#ffab76')
    await capture('track-feed')
    const cover = await nowPlaying.locator('.track-art img').elementHandle()
    await spotify({ ...song, elapsed: 62000 })
    assert(await cover.evaluate(node => node.isConnected))
    await press('Вид')
    await press('Без фона')
    assert(await appearance.locator('.track-art').isHidden())
    assert.equal((await lastTrack()).look.opacity, 87)
    await spotify({ ...song, title: 'Следующий трек' })
    await appearance.getByText('Следующий трек').waitFor()
    assert.equal((await lastTrack()).look.opacity, 87)
    await press('Применить')
    assert.equal((await lastTrack()).look.opacity, 0)
    assert(await nowPlaying.locator('.track-art').isHidden())
    await press('Доки и OBS')
    await p.locator('.track-preview').getByText('Следующий трек').waitFor()
    await press('Вид')
    await press('Сбросить')
    await press('Применить')
    await appearance.waitFor({ state: 'detached' })
    assert.equal((await lastTrack()).look.cover, true)
    assert.equal((await lastTrack()).look.blur, false)
    assert(await p.locator('.track-art img').isVisible())
    await press('Лента')
    await p.setViewportSize({ width: 840, height: 600 })
    await capture('small-track-feed')
    await p.setViewportSize({ width: 1130, height: 760 })
    await p.evaluate(() => {
      for (const id of ['video3', 'video4'])
        receive({ op: 'reward', eventId: id, title: 'музыка', text: 'https://youtu.be/TEST-id_002', name: 'Лиса' })
    })
    await nowPlaying.getByText('Sample video').waitFor()
    assert.equal(await p.locator('.video-box iframe').count(), 1)
    assert.equal(await nowPlaying.locator('.track-source').innerText(), 'YouTube · Лиса')
    assert(await nowPlaying.getByText('В очереди YouTube').isVisible())
    await spotify({ ...song, title: 'Трек после заказа' })
    assert.equal((await lastTrack()).title, 'Sample video')
    await press('Вид')
    await appearance.getByLabel('Кто заказал').uncheck()
    await press('Светлая')
    assert.equal(await appearance.locator('.track-source').innerText(), 'YouTube')
    assert.equal((await lastTrack()).by, 'Лиса')
    await press('Применить')
    assert.equal((await lastTrack()).by, undefined)
    await press('Пропустить видео')
    await nowPlaying.getByText('Sample video').waitFor()
    assert.equal(await nowPlaying.locator('.track-source').innerText(), 'YouTube')
    assert.equal(await nowPlaying.getByText('В очереди YouTube').count(), 0)
    await press('Пропустить видео')
    await nowPlaying.getByText('Трек после заказа').waitFor()
    assert.equal((await lastTrack()).title, 'Трек после заказа')

    const music = p.locator('.music-page.open')
    const musicNow = music.locator('.music-now')
    const upcoming = music.locator('.music-queue')
    const recent = music.locator('.music-recent')
    const link = music.getByRole('textbox', { name: 'Ссылка на YouTube', exact: true })
    const requester = music.getByRole('textbox', { name: 'Кто заказал', exact: true })
    const addOrder = music.getByRole('button', { name: 'Добавить в очередь', exact: true })
    const control = name => musicNow.getByRole('button', { name, exact: true }).click()
    const lastAction = op => p.evaluate(op => calls.findLast(c => c.op === op)?.action, op)
    const videoURL = 'https://youtu.be/TEST-id_002'
    const iframe = p.locator('.video-box iframe')
    const playingOrder = by => p.waitForFunction(by => {
      const current = calls.findLast(c => c.op === 'track')?.track
      return current?.title === 'Sample video' && current.by === by
    }, by)
    await press('Музыка')
    await musicNow.getByText('Трек после заказа').waitFor()
    assert.match(await recent.innerText(), /Лиса/)
    assert.match(await recent.innerText(), /Пропущен/)
    await capture('music')
    await control('Вид')
    await appearance.getByLabel('Кто заказал').check()
    await press('Применить')
    await appearance.waitFor({ state: 'detached' })
    await control('Пауза')
    assert.equal(await lastAction('spotify'), 'pause')
    await spotify(null)
    await control('Продолжить')
    assert.equal(await lastAction('spotify'), 'play')
    await spotify(song)
    await control('Пропустить')
    assert.equal(await lastAction('spotify'), 'next')

    const beforeOrders = await p.evaluate(() => calls.length)
    await link.fill('https://invalid.example/watch?v=TEST-id_002')
    await addOrder.click()
    await music.getByText('Вставьте ссылку на ролик YouTube.').waitFor()
    assert.equal(await iframe.count(), 0)
    assert(!(await p.evaluate(i => calls.slice(i).some(c => c.op === 'video' && c.action === 'start'), beforeOrders)))
    await link.fill(videoURL)
    await requester.fill('Марина')
    await spotify({ ...song, elapsed: 81000 })
    await p.evaluate(text => {
      for (const [eventId, name] of [['video5', 'Филин'], ['video6', 'Синица']])
        receive({ op: 'reward', eventId, title: 'музыка', text, name })
    }, videoURL)
    await playingOrder('Филин')
    assert.match(await upcoming.innerText(), /Синица/)
    assert.equal(await link.inputValue(), videoURL)
    const frame = await iframe.elementHandle()
    const player = await frame.contentFrame()
    await press('Лента')
    await nowPlaying.getByText('Sample video').waitFor()
    await press('Музыка')
    assert(await frame.evaluate(node => node.isConnected))
    assert.equal(await link.inputValue(), videoURL)
    assert.equal(await requester.inputValue(), 'Марина')
    await addOrder.click()
    assert.equal(await link.inputValue(), '')
    assert.match(await upcoming.innerText(), /Синица.*Марина/s)
    assert.match(await recent.innerText(), /Марина.*Синица.*Филин/s)
    await upcoming.getByRole('button', { name: 'Поставить следующим', exact: true }).last().click()
    assert.match(await upcoming.innerText(), /Марина.*Синица/s)
    await link.fill(videoURL)
    await requester.fill('Белка')
    await addOrder.click()
    assert.match(await upcoming.innerText(), /Белка/)
    await upcoming.getByRole('button', { name: 'Убрать из очереди', exact: true }).last().click()
    assert.doesNotMatch(await upcoming.innerText(), /Белка/)
    await capture('music-active')
    await p.setViewportSize({ width: 840, height: 600 })
    await capture('music-small')
    assert(await musicNow.evaluate(el => el.getBoundingClientRect().top >= el.parentElement.getBoundingClientRect().top))
    await control('Пауза')
    await player.waitForFunction(() => playerCommands.includes('pauseVideo'))
    assert.equal(await lastAction('video'), 'pause')
    assert.equal((await lastTrack()).paused, true)
    await control('Продолжить')
    await p.waitForFunction(() => calls.findLast(c => c.op === 'track')?.track?.paused === false)
    assert.equal(await lastAction('video'), 'resume')
    assert.deepEqual(await player.evaluate(() => playerCommands), ['playVideo', 'pauseVideo', 'playVideo'])
    for (const [info, action] of [[2, 'pause'], [1, 'resume']]) {
      await player.evaluate(info => parent.postMessage(JSON.stringify({ event: 'onStateChange', info }), '*'), info)
      await p.waitForFunction(action => calls.findLast(c => c.op === 'video')?.action === action, action)
    }
    const obsVolume = music.getByRole('slider', { name: 'YouTube · В OBS' })
    await obsVolume.fill('0')
    assert.equal(await p.evaluate(() => calls.findLast(c => c.op === 'video' && c.action === 'level')?.volume), 0)
    assert.equal(await music.locator('.music-request .spread small').innerText(), 'У меня')
    await obsVolume.fill('55')
    assert.equal(await p.evaluate(() => JSON.parse(localStorage.settings).levels.music[1]), 55)
    await p.setViewportSize({ width: 1130, height: 760 })
    await control('Пропустить')
    await playingOrder('Марина')
    assert.doesNotMatch(await upcoming.innerText(), /Марина/)
    assert.match(await upcoming.innerText(), /Синица/)
    await control('Пропустить')
    await playingOrder('Синица')
    await control('Пропустить')
    assert.equal(await iframe.count(), 0)
    assert.equal(await lastAction('video'), 'stop')
    assert.equal(await p.evaluate(i =>
      calls.slice(i).filter(c => c.op === 'video' && c.action === 'start').length, beforeOrders), 3)
    assert.deepEqual(await p.evaluate(i => calls.slice(i).filter(c => c.op === 'spotify').map(c => c.action), beforeOrders),
      ['duck', 'restore'])
    await musicNow.getByText(song.title).waitFor()
    const watchLimit = await p.evaluate(() => calls.length)
    const pageOrder = async () => {
      await musicNow.getByRole('button', { name: 'Показать YouTube' }).waitFor()
      return p.evaluate(() => calls.findLast(c => c.op === 'video' && c.action === 'watch'))
    }
    const watchState = (id, state, audio='ok', clip='off') => p.evaluate(({ id, state, audio, clip }) =>
      receive({op: 'watchState', id, state, audio, clip, elapsed: 8100, duration: 127000 }), { id, state, audio, clip })
    const receiver = video => p.evaluate(video => receive({op:'counts', outputs:1, docks:1, video, videoClips: video === 'ready'}), video)
    const clipMode = music.getByLabel('Клип в OBS', { exact: true })
    assert.equal(await clipMode.inputValue(), 'auto')
    await receiver('legacy')
    await link.fill('https://youtu.be/TEST-id_150?si=discard')
    await requester.fill('Гость')
    await addOrder.click()
    const fallback = await pageOrder()
    assert.equal(fallback.video, 'TEST-id_150')
    assert.equal(fallback.volume, 55)
    assert.equal(fallback.showClip, false)
    assert.equal(await iframe.count(), 0)
    assert.deepEqual(await p.evaluate(i => calls.slice(i).filter(c => c.op==='video').map(c=>c.action), watchLimit),
      ['start','stop','watch'])
    assert(!(await p.evaluate(i => calls.slice(i).some(c => ['spotify', 'openYouTube'].includes(c.op)), watchLimit)))
    await musicNow.getByText(/Обновите страницу источника/).waitFor()
    await clipMode.selectOption('on')
    await music.locator('.clip-hint').getByText(/обновите страницу источника/i).waitFor()
    assert.deepEqual(await p.evaluate(() => calls.findLast(c => c.op === 'video')),
      { op: 'video', action: 'clip', id: fallback.id, showClip: true })
    assert.equal(await p.evaluate(() => JSON.parse(localStorage.settings).obsClip), 'on')
    await receiver('ready')
    await p.evaluate(() => receive({op:'videoInfo',video:'TEST-id_150',title:'Прямой заказ',artist:'Канал'}))
    await watchState(fallback.id, 'playing', 'ok', 'unavailable')
    await music.getByText(/не передаёт изображение/).waitFor()
    await watchState(fallback.id, 'playing', 'ok', 'ok')
    await music.getByText('Клип передаётся в OBS').waitFor()
    await musicNow.getByText('Звук передаётся в OBS').waitFor()
    await musicNow.getByText('Прямой заказ').waitFor()
    assert.equal((await lastTrack()).by, 'Гость')
    await capture('music-watch')
    await p.setViewportSize({ width: 840, height: 600 })
    await capture('music-watch-small')
    await p.setViewportSize({ width: 1130, height: 760 })
    await control('Показать YouTube')
    assert.equal(await lastAction('video'), 'show')
    await control('Пауза')
    assert.equal(await lastAction('video'), 'pause')
    await watchState(fallback.id, 'paused')
    assert.equal((await lastTrack()).paused, true)
    await control('Продолжить')
    assert.equal(await lastAction('video'), 'resume')
    await watchState(fallback.id, 'playing', 'unavailable')
    await musicNow.getByText(/Не удалось передать звук/).waitFor()
    await watchState(fallback.id, 'ended')
    await musicNow.getByText(song.title).waitFor()
    assert.equal(await lastAction('video'), 'stop')
    assert.deepEqual(await p.evaluate(i => calls.slice(i).filter(c => c.op === 'spotify').map(c => c.action), watchLimit),
      ['duck','restore'])
    const lateLimit = await p.evaluate(() => calls.length)
    await link.fill(videoURL)
    await requester.fill('Черника')
    await addOrder.click()
    await playingOrder('Черника')
    const lateFrame = await (await iframe.elementHandle()).contentFrame()
    await lateFrame.evaluate(() => parent.postMessage(JSON.stringify({ event: 'onError', info: 101 }), '*'))
    const late = await pageOrder()
    assert.equal(late.showClip, true)
    await watchState(late.id, 'playing')
    await recent.locator('.music-order').first().getByText('Играет').waitFor()
    await watchState(late.id, 'ended')
    await musicNow.getByText(song.title).waitFor()
    assert.deepEqual(await p.evaluate(i => calls.slice(i).filter(c => c.op === 'spotify').map(c => c.action), lateLimit),
      ['duck','restore'])
    const preferPage = music.getByLabel('Сразу на странице YouTube')
    await preferPage.check()
    assert.equal(await p.evaluate(() => JSON.parse(localStorage.settings).watchFirst), true)
    const directStart = await p.evaluate(() => calls.length)
    await p.evaluate(text => receive({ op:'reward', eventId:'pageOrder', title:'музыка', text, name:'Зритель' }),videoURL)
    const direct = await pageOrder()
    assert.equal(direct.showClip, true)
    assert.notEqual(direct.id, fallback.id)
    assert.equal(await iframe.count(), 0)
    await watchState(direct.id, 'playing')
    await watchState(fallback.id, 'error')
    await musicNow.getByText('Зритель', {exact:false}).first().waitFor()
    await obsVolume.fill('0')
    assert.equal(await p.evaluate(() => calls.findLast(c=>c.op==='video').volume), 0)
    await obsVolume.fill('55')
    await clipMode.selectOption('off')
    assert.deepEqual(await p.evaluate(() => calls.findLast(c => c.op === 'video')),
      { op: 'video', action: 'clip', id: direct.id, showClip: false })
    assert.equal(await p.evaluate(() => JSON.parse(localStorage.settings).obsClip), 'off')
    assert.equal(await preferPage.isChecked(), true)
    await preferPage.uncheck()
    await control('Пропустить')
    assert.equal(await lastAction('video'), 'stop')
    assert.deepEqual(await p.evaluate(i => calls.slice(i).filter(c => c.op === 'spotify').map(c => c.action), directStart),
      ['duck', 'restore'])
    // The iframe can report 1x even when its actual time advances four times faster.
    const speedStart = await p.evaluate(() => calls.length)
    await link.fill(videoURL)
    await requester.fill('Гость 1')
    await addOrder.click()
    await playingOrder('Гость 1')
    const fastFrame = await (await iframe.elementHandle()).contentFrame()
    const activeId = await p.evaluate(() => calls.findLast(c => c.op === 'video' && c.action === 'start').id)
    await fastFrame.evaluate(async () => {
      for (const currentTime of [12, 16, 20]) {
        if (currentTime !== 12) await new Promise(resolve => setTimeout(resolve, 900))
        parent.postMessage(JSON.stringify({ event: 'infoDelivery', info: { currentTime, playbackRate: 1 } }), '*')
      }
    })
    const switched = await pageOrder()
    assert.equal(switched.showClip, false)
    assert.equal(switched.id, activeId)
    assert.equal(switched.offset, 12)
    assert.equal(await iframe.count(), 0)
    await p.evaluate(id => receive({ op: 'videoFast', id }), activeId)
    await watchState(activeId, 'playing')
    await watchState(activeId, 'ended')
    assert.deepEqual(await p.evaluate(i => calls.slice(i).filter(c => c.op === 'video').map(c => c.action), speedStart),
      ['start', 'stop', 'watch', 'stop'])
    assert.deepEqual(await p.evaluate(i => calls.slice(i).filter(c => c.op === 'spotify').map(c => c.action), speedStart),
      ['duck', 'restore'])

    await link.fill(videoURL)
    await requester.fill('Гость 2')
    await addOrder.click()
    await playingOrder('Гость 2')
    const obsId = await p.evaluate(() => calls.findLast(c => c.op === 'video' && c.action === 'start').id)
    await p.evaluate(id => receive({ op: 'videoFast', id }), activeId)
    assert.equal(await iframe.count(), 1)
    await p.evaluate(id => receive({ op: 'videoFast', id }), obsId)
    assert.equal((await pageOrder()).id, obsId)
    const recoveries = await p.evaluate(async id => {
      const start = calls.length
      let now = performance.now()
      Object.defineProperty(performance, 'now', { value: () => now, configurable: true })
      try {
        for (const elapsed of [14000, 18000, 22000, 14000, 18000, 22000]) {
          now += 1000
          receive({ op: 'watchState', id, state: 'playing', elapsed, duration: 127000 })
          await Promise.resolve()
        }
      } finally { delete performance.now }
      return calls.slice(start).filter(c => c.op === 'video')
    }, obsId)
    assert.deepEqual(recoveries.map(c => c.action), ['stop', 'watch', 'stop'])
    assert.equal(recoveries[1].offset, 14)
    await recent.locator('.music-order').first().getByText('Ошибка скорости').waitFor()
    const beforeFailure = await p.evaluate(() => calls.length)
    await link.fill('https://youtu.be/TEST-id_100?si=discard')
    await requester.fill('Гость')
    await addOrder.click()
    const failed = recent.locator('.music-order.failed').first()
    await failed.getByText('YouTube · 100').waitFor()
    assert.match(await failed.innerText(), /удалён/)
    assert.equal(await iframe.count(), 0)
    assert.equal(await lastAction('video'), 'stop')
    assert(!(await p.evaluate(i => calls.slice(i).some(c => ['spotify', 'openYouTube'].includes(c.op)), beforeFailure)))
    assert(await p.evaluate(i => calls.slice(i).some(c => c.op === 'videoInfo' && c.video === 'TEST-id_100'), beforeFailure))
    await p.evaluate(() => receive({ op: 'videoInfo', video: 'TEST-id_100', title: 'Недоступный ролик', artist: 'Канал' }))
    await failed.getByText('Недоступный ролик').waitFor()
    await capture('music-blocked')
    await p.setViewportSize({ width: 840, height: 600 })
    await capture('music-blocked-small')
    await p.setViewportSize({ width: 1130, height: 760 })
    await failed.getByRole('button', { name: 'На YouTube' }).click()
    assert.deepEqual(await p.evaluate(i => calls.slice(i).filter(c => c.op === 'openYouTube'), beforeFailure),
      [{ op: 'openYouTube', video: 'TEST-id_100' }])
    await link.fill('Черновик')
    await failed.getByRole('button', { name: 'Заменить ссылку' }).click()
    const replacement = p.getByRole('textbox', { name: 'Новая ссылка на YouTube' })
    await replacement.fill('bad')
    await replacement.press('Enter')
    await p.locator('#modal').getByText('Вставьте ссылку на ролик YouTube.').waitFor()
    await replacement.fill(videoURL)
    await replacement.press('Enter')
    await playingOrder('Гость')
    assert.equal(await link.inputValue(), 'Черновик')
    await p.evaluate(text => {
      receive({ op: 'reward', eventId: 'fail5', title: 'музыка', text: 'https://youtu.be/TEST-id_005', name: 'Заяц' })
      receive({ op: 'reward', eventId: 'after5', title: 'музыка', text, name: 'Лиса' })
    }, videoURL)
    await control('Пропустить')
    await playingOrder('Лиса')
    await failed.getByText('Не удалось запустить').waitFor()
    await control('Пропустить')
    assert.deepEqual(await p.evaluate(i => calls.slice(i).filter(c => c.op === 'spotify').map(c => c.action), beforeFailure),
      ['duck', 'restore'])
    await failed.getByRole('button', { name: 'Повторить' }).click()
    await recent.locator('.music-order').first().getByText('Не удалось запустить').waitFor()
    assert.match(await recent.locator('.music-order').first().innerText(), /Заяц.*Вручную/s)
    assert.equal(await iframe.count(), 0)
    await link.fill('')
    await press('Лента')
    await p.evaluate(() => receive({ op: 'connection', key: 'spotify', online: false, text: 'Отключено' }))
    await nowPlaying.locator('.track-idle').waitFor()
    assert.equal(await lastTrack(), null)
    assert.equal(await p.locator('.track-card').count(), 0)
    await press('Сервисы')
    await press('Отключить все')
    assert(!(await p.evaluate(() => calls.filter((c) => c.op === 'configure').at(-1).live)))
    await press('Музыка')
    await link.fill(videoURL)
    await requester.fill('')
    await addOrder.click()
    await playingOrder('sample')
    await musicNow.getByText('Sample video').waitFor()
    assert.match(await recent.innerText(), /\bsample\b/)
    assert.equal(await iframe.count(), 1)
    assert(!(await p.evaluate(i => calls.slice(i).some(c => c.op === 'postChat' || (c.op === 'configure' && c.live)), beforeOrders)))
    await link.fill('https://youtu.be/TEST-id_003')
    await requester.fill('Гость')
    await link.press('Enter')
    await p.evaluate(() => receive({ op: 'videoInfo', video: 'TEST-id_003', title: 'Следующий ролик', artist: 'Канал' }))
    await upcoming.getByText('Следующий ролик').waitFor()
    await press('Сервисы')
    await p.getByRole('checkbox', { name: 'YouTube', exact: true }).uncheck()
    assert.equal(await iframe.count(), 0)
    assert.equal(await lastAction('video'), 'stop')
    await press('Музыка')
    assert.equal(await upcoming.locator('.music-order').count(), 0)
    assert(await link.isHidden())
    assert.equal(await recent.getByText('Отключено', { exact: true }).count(), 2)
    await press('Сервисы')
    await p.getByRole('checkbox', { name: 'YouTube', exact: true }).check()
    await press('Музыка')
    await link.fill(videoURL)
    await addOrder.click()
    await playingOrder('sample')
    await control('Пропустить')
    assert.equal(await iframe.count(), 0)
    // The SignalR bridge is mocked. Each DonateX rerun has the same payment ID.
    await press('Сервисы')
    await p.getByRole('checkbox', { name: 'DonateX', exact: true }).check()
    const dxService = p.locator('[data-service="dx"]')
    const dxVoiceToggle = { name: 'Озвучка DonateX', exact: true }
    const dxServiceVoice = dxService.getByRole('checkbox', dxVoiceToggle)
    const dxEditorVoice = p.getByRole('checkbox', dxVoiceToggle)
    const dxVoiceSaved = () => p.evaluate(() => JSON.parse(localStorage.settings).readDonation.dx)
    await dxServiceVoice.check()
    assert.equal(await dxVoiceSaved(), true)
    await press('Подключить выбранные')
    await press('Подключить')
    await dxServiceVoice.scrollIntoViewIfNeeded()
    await capture('dx-voice-services')
    await p.locator('.navigation').getByText('Донаты', { exact: true }).click()
    await dxEditorVoice.waitFor()
    assert(await dxEditorVoice.isChecked())
    await p.locator('.ar-service').getByRole('button', { name: 'DonateX', exact: true }).click()
    await capture('dx-voice-editor')
    await press('Лента')
    const dx = { op: 'donation', key: 'dx', eventId: 'dx-77', name: 'Снежинка', amount: 250,
      currency: 'RUB', text: 'Повтор из кабинета', voiceRef: 'ref-77' }
    const dxVoices = () => p.evaluate(() => calls.filter(c => c.op === 'dxVoice'))
    const ttsBeforeDx = (await utterances()).length
    const currentAlert = () => p.evaluate(() => calls.findLast(c => c.op === 'publish').overlay.current)
    const publicHistory = () => p.evaluate(() => calls.findLast(c => c.op === 'publish').view.history)
    const dxRows = p.locator('.eventrow').filter({ hasText: dx.name })
    const skipDx = () => p.locator('.feed').getByRole('button', { name: 'Пропустить', exact: true }).click()
    const replayDx = () => dxRows.last().getByRole('button', { name: 'Повторить донат', exact: true }).click()
    const chooseReplay = name => p.locator('#modal').getByRole('button', { name, exact: true }).click()
    await p.evaluate(m => {
      receive({ op: 'counts', outputs: 1, docks: 0 })
      receive(m)
      receive(m)
      receive({ ...m, rerun: true })
      receive({ ...m, rerun: true })
      receive(m)
    }, dx)
    await dxRows.nth(2).waitFor()
    assert.equal(await dxRows.count(), 3)
    assert.equal((await dxVoices()).length, 1)
    const original = await currentAlert()
    assert.match(original.title, /Снежинка.*250/)
    await skipDx()
    const second = await currentAlert()
    assert.equal(second.title, original.title)
    assert.equal(second.text, dx.text)
    assert.deepEqual(second.rule, original.rule)
    await dxRows.getByText('Повтор · На экране', { exact: true }).waitFor()
    await capture('dx-rerun')
    await skipDx()
    const third = await currentAlert()
    assert.equal(new Set([original.id, second.id, third.id]).size, 3)
    assert.deepEqual((await dxVoices()).map(v => v.id), [original.id, second.id, third.id])
    assert((await dxVoices()).every(v => v.voiceRef === dx.voiceRef && v.local > 0 && v.obs > 0 && v.live))
    await skipDx()
    assert.equal(await currentAlert(), null)
    const historyBeforeLocal = await publicHistory()
    await replayDx()
    await capture('dx-replay')
    assert.equal((await dxVoices()).length, 3)
    await chooseReplay('Только у меня')
    await p.locator('.feed .donation-preview').getByText(dx.text, { exact: true }).waitFor()
    const localDx = (await dxVoices()).at(-1)
    assert.equal((await dxVoices()).length, 4)
    assert(localDx.voiceRef === dx.voiceRef && localDx.local > 0 && localDx.obs === 0)
    assert.equal(await currentAlert(), null)
    assert.deepEqual(await publicHistory(), historyBeforeLocal)
    await skipDx()
    await replayDx()
    await chooseReplay('Повторить в OBS')
    const obsReplay = await currentAlert()
    assert.equal(obsReplay.title, original.title)
    assert.equal(obsReplay.text, original.text)
    assert.equal(obsReplay.picture, original.picture)
    const obsDx = (await dxVoices()).at(-1)
    assert.equal((await dxVoices()).length, 5)
    assert(obsDx.voiceRef === dx.voiceRef && obsDx.local > 0 && obsDx.obs > 0 && obsDx.live)
    assert.equal(obsDx.id, obsReplay.id)
    assert.equal(new Set((await dxVoices()).map(v => v.id)).size, 5)
    await skipDx()

    // Missing audio is explicit. Never synthesize a replacement from the text.
    await p.evaluate(m => receive(m), { ...dx, eventId: 'dx-78', voiceRef: '', name: 'Без файла' })
    await p.locator('.eventrow').filter({ hasText: 'Без файла' }).getByText(/Без аудио DonateX/).waitFor()
    assert.equal((await dxVoices()).length, 5)
    assert.equal((await utterances()).length, ttsBeforeDx)
    await skipDx()
    await p.locator('.navigation').getByText('Донаты', { exact: true }).click()
    await dxEditorVoice.uncheck()
    assert.equal(await dxVoiceSaved(), false)
    await press('Сервисы')
    assert(!(await dxServiceVoice.isChecked()))
    await press('Лента')
    await p.evaluate(m => receive(m), { ...dx, eventId: 'dx-79', name: 'Без голоса' })
    await p.locator('.eventrow').filter({ hasText: 'Без голоса' }).waitFor()
    assert.equal((await dxVoices()).length, 5)
    assert.equal((await utterances()).length, ttsBeforeDx)
    await skipDx()

    // A recorded message has no text and must not depend on the reward TTS module.
    await press('Сервисы')
    await tts.uncheck()
    await dxServiceVoice.check()
    await press('Лента')
    await p.evaluate(m => receive(m), { ...dx, eventId: 'dx-80', name: 'Запись', voiceRef: 'ref-80', text: '' })
    await p.locator('.eventrow').filter({ hasText: 'Запись · 250' }).waitFor()
    assert.equal((await dxVoices()).length, 6)
    assert.equal((await dxVoices()).at(-1).voiceRef, 'ref-80')
    assert.equal((await dxVoices()).at(-1).id, (await currentAlert()).id)
    const failure = 'Не удалось получить запись DonateX (HTTP 404).'
    await p.evaluate(m => receive(m), { op: 'blocked', id: (await currentAlert()).id, text: failure })
    const recording = p.locator('.eventrow').filter({ hasText: 'Запись · 250' })
    await recording.getByText('Ошибка аудио DonateX', { exact: true }).waitFor()
    await skipDx()
    await recording.getByRole('button', { name: 'Повторить донат' }).click()
    await p.locator('#modal').getByText(failure, { exact: true }).waitFor()
    await chooseReplay('Только у меня')
    const retried = (await dxVoices()).at(-1)
    assert.equal((await dxVoices()).length, 7)
    assert(retried.voiceRef === 'ref-80' && retried.obs === 0 && retried.local > 0)
    await p.evaluate(id => receive({ op: 'ended', id }), retried.id)
    assert.equal(await recording.first().locator('.audio-warning').count(), 0)
    await skipDx()
    await press('Сервисы')
    await tts.check()
    await dxService.getByLabel('Оповещения в OBS').uncheck()
    await press('Лента')
    await p.evaluate(m => {
      receive({ ...m, rerun: true })
      receive(m)
    }, { ...dx, eventId: 'older', name: 'Старый донат' })
    await p.locator('.eventrow').filter({ hasText: 'Старый донат' }).getByText('Повтор · Только лента').waitFor()
    assert.equal(await p.locator('.eventrow').filter({ hasText: 'Старый донат' }).count(), 1)
    assert.equal(await currentAlert(), null)
    assert.equal((await dxVoices()).length, 7)
    assert.equal((await utterances()).length, ttsBeforeDx)
    assert(!(await p.evaluate(() => calls.some(c =>
      c.op === 'publish' && /voiceRef|ref-77|ref-80/.test(JSON.stringify(c))))))
    console.log('OK DonateX native voice, reruns, redelivery, OBS and local replay, missing voice, disabled and feed-only modes')
    await require('./follow-ui.cjs')(p, capture)
    await p.setViewportSize({ width: 430, height: 715 })
    await p.goto(base + '/chat.html')
    await p.evaluate((url) => {
      window.shared = { op: 'chatState', live: true, online: true, enabled: true, channel: 'sample',
        presets: JSON.parse(localStorage.settings).looks.presets,
        rows: Array.from({ length: 10 }, (_, i) => ({
          seq: i + 1, login: 'sample', name: 'Sample', time: '19:28', userId: '4', color: '#0000ff',
          badges: [url], badgeInfo: [{ url, set: 'broadcaster' }], text: 'Привет, как настроение? ' + i,
        })),
      }
      receive(shared)
      receive({ op: 'pinned', value: true })
    }, badgeUrl)
    await p.locator('.nickname').first().waitFor()
    assert.equal(await p.getByRole('button', { name: 'Поверх окон' }).getAttribute('aria-pressed'), 'true')
    await require('./mentions-ui.cjs')(p, capture, true)
    await field.fill('Черновик отдельного окна')
    await capture('chat-window-twitch')
    await checkChatLink({ error: true })
    await p.setViewportSize({ width: 279, height: 341 })
    await capture('chat-small-twitch')
    for (const change of [{ online: false }, { enabled: false }, { live: false, online: false }]) {
      await p.evaluate(change => receive({ ...shared, ...change }), change)
      await checkChatLink()
    }
    for (const channel of ['', '../invalid', null]) {
      await p.evaluate(channel => receive({ ...shared, channel }), channel)
      await checkChatLink({ missing: true })
    }
    await p.evaluate(() => receive(shared))
    assert.equal(await field.inputValue(), 'Черновик отдельного окна')
    assert(!(await p.evaluate(() => calls.some(c => c.op === 'postChat' || c.action === 'message'))))
    await field.fill('')
    await p.setViewportSize({ width: 430, height: 715 })
    await press('Вид')
    await p.getByText('Мои пресеты', { exact: false }).click()
    await press('Вечер')
    await capture('chat-window-style')
    await press('Применить')
    assert.equal(await p.evaluate(() => calls.findLast(c => c.op === 'chatAction').value.layout), 'journal')
    await p.locator('.messages .nickname').first().click()
    await p.evaluate((avatar) => receive({ op: 'viewer', request: calls.findLast(c => c.op === 'viewer').request,
      details: { avatar, created: '2017-06-27T15:00:00Z', description: 'Иногда стримлю по вечерам' } }), badgeUrl)
    await p.locator('.viewer-avatar img').waitFor()
    await capture('chat-window-viewer')
    await p.setViewportSize({ width: 279, height: 341 })
    await capture('chat-small-viewer')
    assert(await p.locator('.viewer').evaluate((n) => n.scrollWidth <= n.clientWidth && n.scrollHeight <= n.clientHeight))
    assert.equal(await p.locator('.viewer-mod').count(), 0)
    await p.keyboard.press('Escape')
    await require('./moderation-ui.cjs').popout(p)
    await press('Вид')
    await capture('chat-small-editor')
    assert(await p.locator('.style-fields').evaluate((n) => n.scrollWidth <= n.clientWidth))
    await require('./cat-ui.cjs')(p, base, capture)
    await require('./legacy-ui.cjs')(p, base, capture)
    assert.deepEqual(problems, [])
    console.log('UI workflow passed')
  } finally {
    await browser.close()
    if (problems.length) console.log(problems)
  }
})()
  .catch((err) => {
    console.error(err)
    process.exitCode = 1
  })
  .finally(() => proc.stdin.end('\n'))
