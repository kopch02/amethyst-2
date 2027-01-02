// Installed before navigation. Never turn on WebView2's native message bridge.
(() => {
  if (top !== self || location.origin !== 'https://pets.kopch02.ru' || location.search ||
      !/^\/c\/[a-z0-9_]{1,25}\/$/.test(location.pathname)) return
  let latest, sample
  window.addEventListener('amethyst-pet-fx', ({ detail }) => {
    const now = detail?.now
    const events = detail?.events
    if (!Array.isArray(events) || !Number.isSafeInteger(now)) return
    const active = events.filter(e => Array.isArray(e?.elements) && Number.isSafeInteger(e.at) &&
      Number.isSafeInteger(e.until) && e.at <= now && now < e.until && e.until - e.at <= 6500)
    const current = active.findLast(e => e.type === 'cast' || e.type === 'combo') ||
      active.findLast(e => e.type === 'skill')
    if (!current) { latest = undefined; sample = null; return }
    if (latest === current.id || typeof current.id !== 'string') return
    latest = current.id
    const flags = (current.elements.includes('fire') ? 1 : 0) | (current.elements.includes('wind') ? 2 : 0)
    // Keep the first clock offset even when a later snapshot arrives with more latency.
    const offset = Date.now() - now
    sample = flags ? [flags, current.at + offset, current.until + offset] : null
  })
  Object.defineProperty(window, '__amethystPetFx', { get: () => sample })
})()
