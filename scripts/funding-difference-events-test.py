"""Actual vs forecast, missing events, timestamp jitter and capital conservation."""
import importlib.util,copy,json
from pathlib import Path
from decimal import Decimal
spec=importlib.util.spec_from_file_location("events",Path(__file__).with_name("validate-funding-difference-events.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
def rejects(fn):
    try:fn()
    except (ValueError,KeyError,TypeError):return
    raise AssertionError("Invalid input accepted")
assert m.actual_rate({"fundingRate":"99","realizedRate":"0"},"okx")==0
rejects(lambda:m.actual_rate({"fundingRate":"0.1"},"okx"))
for value in ["NaN","Infinity",""]:
    rejects(lambda:m.actual_rate({"realizedRate":value},"okx"))
assert m.event_cash("2","100","0.01")==-2
assert m.event_cash("-2","100","0.01")==2
assert m.event_cash("2","100","-0.01")==2
for v in ("binance","okx"):
    for c in ("-50","10","-120"):
        for target in ("available","posted"):
            a,p=m.post_funding("40","60",c,v,target)
            assert a+p==Decimal("100")+Decimal(c)
assert m.post_funding("40","60","-50","binance","available")==(0,50)
assert m.post_funding("40","60","-50","okx","available")==(40,10)
assert m.post_funding("40","60","10","binance","available")==(50,60)
assert m.post_funding("40","60","10","binance","posted")==(40,70)
a,p=m.post_funding("40","60","-120","okx","posted");assert p<0 and a+p==-20
rows=[{"symbol":"BTCUSDT","fundingTime":t,"fundingRate":"0","markPrice":"1","rateType":"Regular"} for t in [m.START-m.EDGE,m.START,m.END]]
r=m.check(rows,"binance","BTC");assert r["historicalScheduleCertified"] is False and r["coverageCertified"] is False
rejects(lambda:m.check(rows+rows[:1],"binance","BTC"))
rejects(lambda:m.check([{**rows[0],"symbol":"ETHUSDT"}]+rows[1:],"binance","BTC"))
rejects(lambda:m.check([{**rows[0],"markPrice":"0"}]+rows[1:],"binance","BTC"))
jitter=[{**rows[0],"fundingTime":m.START},{**rows[1],"fundingTime":m.START+m.EDGE+1}]
assert not m.check(jitter,"binance","BTC")["strict8hDiagnosticPassed"]
rejects(lambda:m.check([],"binance","BTC"))
print("PASS actual-only/no fallback; signed cashflows; two-wallet conservation and insolvency; missing/duplicate/identity/mark; 1ms gap not silently relaxed")
