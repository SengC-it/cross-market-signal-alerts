"""Validate raw actual-event access; no aggregate rates or strategy PnL."""
import json,hashlib,importlib.util
from pathlib import Path
from decimal import Decimal,InvalidOperation
from collections import Counter
from urllib.parse import urlparse,parse_qs
ASSETS=["BTC","ETH","A","AAVE","ACH"]
START=1785542400000;END=1792800000000;EDGE=28800000
ROOT=Path("artifacts")
def number(value,positive=False):
    try:n=Decimal(str(value))
    except InvalidOperation:raise ValueError("Invalid numeric field")
    if not n.is_finite() or (positive and n<=0):raise ValueError("Nonfinite/nonpositive field")
    return n
def actual_rate(row,venue):
    return number(row["realizedRate" if venue=="okx" else "fundingRate"])
def post_funding(available,posted,cashflow,venue,receipt):
    a,p,c=map(number,[available,posted,cashflow])
    if a<0 or p<0 or venue not in ("binance","okx") or receipt not in ("available","posted"):raise ValueError("Invalid wallet model")
    if venue=="okx":p+=c
    elif c<0:
        debit=min(a,-c);a-=debit;p+=c+debit
    elif receipt=="available":a+=c
    else:p+=c
    return a,p
def event_cash(q,mark,rate):
    return -number(q)*number(mark,True)*number(rate)
def check(rows,venue,asset):
    if not rows:raise ValueError("Empty history")
    timestamps=[];marks=0;field_counts=Counter();offsets=Counter()
    for r in rows:
        if r.get("symbol" if venue=="binance" else "instId")!=(asset+"USDT" if venue=="binance" else asset+"-USDT-SWAP"):raise ValueError("Wrong event identity")
        if venue=="okx" and r.get("instType")!="SWAP":raise ValueError("Wrong event type")
        t=int(r["fundingTime"])
        if not START-EDGE<=t<END+EDGE:raise ValueError("Out of frozen request range")
        actual_rate(r,venue)
        if venue=="binance":number(r["markPrice"],True);marks+=1
        field_counts.update([str(r.get("method")) if venue=="okx" else str(r.get("rateType"))])
        offsets.update([str(t%3600000)]);timestamps.append(t)
    if len(set(timestamps))!=len(timestamps):raise ValueError("Duplicate event identity/time")
    if timestamps!=sorted(timestamps,reverse=venue=="okx"):raise ValueError("Wrong page/event order")
    ordered=sorted(timestamps);inside=[t for t in ordered if START<=t<END]
    if not inside:raise ValueError("No in-window events")
    long_gaps=[{"from":a,"to":b,"gapMs":b-a} for a,b in zip(ordered,ordered[1:]) if b-a>EDGE]
    deltas=Counter(str(b-a) for a,b in zip(ordered,ordered[1:]))
    return {"rowsIncludingSentinels":len(rows),"inWindowEvents":len(inside),"first":ordered[0],"last":ordered[-1],
            "leftBracketObserved":ordered[0]<=START,"rightBracketObserved":ordered[-1]>=END,
            "actualRateFieldPresentFinite":True,"eventMarkPresent":marks==len(rows),
            "firstInWindow":inside[0],"lastInWindow":inside[-1],"methodOrRateType":dict(field_counts),
            "timestampOffsetMs":dict(offsets),"observedGapMs":dict(deltas),"rawGapsOver8h":long_gaps,
            "strict8hDiagnosticPassed":not long_gaps,"historicalScheduleCertified":False,
            "coverageCertified":False}
def binance_rows(pages,asset):
    all_rows=[];cursor=START-EDGE
    for page in pages:
        request=page["request"]
        if request!={"symbol":asset+"USDT","startTime":cursor,"endTime":END+EDGE-1,"limit":1000}:raise ValueError("Changed Binance request")
        if page.get("isError"):raise ValueError("Connector error")
        payload=json.loads(next(c["text"] for c in page["content"] if c["type"]=="text"))
        rows=payload["result"]
        if not isinstance(rows,list):raise ValueError("Bad Binance body")
        all_rows.extend(rows)
        if rows:cursor=max(int(r["fundingTime"]) for r in rows)+1
    if not pages or len(pages)>8 or len(rows)>=1000:raise ValueError("Incomplete/page budget")
    return all_rows
def okx_rows(result,asset):
    if result["error"]:raise ValueError(result["error"])
    all_rows=[];cursor=END+EDGE
    for page in result["pages"]:
        url=urlparse(page["url"]);q=parse_qs(url.query)
        expected={"instId":[asset+"-USDT-SWAP"],"after":[str(cursor)],"before":[str(START-EDGE-1)],"limit":["400"]}
        if url.hostname!="www.okx.com" or url.path!="/api/v5/public/funding-rate-history" or q!=expected:raise ValueError("Changed OKX request")
        if page.get("httpStatus")!=200 or page.get("error"):raise ValueError("HTTP/transport error")
        if hashlib.sha256(page["body"].encode()).hexdigest()!=page["bodySha256"]:raise ValueError("Body fingerprint")
        payload=json.loads(page["body"])
        if payload.get("code")!="0" or not isinstance(payload.get("data"),list):raise ValueError("API error")
        rows=payload["data"];all_rows.extend(rows)
        if rows:
            earliest=min(int(r["fundingTime"]) for r in rows)
            if earliest>=cursor:raise ValueError("Nonadvancing OKX page")
            cursor=earliest
    if not result["pages"] or len(result["pages"])>8 or len(rows)>=400:raise ValueError("Incomplete/page budget")
    return all_rows
def main():
    out=ROOT/"funding-difference-events-results-2026-10-28-1408.json"
    if out.exists():raise RuntimeError("Refusing overwrite")
    bp=ROOT/"funding-difference-binance-events-2026-10-28-1408.json";op=ROOT/"funding-difference-okx-events-2026-10-28-1408.json"
    b=json.loads(bp.read_text(encoding="utf-8"));o=json.loads(op.read_text(encoding="utf-8"))
    if b["assets"]!=ASSETS or o["assets"]!=ASSETS or b["startInclusive"]!=START or o["endExclusive"]!=END:raise ValueError("Frozen population/time mismatch")
    decisions=[]
    for asset in ASSETS:
        for venue in ("binance","okx"):
            d={"asset":asset,"venue":venue,"errors":[]}
            try:
                if venue=="binance":
                    if b["errors"].get(asset):raise ValueError(b["errors"][asset])
                    rows=binance_rows(b["pages"][asset],asset)
                else:rows=okx_rows(o["results"][asset],asset)
                d["summary"]=check(rows,venue,asset)
            except (ValueError,KeyError,TypeError,StopIteration) as e:d["errors"].append(str(e))
            decisions.append(d)
    paths=[bp,op,Path(__file__),Path("scripts/funding-difference-events-test.py"),
           Path("scripts/collect-funding-difference-events.py"),Path("scripts/collect-okx-dated-qualification.py"),
           Path("docs/funding-difference-events-protocol-2026-10-28.md"),
           Path("docs/cross-venue-funding-product-protocol-2026-10-27.md"),
           ROOT/"funding-difference-product-audit-2026-10-28-1408.json",
           ROOT/"funding-difference-access-results-2026-10-28.json",
           ROOT/"funding-difference-okx-api-reference-2026-10-28.json"]
    hashes={str(p).replace("\\","/"):hashlib.sha256(p.read_bytes()).hexdigest() for p in paths}
    result={"stage":"ACTUAL_EVENTS_ARCHIVED_NOT_ECONOMICALLY_QUALIFIED","decisions":decisions,
            "fullyQualifiedPairs":0,"profitabilityEvaluated":False,"historicalScheduleCertified":False,
            "binanceReceiptSubbalanceCertified":False,"okxExactEventMarksAvailable":False,
            "fingerprints":hashes,"fingerprint":hashlib.sha256(json.dumps(hashes,sort_keys=True).encode()).hexdigest()}
    out.write_text(json.dumps(result,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
    print(json.dumps({"series":len(decisions),"errors":[d for d in decisions if d["errors"]],
                      "counts":[{"asset":d["asset"],"venue":d["venue"],"inside":d.get("summary",{}).get("inWindowEvents"),
                                 "rawGapsOver8h":len(d.get("summary",{}).get("rawGapsOver8h",[]))} for d in decisions],
                      "fingerprint":result["fingerprint"]}))
if __name__=="__main__":main()
