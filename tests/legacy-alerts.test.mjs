import test from 'node:test'
import assert from 'node:assert/strict'
import { legacyRules } from '../app/ui/legacy-alerts.mjs'
import { pick } from '../app/ui/core.mjs'

const defaults = (type, amount, art, color) => ({ type, amount, art, color, voice: 75 })
test('one image per file, independent service rules, exact before threshold', async () => {
  const reads = []
  const profile = await legacyRules({ style: 'folio', rules: [
    { type: 1, amount: 125, duration: 7, file: 'a' },
    { type: 2, amount: 125, duration: 6, file: 'a' },
    { type: 1, amount: 300, duration: 5, file: 'unreadable' },
  ] }, defaults, async file => {
    reads.push(file)
    return file === 'a' ? 8 : null
  })
  assert.deepEqual(reads, ['a', 'unreadable'])
  assert.equal(profile.version, 2)
  const [da, dx] = profile.lists
  assert.deepEqual(da, dx)
  assert.equal(da.length, 3)
  assert.equal(pick(da, 124).layout, 2)
  assert.equal(pick(da, 125).duration, 6)
  assert.equal(pick(dx, 126).duration, 7)
  assert.equal(da[1].currency, 'RUB')
  assert.equal(da[1].font, 2)
  da[1].art = 1
  assert.equal(dx[1].art, 8)
})
test('from zero replaces fallback, missing media without a style does not overwrite defaults', async () => {
  const batch = { style: '', rules: [{ type: 0, amount: 0, duration: 3, file: 'a' }] }
  assert.equal(await legacyRules(batch, defaults, () => undefined), null)
  const [da] = (await legacyRules(batch, defaults, () => 10)).lists
  assert.equal(da.length, 1)
  assert.equal(pick(da, 999).art, 10)
  assert.equal(pick(da, 999).layout, 0)
})
