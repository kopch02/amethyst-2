// Real page + router prefixes, two independent Chromium profiles, fake owner OAuth only.
const assert = require('node:assert/strict')
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { chromium } = require('playwright')
async function run() {
  const root = path.resolve('../channel-pet')
  const { createApplication } = await import(pathToFileURL(path.join(root, 'app/http.mjs')))
  const base = path.resolve('artifacts/pets-fixture')
  fs.mkdirSync(base, { recursive: true })
  const folder = fs.mkdtempSync(path.join(base, 'owner-'))
  const prefix = '/c/sample'
  let app
  const router = http.createServer((req, res) => {
    if (req.url.startsWith(prefix + '/')) req.url = req.url.slice(prefix.length)
    const head = res.writeHead.bind(res)
    res.writeHead = (status, headers = {}) => {
      if (headers.Location?.startsWith('/')) headers.Location = prefix + headers.Location
      if (headers.Location?.startsWith('https://id.twitch.tv/'))
        headers.Location =
          '/login/callback?code=sample&state=' + new URL(headers.Location).searchParams.get('state')
      if (headers['Set-Cookie'])
        headers['Set-Cookie'] = [headers['Set-Cookie']]
          .flat()
          .map((x) => x.replace('Path=/;', 'Path=' + prefix + '/;'))
      return head(status, headers)
    }
    app.server.emit('request', req, res)
  })
  await new Promise((ok) => router.listen(0, '127.0.0.1', ok))
  const origin = 'http://127.0.0.1:' + router.address().port
  const fetcher = async (url) => {
    if (url.endsWith('/token')) return Response.json({ access_token: 'test' })
    if (url.endsWith('/validate'))
      return Response.json({ client_id: 'clientid123', login: 'sample', user_id: '5' })
    throw Error('unplanned request')
  }
  app = createApplication({
    root,
    dataDir: path.join(folder, 'data'),
    privateDir: path.join(folder, 'private'),
    startTwitch: false,
    fetcher,
    hosted: {
      internalToken: 'fixture',
      publicUrl: origin + prefix,
      callbackBase: origin,
      ownerLogin: 'sample',
      clientId: 'clientid123',
      clientSecret: 'secret123',
    },
  })
  app.twitch.config.token = { access_token: 'test' }
  const browser = await chromium.launch({
    executablePath: process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true,
  })
  const errors = []
  try {
    const window = await browser.newPage({ viewport: { width: 876, height: 614 } })
    const owner = await browser.newPage()
    for (const p of [owner, window]) {
      p.setDefaultTimeout(7500)
      p.on('pageerror', (e) => errors.push(e.message))
      p.on('response', (r) => {
        if (r.status() >= 400) console.log(r.status(), new URL(r.url()).pathname)
      })
      await p.route('**/*', (r) => {
        const u = new URL(r.request().url())
        if (u.origin === origin) return r.continue()
        return r.abort()
      })
    }
    await window.goto(origin + prefix + '/desktop')
    const verify = await window.locator('a').evaluate((e) => e.href)
    const pairingCode = await window.locator('b').textContent()
    await owner.goto(verify)
    assert((await owner.locator('b').textContent()) === pairingCode)
    await owner.getByRole('button', { name: 'Разрешить доступ' }).click()
    await owner.getByText('Доступ подтверждён').waitFor()
    await window.locator('#settings-preview[src*="overlay"]').waitFor({ state: 'attached' })
    const nav = window.locator('nav [data-tab]')
    const buttons = await nav.count()
    assert(buttons >= 5)
    for (let i = 0; i < buttons; i++) {
      if (!(await nav.nth(i).isVisible())) continue
      const name = await nav.nth(i).getAttribute('data-tab')
      await nav.nth(i).click()
      assert(await window.locator('[data-page="' + name + '"]').isVisible(), name)
    }
    await window.goto(origin + prefix + '/desktop', { waitUntil: 'domcontentloaded' })
    await window.locator('#panel-title').waitFor()
    assert.equal(window.url(), origin + prefix + '/')
    assert.deepEqual(errors, [])
    console.log(
      'OK first approval in browser, independent WebView, ' + buttons + ' panel tabs, automatic reopen',
    )
  } finally {
    await browser.close()
    app.server.emit('close')
    router.closeAllConnections()
    router.close()
  }
}
run().catch((e) => {
  console.error(e.message.split('Call log')[0])
  process.exitCode = 1
})
