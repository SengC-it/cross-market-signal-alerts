"""Validate frozen mark-access probes and current quantity grids, never evaluate returns."""
import json,hashlib,math
from pathlib import Path
from decimal import Decimal,InvalidOperation
from urllib.parse import urlparse,parse_qs
ASSETS=["BTC","ETH","A","AAVE","ACH"]
START=1785542400000
HOUR=3600000
ROOT=Path("artifacts")
def positive(value):
    try: n=Decimal(str(value))
    except InvalidOperation: raise ValueError("Invalid number")
    if not n.is_finite() or n<=0: raise ValueError("Nonpositive/nonfinite number")
    return n
def parse(record,venue):
    if record.get("httpStatus")!=200 or record.get("error"): raise ValueError("HTTP/transport error")
    body=record["body"]
    if hashlib.sha256(body.encode()).hexdigest()!=record["bodySha256"]: raise ValueError("Body fingerprint")
    obj=json.loads(body)
    if venue=="okx":
        if not isinstance(obj,dict) or obj.get("code")!="0": raise ValueError("API error")
        obj=obj.get("data")
    return obj
def common_quantum(values):
    values=[positive(v) for v in values]
    scale=10**max(0,max(-v.as_tuple().exponent for v in values))
    return Decimal(math.lcm(*(int(v*scale) for v in values)))/scale
def units(b,o,asset):
    if b["symbol"]!=asset+"USDT" or b["baseAsset"]!=asset or b["quoteAsset"]!="USDT" or b["marginAsset"]!="USDT" or b["status"]!="TRADING" or b["contractType"]!="PERPETUAL": raise ValueError("Binance identity")
    if o["instId"]!=asset+"-USDT-SWAP" or o["ctValCcy"]!=asset or o["settleCcy"]!="USDT" or o["ctType"]!="linear" or o["ruleType"]!="normal" or o["state"]!="live": raise ValueError("OKX identity")
    if int(b["onboardDate"])>START or int(o["listTime"])>START: raise ValueError("Listed after probe")
    filters={r["filterType"]:r for r in b["filters"]}
    lot=filters["LOT_SIZE"];market=filters["MARKET_LOT_SIZE"]
    per_contract=positive(o["ctVal"])*positive(o["ctMult"])
    okx_step=per_contract*positive(o["lotSz"])
    quantum=common_quantum([lot["stepSize"],market["stepSize"],okx_step])
    minimum=max(positive(lot["minQty"]),positive(market["minQty"]),per_contract*positive(o["minSz"]))
    return {"okxBasePerContract":str(per_contract),"binanceBaseStep":str(positive(lot["stepSize"])),
            "okxBaseStep":str(okx_step),"equalBaseQuantum":str(quantum),"baseMinimumBeforeNotional":str(minimum),
            "currentGridOnly":True,"notionalAndMaxSizeChecked":False}
def validate_bars(record,venue,asset):
    url=urlparse(record["url"]);q=parse_qs(url.query)
    expected_path="/fapi/v1/markPriceKlines" if venue=="binance" else "/api/v5/market/history-mark-price-candles"
    expected_host="fapi.binance.com" if venue=="binance" else "www.okx.com"
    identity=q.get("symbol" if venue=="binance" else "instId")
    if url.hostname!=expected_host or url.path!=expected_path or identity!=[asset+"USDT" if venue=="binance" else asset+"-USDT-SWAP"]: raise ValueError("Wrong endpoint/product")
    expected_query=({"interval":"1h","startTime":str(START),"endTime":str(START+2*HOUR-1),"limit":"2"} if venue=="binance" else {"bar":"1H","after":str(START+2*HOUR),"before":str(START-1),"limit":"2"})
    if any(q.get(k)!=[v] for k,v in expected_query.items()): raise ValueError("Changed frozen query")
    data=parse(record,venue)
    if not isinstance(data,list) or len(data)!=2: raise ValueError("Missing/extra bars")
    times=[]
    for row in data:
        if not isinstance(row,list) or len(row)!=(12 if venue=="binance" else 6): raise ValueError("Wrong candle schema")
        ts=int(row[0]);times.append(ts)
        op,hi,lo,cl=map(positive,row[1:5])
        if not lo<=min(op,cl)<=max(op,cl)<=hi: raise ValueError("Invalid OHLC")
        if ts+HOUR>record["completedAt"]: raise ValueError("Future/unclosed bar")
        if venue=="binance" and int(row[6])!=ts+HOUR-1: raise ValueError("Invalid close time")
        if venue=="okx" and row[5]!="1": raise ValueError("Unconfirmed bar")
    if sorted(times)!=[START,START+HOUR]: raise ValueError("Missing/duplicate/off-grid/wrong-window bars")
    return {"bars":len(data),"openTimes":sorted(times),"accessPassed":True}
def main():
    out=ROOT/"funding-difference-access-results-2026-10-28.json"
    if out.exists(): raise RuntimeError("Refusing overwrite")
    source=ROOT/"funding-difference-access-probes-2026-10-28.json"
    p=json.loads(source.read_text(encoding="utf-8"))
    if p["assets"]!=ASSETS or p["ratesFetched"] is not False: raise ValueError("Changed frozen population/stage")
    b=parse(p["metadata"]["binance"],"binance")["symbols"];o=parse(p["metadata"]["okx"],"okx")
    if len({r["symbol"] for r in b})!=len(b) or len({r["instId"] for r in o})!=len(o): raise ValueError("Duplicate metadata identity")
    decisions=[]
    for asset in ASSETS:
        decision={"asset":asset,"series":{},"errors":[]}
        try: decision["units"]=units(next(r for r in b if r["symbol"]==asset+"USDT"),next(r for r in o if r["instId"]==asset+"-USDT-SWAP"),asset)
        except (ValueError,KeyError,StopIteration,TypeError) as exc:decision["errors"].append("units: "+str(exc))
        for venue in ["binance","okx"]:
            try:decision["series"][venue]=validate_bars(p["responses"][venue+":"+asset],venue,asset)
            except (ValueError,KeyError,TypeError,IndexError) as exc:decision["errors"].append(venue+": "+str(exc))
        decisions.append(decision)
    docs=ROOT/"funding-difference-access-sources-2026-10-28.json"
    archived=json.loads(docs.read_text(encoding="utf-8"))
    failed=[k for k,r in archived["responses"].items() if r.get("httpStatus")!=200 or not r.get("body")]
    paths=[source,docs,ROOT/"funding-difference-okx-api-reference-2026-10-28.json",
           ROOT/"funding-difference-web-source-notes-2026-10-28.json",
           Path(__file__),Path("scripts/funding-difference-access-test.py"),
           Path("scripts/collect-funding-difference-access.py"),Path("scripts/collect-funding-difference-reference.py"),
           Path("scripts/collect-okx-dated-qualification.py"),
           Path("docs/funding-difference-access-protocol-2026-10-28.md"),
           Path("docs/cross-venue-funding-product-protocol-2026-10-27.md"),
           ROOT/"cross-venue-funding-product-results-2026-10-27.json"]
    hashes={str(q).replace("\\","/"):hashlib.sha256(q.read_bytes()).hexdigest() for q in paths}
    result={"stage":"BOUNDED_MARK_ACCESS_ONLY","ratesFetched":False,"profitabilityEvaluated":False,
            "fullyQualifiedPairs":0,"decisions":decisions,"failedSourceDownloads":failed,
            "counts":{"metadataBinance":len(b),"metadataOkx":len(o),"probes":len(decisions),
                      "passingProbes":sum(not d["errors"] for d in decisions),
                      "passingSeries":sum(len(d["series"]) for d in decisions)},
            "fingerprints":hashes,"fingerprint":hashlib.sha256(json.dumps(hashes,sort_keys=True).encode()).hexdigest()}
    out.write_text(json.dumps(result,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
    print(json.dumps({k:result[k] for k in ["counts","failedSourceDownloads","fingerprint"]}))
if __name__=="__main__": main()
