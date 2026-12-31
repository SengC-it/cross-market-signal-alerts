"""Metadata decisions only. A symbol match never certifies historical data or profitability."""
import json, hashlib
from pathlib import Path
from decimal import Decimal, InvalidOperation
from collections import Counter

PREFIX="cross-venue-funding-product"
INPUT=Path("artifacts/"+PREFIX+"-input-2026-10-27-1404.json")
BINANCE=Path("artifacts/cross-venue-binance-symbol-projection-2026-10-27-1404.json")
OUT=Path("artifacts/"+PREFIX+"-results-2026-10-27.json")
def positive(value):
    try:
        number=Decimal(str(value))
        return number.is_finite() and number>0
    except InvalidOperation:
        return False
def rows(response):
    if response.get("httpStatus")!=200: raise ValueError("Metadata HTTP failure")
    if hashlib.sha256(response["body"].encode()).hexdigest()!=response["bodySha256"]: raise ValueError("Body fingerprint mismatch")
    data=json.loads(response["body"])
    if data.get("code")!="0" or not isinstance(data.get("data"),list) or not data["data"]: raise ValueError("Invalid/empty metadata")
    return data["data"]
def binance_decision(row):
    reasons=[]
    if row.get("contractType")!="PERPETUAL" or row.get("status")!="TRADING": reasons.append("not_live_perpetual")
    if row.get("quoteAsset")!="USDT" or row.get("marginAsset")!="USDT": reasons.append("not_exact_usdt")
    base=row.get("baseAsset","")
    if not base or base[0].isdigit() or row.get("symbol")!=base+"USDT" or row.get("underlyingType")!="COIN": reasons.append("unverified_asset_or_scaled_identity")
    return {"symbol":row.get("symbol"),"base":base,"metadataMatchEligible":not reasons,"exclusions":reasons}
def okx_decision(row, bases):
    reasons=[]
    base=row.get("ctValCcy","")
    funding=(row.get("instType")=="SWAP" and row.get("ruleType")=="normal") or (row.get("instType")=="FUTURES" and row.get("ruleType")=="xperp")
    if not funding: reasons.append("not_normal_swap_or_funding_xperp")
    if row.get("state")!="live": reasons.append("not_live")
    if row.get("ctType")!="linear": reasons.append("not_linear_base_quantity")
    if row.get("settleCcy")!="USDT": reasons.append("settlement_not_exact_usdt")
    if not base or base[0].isdigit() or row.get("instFamily")!=base+"-USDT": reasons.append("unverified_asset_or_family")
    if not all(positive(row.get(k,"")) for k in ("ctVal","ctMult","lotSz","minSz")): reasons.append("invalid_contract_units")
    if base not in bases: reasons.append("no_matching_binance_base")
    return {"instId":row.get("instId"),"base":base,"settleCcy":row.get("settleCcy"),"fundingBearingType":funding,
            "ctVal":row.get("ctVal"),"ctMult":row.get("ctMult"),"lotSz":row.get("lotSz"),"minSz":row.get("minSz"),
            "metadataMatchEligible":not reasons,"exclusions":reasons}
def main():
    if OUT.exists(): raise RuntimeError("Refusing overwrite")
    source=json.loads(INPUT.read_text(encoding="utf-8"))
    if source.get("ratesFetched") is not False: raise ValueError("Unexpected rate sampling")
    projection=json.loads(BINANCE.read_text(encoding="utf-8"))
    fields=projection["fields"]
    if len(fields)!=len(set(fields)) or not projection["rows"]: raise ValueError("Invalid Binance projection")
    if any(len(r)!=len(fields) for r in projection["rows"]): raise ValueError("Truncated projection")
    b=[binance_decision(dict(zip(fields,r))) for r in projection["rows"]]
    bases={r["base"] for r in b if r["metadataMatchEligible"]}
    instruments=[r for kind in ("SWAP","FUTURES") for r in rows(source["okx"][kind])]
    if len({r["instId"] for r in instruments})!=len(instruments): raise ValueError("Duplicate product identity")
    o=[okx_decision(r,bases) for r in instruments]
    matches=[{"base":r["base"],"binanceSymbol":r["base"]+"USDT","okxInstId":r["instId"]} for r in o if r["metadataMatchEligible"]]
    counts={"binanceProducts":len(b),"binanceMetadataEligible":sum(r["metadataMatchEligible"] for r in b),
            "okxProducts":len(o),"metadataMatches":len(matches),"fullyQualifiedPairs":0,
            "okxExclusions":dict(Counter(reason for r in o for reason in r["exclusions"]))}
    paths=[INPUT,BINANCE,Path(__file__),Path("scripts/cross-venue-funding-product-test.py"),
           Path("scripts/collect-cross-venue-funding-products.py"),Path("scripts/collect-okx-dated-qualification.py"),
           Path("docs/cross-venue-funding-product-protocol-2026-10-27.md")]
    fingerprints={str(p).replace("\\","/"):hashlib.sha256(p.read_bytes()).hexdigest() for p in paths}
    result={"stage":"METADATA_MATCHES_ONLY_STOP_NOT_CLEARED","ratesFetched":False,"profitabilityEvaluated":False,
            "currentUniverseSurvivorshipCaveat":True,"binanceUpstreamFullResponseArchived":False,
            "counts":counts,"binance":b,"okx":o,"metadataMatches":matches,
            "unresolved":["Official Binance base-quantity conversion and cross-venue asset identity",
                          "Isolated wallet semantics and historical funding/mark identity/coverage",
                          "Actual applicable maintenance tiers and full floating equity path"],
            "fingerprints":fingerprints,"fingerprint":hashlib.sha256(json.dumps(fingerprints,sort_keys=True).encode()).hexdigest()}
    OUT.write_text(json.dumps(result,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
    print(json.dumps({"counts":counts,"fingerprint":result["fingerprint"]}))
if __name__=="__main__": main()
