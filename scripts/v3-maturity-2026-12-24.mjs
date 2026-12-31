import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

function snapshot(name, hash) {
  const bytes = readFileSync(new URL('../artifacts/research-v3-maturity-' + name + '.json', import.meta.url))
  assert.equal(createHash('sha256').update(bytes).digest('hex'), hash)
  return JSON.parse(bytes)
}
const prior = snapshot('2026-12-17-1203','ad5e5acb7c8b2cead1edd0dfcd4ec0a4e5f57d056dc98e24b8a75adeb26c7a30').observations.models
const current = snapshot('2026-12-24-1054','e6a85032e0e0437ed6cc781b28a025f7f09ab2615b21037cb37420a3e7ffc8cb').models
const sum = xs => xs.reduce((s,x)=>s+x,0)
const close = (a,b) => assert.ok(Math.abs(a-b)<1e-9, [a,b].join(' vs '))
const pair = current.filter(m=>m.review.status==='reviewed')
assert.equal(pair.length,2)
for (const m of pair) {
  const r=m.review
  const old=prior.find(x=>x.model_id===m.model_id && x.review.status==='reviewed').review
  assert.equal(old.exitTime,r.entryTime)
  assert.equal(r.holdingHours,168)
  assert.equal(Number(m.capital_weight),0)
  assert.equal(m.deployment_gate_passed,false)
  assert.equal(new Set(r.positions.map(p=>p.symbol)).size,6)
  const nets=r.positions.map(p=>p.netContribution)
  close(sum(nets),r.returnPct)
  close(sum(r.positions.map(p=>p.priceContribution)),r.priceReturn)
  close(sum(r.positions.map(p=>p.fundingContribution)),r.fundingReturn)
  close(sum(r.positions.map(p=>Math.abs(p.targetWeight)*p.tradingCost)),r.tradingCost)
  close(r.priceReturn+r.fundingReturn-r.tradingCost,r.returnPct)
  console.log(r.modelVersion, {doubleCost:r.returnPct-r.tradingCost,
    positiveShare:Math.max(...nets)/sum(nets.filter(x=>x>0)),
    lossShare:Math.min(...nets)/sum(nets.filter(x=>x<0)),
    twoWeekCompound:(1+old.returnPct)*(1+r.returnPct)-1})
}
for(const p of pair[0].review.positions) {
  const q=pair[1].review.positions.find(x=>x.symbol===p.symbol && x.side===p.side)
  close(q.targetWeight,1.25*p.targetWeight)
  close(q.netContribution,1.25*p.netContribution)
}
