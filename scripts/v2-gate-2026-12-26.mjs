import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { runInNewContext } from 'node:vm'

function read(name, digest) {
  const bytes = readFileSync(new URL('../artifacts/' + name + '.json', import.meta.url))
  assert.equal(createHash('sha256').update(bytes).digest('hex'), digest)
  return JSON.parse(bytes)
}

const { gate } = read('research-mail-policy-2026-12-24-2258','d1552120a46b49fb22411cb0a380e468be02f582d46443fd8ea03798e8a601d2')
const { rows: [decision, ...history] } = read('v2-gate-2026-12-26','f9eb55469a65fd9c109fae5a716e7952d35f8baef2114038d79300cac1457ee1')
const reviewed = runInNewContext(gate.slice(gate.indexOf('export function eligibility'), gate.indexOf('export function clearflowGate')).replaceAll('export function','function') + '\nreviewed')
const cutoff = Date.parse(decision.created_at)
const ready = history.filter(r => Date.parse(r.created_at)<=cutoff && Date.parse(r.reviewed)<=cutoff &&
  Date.parse(r.exit)<=cutoff && r.costs===true && Number.isFinite(r.net))
const samples = ready.map(r => ({ status:'reviewed', netOfCosts:r.costs, exitTime:r.exit, returnPct:r.net }))
const score = reviewed(samples, cutoff)
const count = condition => ready.filter(condition).length
const day = r => Math.floor(Date.parse(r.exit)/86400000)
const days = new Set(ready.map(day))
const duplicates = samples.length-new Set(samples.map(s=>JSON.stringify([s.exitTime,s.returnPct]))).size
console.log({ score, error:score.score-decision.score, included:ready.length, excluded:history.length-ready.length,
  missingReview:history.filter(r=>!Number.isFinite(Date.parse(r.reviewed))).length,
  repeatedDays:[...days].filter(d=>count(r=>day(r)===d)>1).length, duplicates,
  missingEntry:count(r=>!Number.isFinite(Date.parse(r.entry))),
  preCreation:count(r=>Date.parse(r.entry)<Date.parse(r.created_at)),
  exitBeforeCreation:count(r=>Date.parse(r.exit)<Date.parse(r.created_at)),
  preMail:count(r=>Date.parse(r.entry)<Date.parse(r.email_sent_at)),
  missingMail:count(r=>!Number.isFinite(Date.parse(r.email_sent_at))) })
assert.equal(score.days, decision.days)
assert.ok(Math.abs(score.score-decision.score)<1e-9)
