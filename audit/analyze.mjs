import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { strategyGroupForSignal, strategyGroupForPaperRun } from './evidence/source/lib/strategy-display-groups.js';
import { buildForwardStrategyPerformance } from './evidence/source/lib/performance-summary.js';

// Only local frozen evidence is read. No credentials, HTTP, production writes, or orders.
export const finite = x => x == null || x === '' || !Number.isFinite(Number(x)) ? null : Number(x);
export const time = x => x == null || x === '' ? null : typeof x === 'number' ? x : Number.isFinite(Date.parse(x)) ? Date.parse(x) : null;
const sum = xs => xs.reduce((a,b) => a+b,0);
const mean = xs => xs.length ? sum(xs)/xs.length : null;
export const COSTS = [
  {name:'low', fee:0.0008,slippage:0.0004},
  {name:'medium',fee:0.0012,slippage:0.0008},
  {name:'high',fee:0.0020,slippage:0.0020}
];
export function distribution(xs) {
  const a=xs.filter(x=>finite(x)!==null).sort((x,y)=>x-y);
  const q=p=>{if(!a.length)return null;const i=(a.length-1)*p,j=Math.floor(i);return a[j]+(a[Math.ceil(i)]-a[j])*(i-j);};
  return {n:a.length,min:q(0),p25:q(.25),median:q(.5),p75:q(.75),p95:q(.95),max:q(1),mean:mean(a)};
}
export function statistics(records) {
  const a=records.filter(x=>finite(x.return)!==null).sort((x,y)=>(x.start??0)-(y.start??0)||x.id.localeCompare(y.id));
  const rs=a.map(x=>x.return),wins=rs.filter(x=>x>0),losses=rs.filter(x=>x<0);
  let equity=1,peak=1,mdd=0,streak=0,maxStreak=0;
  for(const r of rs){equity*=1+r;peak=Math.max(peak,equity);mdd=Math.min(mdd,equity/peak-1);streak=r<0?streak+1:0;maxStreak=Math.max(streak,maxStreak);}
  const sorted=[...rs].sort((x,y)=>y-x),total=sum(rs);
  const variance=rs.length>1?sum(rs.map(x=>(x-mean(rs))**2))/(rs.length-1):null;
  const se=variance===null?null:Math.sqrt(variance/rs.length);
  return {n:rs.length,wins:wins.length,losses:losses.length,flat:rs.filter(x=>x===0).length,
    winRate:rs.length?wins.length/rs.length:null,winRateExFlat:wins.length+losses.length?wins.length/(wins.length+losses.length):null,
    averageWin:mean(wins),averageLoss:mean(losses),payoffRatio:wins.length&&losses.length?mean(wins)/Math.abs(mean(losses)):null,
    profitFactor:losses.length?sum(wins)/-sum(losses):null,positiveReturnSum:sum(wins),negativeReturnSum:sum(losses),
    reportedReturnSum:rs.length?total:null,averageReturn:mean(rs),syntheticCompoundedReturn:rs.length?equity-1:null,
    syntheticCloseOnlyMaxDrawdown:rs.length?mdd:null,worstReturn:rs.length?Math.min(...rs):null,
    maxConsecutiveLosses:maxStreak,withoutBestOne:rs.length?total-sorted[0]:null,
    withoutBestThree:rs.length?total-sum(sorted.slice(0,3)):null,
    largestWinShareOfPositiveSum:wins.length?Math.max(...wins)/sum(wins):null,
    naiveIIDMean95:se===null?null:[mean(rs)-1.96*se,mean(rs)+1.96*se],
    holdingHours:distribution(a.map(x=>x.holdingHours)),firstStart:a[0]?.start??null,lastStart:a.at(-1)?.start??null};
}
export function alertRecord(a) {
  const p=a.payload??{},r=p.review??{},t=p.tradeSpec??{};
  const start=time(r.entryTime),end=time(r.exitTime);
  return {id:a.signal_key,group:strategyGroupForSignal(a)?.label??'UNMAPPED',strategy:a.strategy_id,asset:a.asset,
    source:a.strategy_id==='perp_negative_funding_reverse_cash_carry'?'FUNDING_RATE_ESTIMATE':'DIRECTIONAL_SIGNAL_REVIEW',status:r.status,start:start??time(a.sent_at),end,
    return:r.status==='reviewed'?finite(r.returnPct):null,gross:finite(r.grossReturnPct),
    recordedFee:finite(r.totalFeePct),recordedSlippage:finite(r.slippageCostPct),recordedSpread:finite(r.spreadCostPct),
    recordedFunding:finite(r.fundingPct),costExposure:1,
    holdingHours:start!==null&&end!==null?(end-start)/3600000:null,
    quality:r.dataQuality??null,sent:time(a.sent_at),available:time(t.signalAvailableAt??p.signalAvailableAt),
    candleClose:time(t.signalCandleCloseTime??p.signalCandleCloseTime),eligible:time(t.entryEligibleAt??p.entryEligibleAt),
    explicitEntry:start,model:a.model_version,fingerprint:a.model_fingerprint,codeCommit:a.code_commit,
    noActualExecutionEvidence:true};
}
export function paperRecord(p) {
  const r=p.review??{},positions=r.positions??[],targets=p.targets??[];
  const exposure=sum(targets.map(t=>Math.abs(finite(t.targetWeight)??0)));
  const weight=x=>Math.abs(finite(x.targetWeight??targets.find(t=>t.symbol===x.symbol)?.targetWeight)??0);
  const funding=finite(r.fundingReturn)??(positions.length?sum(positions.map(x=>(finite(x.fundingReturn)??0)*weight(x))):0);
  const cost=finite(r.tradingCost)??(positions.length?sum(positions.map(x=>(finite(x.tradingCost)??0)*weight(x))):0);
  const reported=finite(r.returnPct);
  return {id:p.model_id+':'+p.rebalance_time,group:strategyGroupForPaperRun(p)?.label??'UNMAPPED',strategy:p.model_id,
    source:targets.length?'PAPER_PORTFOLIO':'CASH_NO_TRADE',status:r.status,start:time(r.entryTime??p.rebalance_time),end:time(r.exitTime),
    return:r.status==='reviewed'?reported:null,gross:reported===null?null:reported+cost,
    recordedModeledTotalCost:cost,recordedFunding:funding,costExposure:exposure,
    holdingHours:finite(r.holdingHours),created:time(p.created_at),generated:time(p.diagnostics?.generatedAt),
    available:time(p.email_sent_at??p.created_at),codeCommit:p.code_commit,fingerprint:p.model_fingerprint,
    model:p.model_version,targets:targets.length,positions:positions.length,noActualExecutionEvidence:true};
}
export function scenario(records,fee,slippage) {
  // Reconstruct reported pre-trading-cost result where available. Funding is retained
  // only as recorded in the model, and remains unverified, especially for futures.
  return statistics(records.filter(x=>x.status==='reviewed'&&x.source!=='CASH_NO_TRADE'&&finite(x.gross)!==null&&x.strategy!=='perp_negative_funding_reverse_cash_carry').map(x=>({...x,return:x.gross-(fee+slippage)*x.costExposure})));
}
export function maxConcurrency(records) {
  const events=records.filter(x=>x.start!==null&&x.end!==null&&x.end>x.start).flatMap(x=>[
    {t:x.start,delta:1,exposure:x.costExposure??1},{t:x.end,delta:-1,exposure:-(x.costExposure??1)}]);
  events.sort((a,b)=>a.t-b.t||a.delta-b.delta);
  let n=0,e=0,max=0,maxExposure=0;
  for(const v of events){n+=v.delta;e+=v.exposure;max=Math.max(max,n);maxExposure=Math.max(maxExposure,e);}
  return {maxConcurrentRecords:max,maxConcurrentExposureProxy:maxExposure,coveredRecords:events.length/2};
}
function byMonth(records) {
  const months={};
  for(const r of records){if(r.start===null)continue;const m=new Date(r.start).toISOString().slice(0,7);(months[m]??=[]).push(r);}
  return Object.fromEntries(Object.entries(months).map(([m,rs])=>[m,statistics(rs)]));
}
export function fundingDuplicates(papers) {
  const windows=new Map();
  for(const p of papers.filter(x=>x.model_id.startsWith('funding_carry'))){for(const t of p.targets){
    const k=t.signalKey??`${t.symbol}:${t.fundingWindowKey}`;
    const position=p.review?.positions?.find(x=>x.symbol===t.symbol);
    const row={key:k,run:p.model_id+':'+p.rebalance_time,symbol:t.symbol,start:time(p.rebalance_time),created:p.created_at,
      status:position?.status??p.review.status,end:time(position?.exitTime),contribution:finite(position?.netContribution),
      notionalReturn:finite(position?.returnPct),weight:finite(t.targetWeight)};
    if(!windows.has(k))windows.set(k,[]);windows.get(k).push(row);
  }}
  const groups=[...windows.entries()].filter(([,v])=>v.length>1).map(([key,rows])=>({key,rows}));
  return {totalTargets:[...windows.values()].reduce((n,x)=>n+x.length,0),uniqueWindows:windows.size,
    duplicateGroups:groups.length,excessTargets:groups.reduce((n,x)=>n+x.rows.length-1,0),
    affectedTargets:groups.reduce((n,x)=>n+x.rows.length,0),groups};
}
export function quality(snapshot,alerts,papers) {
  const active=papers.filter(x=>x.targets>0),current=alerts.filter(x=>x.model!==null);
  const funding=active.filter(x=>x.strategy.startsWith('funding'));
  const count=(xs,p)=>xs.filter(p).length;
  return {
    currentSignals:current.length,zeroFeeCurrent:count(current,x=>x.recordedFee===0),
    zeroSlippageCurrent:count(current,x=>x.recordedSlippage===0),incompleteCurrent:count(current,x=>x.quality!=='COMPLETE'),
    missingMetadata:count(alerts,x=>!x.model||!x.fingerprint||!x.codeCommit),
    alertEntryBeforeSent:alerts.filter(x=>x.explicitEntry!==null&&x.explicitEntry<x.sent).map(x=>x.id),
    alertSentBeforeCandleClose:alerts.filter(x=>x.candleClose!==null&&x.sent<x.candleClose).map(x=>x.id),
    alertMissingEntry:count(alerts,x=>x.explicitEntry===null),
    alertStoredExitBeforeSent:alerts.filter(x=>x.end!==null&&x.end<x.sent).map(x=>({id:x.id,strategy:x.strategy,leadSeconds:(x.sent-x.end)/1000})),
    partialCandlePending:snapshot.alerts.filter(x=>x.payload.review?.reason==='pending_partial_candle').length,
    ambiguousIntrabar:count(snapshot.alerts,x=>x.payload.review?.ambiguousIntrabar===true),
    pessimisticStopFirst:count(snapshot.alerts,x=>x.payload.review?.exitResolution==='pessimistic_stop_first'),
    lowerTimeframeReplayed:count(snapshot.alerts,x=>x.payload.review?.lowerTimeframeReplayed===true),
    pendingAlerts:count(snapshot.alerts,x=>x.payload.review?.status!=='reviewed'),
    pendingEmptyPaper:snapshot.paper_groups.filter(x=>/^No /.test(x.review_reason??'')).reduce((n,x)=>n+x.n,0),
    activePaperRuns:active.length,paperEntryBeforeCreated:count(active,x=>x.start<x.created),
    fundingActiveRuns:funding.length,fundingEntryBeforeGenerated:count(funding,x=>x.start<x.generated),
    fundingExitBeforeCreated:funding.filter(x=>x.end!==null&&x.end<x.created).map(x=>x.id),
    fundingLagHours:distribution(funding.map(x=>(x.created-x.start)/3600000)),
    fundingDuplicates:fundingDuplicates(snapshot.paper),
    missedEntryRecords:count(snapshot.alerts,x=>['NO_ENTRY','missed_entry'].includes(x.payload.review?.status)||x.payload.review?.state==='missed_entry'),
    actualTradeCount:null,actualFailedOrderCount:null,actualNetProfit:null
  };
}
export function reconcileEconomics(snapshot){
  const checked={signals:0,paperLegs:0,paperPortfolios:0},mismatches=[];
  let maximumAbsoluteDifference=0;
  const check=(id,field,calculated,recorded)=>{if(finite(recorded)===null||!Number.isFinite(calculated))return;const difference=Math.abs(calculated-recorded);maximumAbsoluteDifference=Math.max(maximumAbsoluteDifference,difference);if(difference>1e-8)mismatches.push({id,field,calculated,recorded,difference});};
  for(const a of snapshot.alerts){const r=a.payload.review,t=a.payload.tradeSpec;if(!r||r.status!=='reviewed'||finite(r.entryFillPrice)===null)continue;const d=t?.side==='SHORT'?-1:1;checked.signals++;check(a.signal_key,'gross',d*(r.exitMarketPrice/r.entryMarketPrice-1),r.grossReturnPct);check(a.signal_key,'net',d*(r.exitFillPrice/r.entryFillPrice-1)-r.totalFeePct+r.fundingPct,r.returnPct);}
  for(const p of snapshot.paper){if(p.review?.status!=='reviewed'||!p.targets.length)continue;let total=0,complete=true;for(const r of p.review.positions??[]){const target=p.targets.find(t=>t.symbol===r.symbol),weight=Math.abs(finite(r.targetWeight??target?.targetWeight)??0),d=r.side==='SHORT'?-1:1;if(!(r.entryPrice>0)||!(r.exitPrice>0)||finite(r.fundingReturn)===null||finite(r.tradingCost)===null){complete=false;continue;}checked.paperLegs++;const net=d*(r.exitPrice/r.entryPrice-1)+r.fundingReturn-r.tradingCost;const id=p.model_id+':'+p.rebalance_time+':'+r.symbol;check(id,'net',net,r.returnPct);check(id,'contribution',net*weight,r.netContribution);total+=net*weight;}if(complete){checked.paperPortfolios++;check(p.model_id+':'+p.rebalance_time,'portfolio',total,p.review.returnPct);}}
  return {tolerance:1e-8,checked,mismatches,maximumAbsoluteDifference,limitation:'Checks stored prices and model arithmetic only; does not verify execution, price provenance, or actual fees.'};
}
export function analyze(snapshot) {
  if(snapshot.alerts.length!==snapshot.source_counts.alerts)throw Error('Alert coverage mismatch');
  if(sum(snapshot.paper_groups.map(x=>x.n))!==snapshot.source_counts.paper)throw Error('Paper coverage mismatch');
  const alerts=snapshot.alerts.map(alertRecord),papers=snapshot.paper.map(paperRecord),records=[...alerts,...papers];
  const groupNames=[...new Set(records.map(x=>x.group))];
  const groups=groupNames.map(group=>{
    const all=records.filter(x=>x.group===group),closed=all.filter(x=>x.status==='reviewed'&&x.return!==null),
      activeClosed=closed.filter(x=>x.source!=='CASH_NO_TRADE'&&x.source!=='FUNDING_RATE_ESTIMATE');
    const n=Math.floor(activeClosed.length*.7),ordered=[...activeClosed].sort((a,b)=>a.start-b.start||a.id.localeCompare(b.id));
    const cutoff=ordered[n]?.start??null;
    // Drop development trades whose outcome overlaps the held-out period.
    const development=ordered.slice(0,n).filter(x=>x.end!==null&&cutoff!==null&&x.end<=cutoff);
    const heldout=ordered.slice(n);
    const estimates=closed.filter(x=>x.source==='FUNDING_RATE_ESTIMATE');
    return {group,recordType:estimates.length?'MIXED_LEGACY_ARCHIVE':all[0].source,totalInExport:all.length,completedPeriods:closed.length-estimates.length,completedActiveSamples:activeClosed.length,
      cashPeriods:closed.filter(x=>x.source==='CASH_NO_TRADE').length,estimatePeriods:estimates.length,pending:all.filter(x=>x.status!=='reviewed').length,
      verifiedRealTrades:null,verifiedActualNetProfit:null,auditAcceptedProfitabilitySamples:0,
      reported:statistics(activeClosed),withCashPeriods:statistics(closed.filter(x=>x.source!=='FUNDING_RATE_ESTIMATE')),rawReportedIncludingEstimates:statistics(closed),monthly:byMonth(activeClosed),
      costScenarios:COSTS.map(c=>({...c,fundingAssumption:'retains recorded modeled funding; no actual funding verified',...scenario(activeClosed,c.fee,c.slippage)})),
      components:{grossReturnSum:activeClosed.every(x=>x.gross!==null)?sum(activeClosed.map(x=>x.gross)):null,
        recordedModeledTotalCost:sum(activeClosed.map(x=>x.recordedModeledTotalCost??x.recordedFee??0)),
        recordedFunding:sum(activeClosed.map(x=>x.recordedFunding??0)),
        knownFundingRecords:activeClosed.filter(x=>x.recordedFunding!==null).length,
        actualFees:null,actualSlippage:null,actualFunding:null,actualOtherCosts:null},
      frequencyPerObserved30Days:activeClosed.length>1?activeClosed.length/Math.max(1,(Math.max(...activeClosed.map(x=>x.start))-Math.min(...activeClosed.map(x=>x.start)))/86400000)*30:null,
      concurrency:maxConcurrency(activeClosed),
      diagnosticTimeSplit:{ratio:.7,cutoff,development:statistics(development),purgedDevelopment:n-development.length,heldout:statistics(heldout),
        limitation:'retrospective diagnostic only; data chronology/cost defects prevent independent validated OOS claims'},
      versions:[...new Set(all.map(x=>x.codeCommit))],
      modelVersions:[...new Set(all.map(x=>x.model))],
      byVersion:Object.fromEntries([...new Set(activeClosed.map(x=>x.model))].map(v=>[v??'UNVERSIONED',statistics(activeClosed.filter(x=>x.model===v))])),
      basis:'Stored hypothetical reviews, not audited account PnL; compounding/drawdown are synthetic close-only diagnostics.'};
  });
  const legacy=alerts.filter(x=>x.group==='LEGACY PRODUCTION');
  const legacyByStrategy=[...new Set(legacy.map(x=>x.strategy))].map(strategy=>({strategy,...statistics(legacy.filter(x=>x.strategy===strategy))}));
  const fundingRuns=snapshot.paper.filter(x=>x.model_id.startsWith('funding'));
  const fundingLegs=fundingRuns.flatMap(p=>(p.review.positions??[]).map((r,i)=>({id:p.model_id+':'+p.rebalance_time+':'+r.symbol,
    start:time(r.entryTime??p.rebalance_time),end:time(r.exitTime),status:r.status,return:r.status==='reviewed'?finite(r.returnPct):null,
    gross:finite(r.grossReturn),costExposure:1,holdingHours:finite(r.holdingHours),asset:r.symbol,weight:Math.abs(finite(p.targets.find(t=>t.symbol===r.symbol)?.targetWeight)??0)})));
  const seen=new Set(),firstPerWindow=[];
  for(const p of fundingRuns){for(const t of p.targets){if(seen.has(t.signalKey))continue;seen.add(t.signalKey);const r=p.review.positions?.find(x=>x.symbol===t.symbol);if(r?.status==='reviewed')firstPerWindow.push({id:t.signalKey,start:time(p.rebalance_time),return:finite(r.netContribution),holdingHours:finite(r.holdingHours)});}}
  const paperLegs=snapshot.paper.flatMap(p=>(p.review?.positions??[]).filter(x=>p.review.status==='reviewed'&&(x.status??'reviewed')==='reviewed').map(r=>({id:p.model_id+':'+p.rebalance_time+':'+r.symbol,group:strategyGroupForPaperRun(p)?.label,asset:r.symbol,start:time(r.entryTime??p.rebalance_time),end:time(r.exitTime??p.review.exitTime),return:finite(r.returnPct),holdingHours:finite(r.holdingHours??p.review.holdingHours),targetWeight:finite(r.targetWeight??p.targets.find(t=>t.symbol===r.symbol)?.targetWeight),capitalContribution:finite(r.netContribution),priceReturn:finite(r.directionalPriceReturn??r.priceReturn),fundingReturn:finite(r.fundingReturn),modeledCost:finite(r.tradingCost)})));
  const paperLegSummaries=Object.fromEntries([...new Set(paperLegs.map(x=>x.group))].map(g=>[g,statistics(paperLegs.filter(x=>x.group===g))]));
  return {sourceCounts:snapshot.source_counts,snapshotAt:snapshot.snapshot_at,groups,legacyByStrategy,paperLegs,paperLegSummaries,economicReconciliation:reconcileEconomics(snapshot),
    fundingLegs:statistics(fundingLegs),fundingLegMonthly:byMonth(fundingLegs),fundingLegRecords:fundingLegs,
    fundingFirstWindowSensitivity:statistics(firstPerWindow),
    quality:quality(snapshot,alerts,papers),
    uiReproduction:buildForwardStrategyPerformance({emailNotifications:snapshot.alerts,paperModelRuns:snapshot.paper}),
    allRecords:records};
}
export async function main() {
  const dir=path.dirname(fileURLToPath(import.meta.url)),input=path.join(dir,'evidence/production-snapshot.json');
  const raw=await readFile(input),snapshot=JSON.parse(raw),result=analyze(snapshot);
  await mkdir(path.join(dir,'results'),{recursive:true});
  await writeFile(path.join(dir,'results/metrics.json'),JSON.stringify(result,null,2)+'\n');
  const header=['strategy','basis','completed_active_samples','cash_periods','non_trade_rate_estimates','wins','losses','win_rate','reported_return_sum','average_reported_return','profit_factor','synthetic_close_only_mdd','max_loss_streak','actual_net_profit','decision'];
  const rows=result.groups.filter(g=>g.group!=='LEGACY PRODUCTION').map(g=>[g.group,g.recordType,g.completedActiveSamples,g.cashPeriods,0,g.reported.wins,g.reported.losses,g.reported.winRate,g.reported.reportedReturnSum,g.reported.averageReturn,g.reported.profitFactor,g.reported.syntheticCloseOnlyMaxDrawdown,g.reported.maxConsecutiveLosses,'UNVERIFIED',g.group==='V3.4 FORWARD PAPER'?'C':'B']);
  for(const s of result.legacyByStrategy){const estimate=s.strategy==='perp_negative_funding_reverse_cash_carry';rows.push(['LEGACY: '+s.strategy,estimate?'FUNDING_RATE_ESTIMATE_NOT_TRADE':'LEGACY_DIRECTIONAL_REVIEW',estimate?0:s.n,0,estimate?s.n:0,...(estimate?Array(8).fill(null):[s.wins,s.losses,s.winRate,s.reportedReturnSum,s.averageReturn,s.profitFactor,s.syntheticCloseOnlyMaxDrawdown,s.maxConsecutiveLosses]),'UNVERIFIED','B']);}
  await writeFile(path.join(dir,'results/strategy-comparison.csv'),'\uFEFF'+[header,...rows].map(row=>row.map(v=>'"'+String(v??'NA').replaceAll('"','""')+'"').join(',')).join('\n')+'\n');
  const manifest={snapshotAt:snapshot.snapshot_at,sha256:createHash('sha256').update(raw).digest('hex'),
    scope:'all 264 alerts; all 65 active/cash paper rows; 1770 empty pending runs represented by complete SQL grouped counts',
    userConfirmedManualTrading:true,manualTradingStatementsAvailable:false,sourceCommit:'c0b174fb90c81c6055a2c696af6ab38fbda31c36',localBase:'95e70d8cd8decfd53049543a5007f7ead9fac272',
    scenarios:COSTS,actualProfitabilityVerified:false};
  await writeFile(path.join(dir,'results/manifest.json'),JSON.stringify(manifest,null,2)+'\n');
  await writeFile(path.join(dir,'results/review-ledger.json'),JSON.stringify(result.allRecords,null,2)+'\n');
  await writeFile(path.join(dir,'results/arithmetic-reconciliation.json'),JSON.stringify(result.economicReconciliation,null,2)+'\n');
  console.log(JSON.stringify({groups:result.groups.map(g=>({group:g.group,n:g.reported.n,mean:g.reported.averageReturn,sum:g.reported.reportedReturnSum,PF:g.reported.profitFactor,mdd:g.reported.syntheticCloseOnlyMaxDrawdown})),snapshotHash:manifest.sha256},null,2));
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))await main();
