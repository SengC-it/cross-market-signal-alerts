"""Adversarial identity and metadata error checks; no economic results."""
import importlib.util,json,hashlib
from pathlib import Path
spec=importlib.util.spec_from_file_location("qualification",Path(__file__).with_name("validate-cross-venue-funding-products.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
r={"instId":"BTC-USDT-SWAP","instFamily":"BTC-USDT","ctValCcy":"BTC","ctType":"linear",
   "instType":"SWAP","ruleType":"normal","state":"live","settleCcy":"USDT","ctVal":"0.01","ctMult":"1","lotSz":"0.01","minSz":"0.01"}
assert m.okx_decision(r,{"BTC"})["metadataMatchEligible"]
for token in ["USD","USDC","USDG",""]:
    assert "settlement_not_exact_usdt" in m.okx_decision({**r,"settleCcy":token},{"BTC"})["exclusions"]
assert m.okx_decision({**r,"instType":"FUTURES","ruleType":"xperp"},{"BTC"})["fundingBearingType"]
assert not m.okx_decision({**r,"instType":"FUTURES"},{"BTC"})["fundingBearingType"]
for bad in ["NaN","Infinity","0","-1",""]:
    assert "invalid_contract_units" in m.okx_decision({**r,"ctMult":bad},{"BTC"})["exclusions"]
assert not m.okx_decision(r,set())["metadataMatchEligible"]
assert not m.okx_decision({**r,"ctValCcy":"1000BTC"},{"1000BTC"})["metadataMatchEligible"]
b={"symbol":"BTCUSDT","baseAsset":"BTC","quoteAsset":"USDT","marginAsset":"USDT","underlyingType":"COIN","contractType":"PERPETUAL","status":"TRADING"}
assert m.binance_decision(b)["metadataMatchEligible"]
assert not m.binance_decision({**b,"baseAsset":"1000BTC","symbol":"1000BTCUSDT"})["metadataMatchEligible"]
for body,status in [('{"code":"0","data":[]}',200),('{"code":"1","data":[{}]}',200),('HTML',200),('{"code":"0","data":[{}]}',403)]:
    try: m.rows({"httpStatus":status,"body":body,"bodySha256":hashlib.sha256(body.encode()).hexdigest()})
    except (ValueError,KeyError): pass
    else: raise AssertionError("Invalid response accepted")
try: m.rows({"httpStatus":200,"body":"{}","bodySha256":"wrong"})
except ValueError: pass
else: raise AssertionError("Corrupted body accepted")
print("PASS: exact settlement; funding type; finite units/scaled identity; malformed/error/empty/hash data")
