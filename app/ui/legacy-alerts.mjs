// Approximate the original panel's accent and typography on the dark alert.
const themes = {
  glass: ['#ff87b7', 0, 20],
  folio: ['#faf5e9', 2, 22],
  signal: ['#e3eaff', 0, 22],
  ticket: ['#f7bd7a', 4, 20],
  orbit: ['#ffe5a5', 0, 24],
  arcade: ['#e6ede5', 2, 19],
}

export async function legacyRules({ style, rules }, defaults, image) {
  const [color, font, scale] = themes[style] || themes.glass
  const fallback = { ...defaults(0, 0, 2, color), font, scale, duration: 5, layout: 2 }
  const list = [fallback], images = new Map()
  for (const { type, amount, file, duration } of rules) {
    if (!images.has(file)) images.set(file, await image(file))
    const art = images.get(file)
    if (!Number.isInteger(art)) continue
    const rule = { ...fallback, type, amount, art, duration, layout: 0, currency: 'RUB' }
    if (!type) list[0] = rule
    else list.push(rule)
  }
  if (!style && list.length === 1 && list[0] === fallback) return null
  return { version: 2, lists: [list, structuredClone(list)] }
}
