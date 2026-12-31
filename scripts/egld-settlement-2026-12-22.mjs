import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

function read(name, digest) {
  const bytes = readFileSync(new URL('../artifacts/' + name + '.json', import.meta.url))
  assert.equal(createHash('sha256').update(bytes).digest('hex'), digest)
  return JSON.parse(bytes)
}

const { anchor, rates } = read('research-egld-gap-2026-12-21-0001', '771728d3902c89340a731232fba7817d8109df20500d73484f5293760bf02f33').observations
const capture = read('egld-review-2026-12-21', '9e58719801f89bd70a6c4ba58e2499ffd827e45cb85667e0a8e16ab86c0d9b22')
const H = 3600000
const start = Date.parse(anchor.entry)
const end = start + 48 * H
const first = Number(anchor.settlement)
assert.equal(capture.a.models.find(m => m.target).target.nextFundingTime, first)
assert.equal(rates.length, 7)
assert.deepEqual(capture.rates.slice(-2), rates.slice(1,3).map(r => [r.fundingTime,r.fundingRate]))

// Snapshot coverage is retrospective. Never use slot membership as the time of accrual.
function coverage(rows) {
  const slots = new Map()
  for (let slot = first; slot <= end; slot += 8 * H) slots.set(slot, null)
  let previous = -Infinity
  for (const row of rows) {
    const t = row.fundingTime
    assert.equal(row.symbol, 'EGLDUSDT')
    assert.ok(Number.isSafeInteger(t) && t > previous && t <= end)
    assert.ok(typeof row.fundingRate === 'string' && row.fundingRate.trim() && Number.isFinite(+row.fundingRate))
    previous = t
    if (t <= start) continue
    const slot = [...slots.keys()].find(s => s <= t && t < s + 60000)
    assert.ok(slot !== undefined && slots.get(slot) === null)
    slots.set(slot, row)
  }
  return slots
}

const byTime = (cutoff, requireReceipt) => rates.filter(r =>
  r.fundingTime > start && r.fundingTime <= cutoff &&
  (!requireReceipt || (Number.isSafeInteger(r.receivedAt) && r.receivedAt <= cutoff)))
const slots = coverage(rates)
assert.equal(slots.size, 6)
const offsets = []
for (const [slot,row] of slots) {
  assert.ok(row)
  offsets.push(row.fundingTime - slot)
  assert.equal(byTime(slot,false).includes(row), row.fundingTime === slot)
  assert.ok(!byTime(row.fundingTime-1,false).includes(row))
  assert.ok(byTime(row.fundingTime,false).includes(row))
  assert.ok(byTime(slot+H,false).includes(row))
  assert.equal(coverage(rates.filter(r => r !== row)).get(slot), null)
}
assert.equal(byTime(end,true).length, 0)
assert.throws(() => coverage([...rates, rates.at(-1)]))
assert.throws(() => coverage([...rates].reverse()))
assert.throws(() => coverage([{...rates[1], fundingRate:'NaN'}]))
assert.throws(() => coverage([{...rates[1], fundingTime:first+60000}]))
console.log(JSON.stringify({offsets, receiptVerified:byTime(end,true).length, missingControls:slots.size}))
