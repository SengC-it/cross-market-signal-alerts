"""Deterministic spot conversion graph and fail-closed data checks; no PnL."""
from decimal import Decimal, InvalidOperation

def number(value):
    try: n=Decimal(str(value))
    except InvalidOperation: raise ValueError("invalid number")
    if not n.is_finite() or n<=0: raise ValueError("nonpositive/nonfinite")
    return n

def graph(metadata):
    if not isinstance(metadata,dict) or not isinstance(metadata.get("symbols"),list):
        raise ValueError("metadata schema")
    edges={};decisions=[];seen=set()
    for s in metadata["symbols"]:
        symbol=s["symbol"]
        if symbol in seen: raise ValueError("duplicate metadata symbol")
        seen.add(symbol)
        reasons=[]
        for ok,reason in ((s.get("status")=="TRADING","not TRADING"),
            (s.get("isSpotTradingAllowed") is True,"spot not allowed"),
            ("MARKET" in s.get("orderTypes",[]),"no MARKET"),
            (bool(s.get("baseAsset")) and bool(s.get("quoteAsset")) and s.get("baseAsset")!=s.get("quoteAsset"),"bad asset identity")):
            if not ok:reasons.append(reason)
        decisions.append({"symbol":symbol,"eligibleIdentity":not reasons,"reasons":reasons})
        if reasons:continue
        b,q=s["baseAsset"],s["quoteAsset"]
        for pair,side in (((b,q),"SELL"),((q,b),"BUY")):
            if pair in edges:raise ValueError("ambiguous conversion pair")
            edges[pair]={"symbol":symbol,"side":side}
    assets=sorted({a for e in edges for a in e})
    cycles={};probes={"BTCUSDT","ETHUSDT"};selected={}
    for hub in ("BTC","ETH"):
        possible=[]
        for x in assets:
            if x in ("USDT",hub):continue
            path=("USDT",x,hub,"USDT")
            if not all((a,b) in edges for a,b in zip(path,path[1:])):continue
            possible.append(x)
            for p in (path,("USDT",hub,x,"USDT")):
                cycles[p]={"path":list(p),"legs":[edges[a,b] for a,b in zip(p,p[1:])]}
        selected[hub]=possible[0] if possible else None
        if possible:
            p=("USDT",possible[0],hub,"USDT")
            probes.update(edges[a,b]["symbol"] for a,b in zip(p,p[1:]))
    # Probe anchors must exist; a missing anchor is a retained qualification failure.
    return {"decisions":decisions,"cycles":[cycles[k] for k in sorted(cycles)],
        "depthSymbols":sorted(probes),"selectedAccessAssets":selected}

def top_book(row):
    values=[number(row[k]) for k in ("bidPrice","bidQty","askPrice","askQty")]
    if values[0]>=values[2]:raise ValueError("locked/crossed top book")
    return True

def depth_book(row):
    if not isinstance(row.get("lastUpdateId"),int) or row["lastUpdateId"]<0:raise ValueError("update id")
    for side,reverse in (("bids",True),("asks",False)):
        rows=row.get(side)
        if not isinstance(rows,list) or not rows:raise ValueError("empty depth")
        prices=[]
        for pair in rows:
            if len(pair)!=2:raise ValueError("depth width")
            prices.append(number(pair[0]));number(pair[1])
        if len(set(prices))!=len(prices) or prices!=sorted(prices,reverse=reverse):
            raise ValueError("unordered/duplicate depth")
    if number(row["bids"][0][0])>=number(row["asks"][0][0]):raise ValueError("crossed depth")
    return True

def freshness(event_times,now_ms,span_ms,verified=False):
    if not verified:return False,"exchange event time/sequence not verified"
    if not event_times or any(not isinstance(t,int) or isinstance(t,bool) for t in event_times):
        return False,"missing/invalid exchange event time"
    if span_ms<0 or span_ms>1000:return False,"retrieval span"
    if any(t>now_ms or now_ms-t>1000 for t in event_times):return False,"stale/future event"
    if max(event_times)-min(event_times)>250:return False,"cross-leg skew"
    return True,None
