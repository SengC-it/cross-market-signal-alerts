"""Adversarial graph/book/freshness checks, not investment performance."""
import copy,importlib.util
from pathlib import Path
s=importlib.util.spec_from_file_location("tri",Path(__file__).with_name("spot-triangle-qualification.py"))
m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
def rejects(fn):
    try:fn()
    except (ValueError,KeyError,TypeError):return
    raise AssertionError("invalid input accepted")
def symbol(name,base,quote,**kwargs):
    return {"symbol":name,"baseAsset":base,"quoteAsset":quote,"status":"TRADING",
        "isSpotTradingAllowed":True,"orderTypes":["MARKET"],**kwargs}
data={"symbols":[symbol("BTCUSDT","BTC","USDT"),symbol("ETHUSDT","ETH","USDT"),symbol("ETHBTC","ETH","BTC"),
    symbol("AAUSDT","AA","USDT"),symbol("AABTC","AA","BTC"),symbol("AAETH","AA","ETH"),
    symbol("BADUSDT","BAD","USDT",status="HALT")]}
g=m.graph(data)
assert len(g["cycles"])==6 # AA triangles plus deduplicated BTC/ETH triangle.
assert g["selectedAccessAssets"]=={"BTC":"AA","ETH":"AA"}
p=next(c for c in g["cycles"] if c["path"]==["USDT","AA","BTC","USDT"])
assert [x["side"] for x in p["legs"]]==["BUY","SELL","SELL"]
assert len({tuple(c["path"]) for c in g["cycles"]})==len(g["cycles"])
assert not g["decisions"][-1]["eligibleIdentity"]
d=copy.deepcopy(data);d["symbols"].append(copy.deepcopy(d["symbols"][0]));rejects(lambda:m.graph(d))
d=copy.deepcopy(data);d["symbols"].append(symbol("ALIAS","BTC","USDT"));rejects(lambda:m.graph(d))
rejects(lambda:m.graph({"symbols":{}}))
book={"bidPrice":"1","bidQty":"3","askPrice":"2","askQty":"4"}
assert m.top_book(book)
for k,v in (("bidPrice","NaN"),("bidQty","0"),("askPrice","1"),("askQty","Infinity")):
    b={**book,k:v};rejects(lambda:m.top_book(b))
depth={"lastUpdateId":1,"bids":[["1","2"],["0.9","3"]],"asks":[["2","3"],["3","4"]]}
assert m.depth_book(depth)
for b in ({**depth,"bids":[["1","2"],["1","3"]]}, {**depth,"asks":[]},
          {**depth,"lastUpdateId":"now"}, {**depth,"asks":[["0.8","2"]]}):
    rejects(lambda:m.depth_book(b))
assert m.freshness([9500,9600,9700],10000,500,True)[0]
for ts,now,span,verified in (([9500],10000,1,False),([],10000,1,True),
    ([8999],10000,1,True),([10001],10000,1,True),([9400,9700],10000,1,True),
    ([9500],10000,1001,True),([True],10000,1,True)):
    assert not m.freshness(ts,now,span,verified)[0]
assert not m.freshness([None],10000,1,False)[0] # no receipt/update-id timestamp fallback
print("PASS: deterministic/deduplicated graph, eligibility, reverse conversion, malformed books, no timestamp fallback, age/skew/span/future gates")
