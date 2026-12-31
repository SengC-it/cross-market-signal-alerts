"""Fail-closed depth replay for future finite probes; no trading/PnL."""
from decimal import Decimal, InvalidOperation

def integer(v):
    if not isinstance(v,int) or isinstance(v,bool) or v<0:raise ValueError("invalid integer")
    return v

def value(v,allow_zero=False):
    try:d=Decimal(str(v))
    except InvalidOperation:raise ValueError("invalid decimal")
    if not d.is_finite() or d<0 or (not allow_zero and d==0):raise ValueError("invalid price/quantity")
    return d

def levels(rows,allow_zero=False):
    if not isinstance(rows,list):raise ValueError("invalid levels")
    out={}
    for row in rows:
        if not isinstance(row,list) or len(row)!=2:raise ValueError("level width")
        p,q=value(row[0]),value(row[1],allow_zero)
        if p in out:raise ValueError("duplicate price level")
        out[p]=q
    return out

def check_book(bids,asks):
    if not bids or not asks or max(bids)>=min(asks):raise ValueError("empty/crossed book")

def snapshot(symbol,raw):
    if not isinstance(symbol,str) or not symbol:raise ValueError("symbol")
    bids,asks=levels(raw["bids"]),levels(raw["asks"])
    if list(bids)!=sorted(bids,reverse=True) or list(asks)!=sorted(asks):raise ValueError("unordered snapshot")
    check_book(bids,asks)
    return {"symbol":symbol,"lastId":integer(raw["lastUpdateId"]),"eventTime":None,
        "bids":bids,"asks":asks,"applied":0,"invalid":False,"outsideSnapshotKnown":False}

def apply(state,event):
    if state["invalid"]:raise ValueError("previous invalidation; fresh bootstrap required")
    try:
        if event.get("e")!="depthUpdate" or event.get("s")!=state["symbol"]:raise ValueError("identity/type")
        first,last,stamp=(integer(event[k]) for k in ("U","u","E"))
        if first>last or stamp==0:raise ValueError("event range/time")
        bids,asks=levels(event["b"],True),levels(event["a"],True)
        if last<=state["lastId"]:return "obsolete"
        if first>state["lastId"]+1:raise ValueError("sequence gap")
        if state["eventTime"] is not None and stamp<state["eventTime"]:raise ValueError("regressing event clock")
        # Copy first: reject corrupted events without exposing partially applied liquidity.
        nb,na=state["bids"].copy(),state["asks"].copy()
        for book,changes in ((nb,bids),(na,asks)):
            for p,q in changes.items():
                if q==0:book.pop(p,None)
                else:book[p]=q
        check_book(nb,na)
        state.update(bids=nb,asks=na,lastId=last,eventTime=stamp,applied=state["applied"]+1)
        return "applied"
    except (ValueError,KeyError,TypeError):
        state["invalid"]=True
        raise
