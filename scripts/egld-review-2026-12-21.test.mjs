import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import test from 'node:test'

function read(name, digest) {
  const bytes = readFileSync(new URL('../artifacts/' + name + '.json', import.meta.url))
  assert.equal(createHash('sha256').update(bytes).digest('hex'), digest)
  return JSON.parse(bytes)
}

const { a, hour, four, rates } = read('egld-review-2026-12-21', '9e58719801f89bd70a6c4ba58e2499ffd827e45cb85667e0a8e16ab86c0d9b22')
const source = read('research-source-qualification-2026-12-13-0330', '0b4524dddafa73eee5a21a2989b4f7b39de45b824aaee166581b0e58a0c9ca59').sources[1].content
const prior = read('research-egld-gap-2026-12-21-0001', '771728d3902c89340a731232fba7817d8109df20500d73484f5293760bf02f33')
const functions = ['reviewPosition', 'closedCandles', 'pendingPosition', 'calculateFundingZScore', 'mean', 'trendSnapshot', 'ema', 'sma']
const body = functions.map(name => {
  const start = source.indexOf('function ' + name + '(')
  assert.ok(start >= 0)
  return source.slice(start, source.indexOf('\n}', start) + 2)
}).join('\n')
const review = runInNewContext(source.slice(source.indexOf('const HOUR_MS'), source.indexOf('const VOLATILITY_LOOKBACK')) + body + '\nreviewPosition')
const target = a.models.find(m => m.target).target
const entryTime = Date.parse(target.entryTime)
const H = 3600000
const bars = rows => rows.map(([openTime, open, high, low, close]) => ({ openTime, open:+open, high:+high, low:+low, close:+close }))
const funding = rates.map(([fundingTime, fundingRate]) => ({fundingTime, fundingRate:+fundingRate}))
const run = (rows=hour, fundingRows=funding) => review({
  target, entryTime, hourlyCandles:bars(rows), fourHourlyCandles:bars(four),
  fundingRows, now:rows.at(-1)[0]+H
})

test('raw settlement overlap and last pre-boundary mark', () => {
  assert.equal(target.symbol, 'EGLDUSDT')
  assert.deepEqual(rates.slice(-3), prior.observations.rates.slice(0,3).map(r=>[r.fundingTime,r.fundingRate]))
  assert.equal(run(hour.slice(0,-1), funding.slice(0,-1)).markTime, '2026-12-18T15:00:00.000Z')
})
test('archived false gap with +2ms settlement and true missing control', () => {
  assert.equal(funding.at(-1).fundingTime-hour.at(-1)[0], 2)
  for (const rows of [funding, funding.slice(0,-1)]) {
    const result = run(hour,rows)
    assert.equal(result.reason, 'funding gap')
    assert.equal(result.status, 'pending')
    assert.equal(result.netContribution, null)
  }
})
test('hour and first settlement omissions fail closed', () => {
  assert.equal(run(hour.slice(1)).reason, 'incomplete hourly candles')
  assert.equal(run(hour,funding.filter(r=>r.fundingTime!==target.nextFundingTime)).reason, 'missing expected funding settlement')
})
