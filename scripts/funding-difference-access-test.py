"""Adversarial access and quantity checks, no implementation-mirroring return tests."""
import importlib.util,json,hashlib,copy
from pathlib import Path
from decimal import Decimal
spec=importlib.util.spec_from_file_location("access",Path(__file__).with_name("validate-funding-difference-access.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
def rejects(fn):
    try:fn()
    except (ValueError,KeyError,TypeError):return
    raise AssertionError("Invalid input accepted")
assert m.common_quantum(["0.003","0.002"])==Decimal("0.006")
assert m.common_quantum(["0.001","0.01"])==Decimal("0.01")
for bad in ["NaN","Infinity","-1","0",""]:rejects(lambda:m.common_quantum([bad]))
p=json.loads(Path("artifacts/funding-difference-access-probes-2026-10-28.json").read_text(encoding="utf-8"))
for venue in ["binance","okx"]:
    sample=p["responses"][venue+":BTC"]
    assert m.validate_bars(sample,venue,"BTC")["bars"]==2
    rejects(lambda:m.validate_bars(sample,venue,"ETH"))
    for mutation in ["duplicate","nan","ohlc","short","unclosed","wrongwindow"]:
        r=copy.deepcopy(sample);obj=json.loads(r["body"]);data=obj if venue=="binance" else obj["data"]
        if mutation=="duplicate":data[1]=data[0]
        if mutation=="nan":data[0][1]="NaN"
        if mutation=="ohlc":data[0][2]="0.01"
        if mutation=="short":data.pop()
        if mutation=="unclosed":
            if venue=="okx":data[0][5]="0"
            else:data[0][6]=0
        if mutation=="wrongwindow":data[0][0]=m.START-3600000
        r["body"]=json.dumps(obj);r["bodySha256"]=hashlib.sha256(r["body"].encode()).hexdigest()
        rejects(lambda:m.validate_bars(r,venue,"BTC"))
    rejects(lambda:m.validate_bars({**sample,"httpStatus":403},venue,"BTC"))
    rejects(lambda:m.validate_bars({**sample,"bodySha256":"wrong"},venue,"BTC"))
    rejects(lambda:m.validate_bars({**sample,"completedAt":0},venue,"BTC"))
    rejects(lambda:m.validate_bars({**sample,"url":sample["url"].replace("limit=2","limit=3")},venue,"BTC"))
b=json.loads(p["metadata"]["binance"]["body"])["symbols"];o=json.loads(p["metadata"]["okx"]["body"])["data"]
bb=next(r for r in b if r["symbol"]=="BTCUSDT");oo=next(r for r in o if r["instId"]=="BTC-USDT-SWAP")
assert m.units(bb,oo,"BTC")["equalBaseQuantum"]=="0.001"
rejects(lambda:m.units(bb,{**oo,"settleCcy":"USD"},"BTC"))
rejects(lambda:m.units(bb,{**oo,"ctMult":"Infinity"},"BTC"))
rejects(lambda:m.units({**bb,"onboardDate":m.START+1},oo,"BTC"))
print("PASS exact quantity grids; wrong identity/settlement/late listing; duplicate/short/nonfinite/OHLC/unclosed/window/error/hash bars")
