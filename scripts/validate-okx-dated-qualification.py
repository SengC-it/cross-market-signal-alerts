"""Reproduce public-data qualification; no PnL or trading."""
import json, hashlib, importlib.util, calendar
from pathlib import Path
from decimal import Decimal, InvalidOperation
from datetime import datetime, timezone
from urllib.parse import urlparse, parse_qs
spec=importlib.util.spec_from_file_location("okx_collect",Path(__file__).with_name("collect-okx-dated-qualification.py"))
collect=importlib.util.module_from_spec(spec); spec.loader.exec_module(collect)

def numeric(value):
    number=Decimal(str(value))
    if not number.is_finite(): raise ValueError("nonfinite")
    return number

def tiers(record,family,step):
    rows=collect.parsed(record)
    errors=[]
    query=parse_qs(urlparse(record["url"]).query)
    if query.get("instFamily")!=[family] or query.get("tdMode")!=["isolated"] or query.get("instType")!=["FUTURES"]: errors.append("wrong_request")
    if not rows: return {"schemaPassed":False,"rows":0,"errors":errors+["api_or_empty_data"]}
    previous=None
    for index,row in enumerate(rows):
        try:
            lo,hi,mmr,imr,lever=[numeric(row[k]) for k in ["minSz","maxSz","mmr","imr","maxLever"]]
            if row["instFamily"]!=family or int(row["tier"])!=index+1: errors.append("family_or_tier_order")
            if not 0<mmr<=imr<=1 or lever<=0 or hi<=lo or lo<0: errors.append("invalid_rates_or_bounds")
            if lo%step or hi%step: errors.append("off_quantity_grid")
            if (previous is None and lo!=0) or (previous is not None and lo!=previous+step): errors.append("gap_or_overlap_on_contract_grid")
            previous=hi
        except (KeyError,TypeError,ValueError,InvalidOperation): errors.append("invalid_row")
    return {"schemaPassed":not errors,"rows":len(rows),"errors":sorted(set(errors)),
            "quantityStepContracts":str(step),"firstTier":rows[0],"currentPublicSnapshotOnly":True,
            "historicalOrAccountSpecificVerified":False}

def deliveries(record,family,observed_at):
    rows=collect.parsed(record)
    if not rows: return {"schemaPassed":False,"deliveries":[],"errors":["api_or_empty_data"]}
    entries=[]; errors=[]; seen=set()
    for row in rows:
        try:
            ts=int(row["ts"]); dt=datetime.fromtimestamp(ts/1000,timezone.utc)
            if not 0<ts<=observed_at or not isinstance(row["details"],list) or not row["details"]: raise ValueError()
            for detail in row["details"]:
                identifier=detail["insId"]; price=numeric(detail["px"])
                if detail["type"]!="delivery" or price<=0 or identifier in seen: raise ValueError()
                if identifier!=family+"-"+dt.strftime("%y%m%d"): raise ValueError()
                seen.add(identifier)
                last=calendar.monthrange(dt.year,dt.month)[1]
                last_friday=last-(datetime(dt.year,dt.month,last).weekday()-4)%7
                entries.append({"instId":identifier,"timestamp":ts,"price":str(price),
                    "quarterEndDateMatch":dt.month in [3,6,9,12] and dt.day==last_friday,
                    "historicalQuarterlyDesignationVerified":False})
        except (KeyError,TypeError,ValueError,InvalidOperation,OverflowError,OSError): errors.append("invalid_or_duplicate_delivery")
    return {"schemaPassed":not errors,"deliveries":entries,"errors":errors,
            "requiredJuneAndSeptemberPresent":all(any(e["instId"]==family+"-"+suffix for e in entries) for suffix in ["260626","260925"]),
            "historicalQuarterlyDesignationVerified":False}

def main():
    source=Path("artifacts/okx-dated-data-input-2026-10-27.json")
    raw=json.loads(source.read_text(encoding="utf-8"))
    futures=collect.parsed(raw["metadata"]["FUTURES"]); spots=collect.parsed(raw["metadata"]["SPOT"])
    if futures is None or spots is None: raise RuntimeError("Metadata incomplete, not empty universe")
    universe=collect.select_universe(futures,spots,raw["observedAt"])
    if universe!=raw["universe"]: raise RuntimeError("Universe mismatch")
    eligible=[x for x in universe if x["eligible"]]
    families={}
    for family,records in raw["families"].items():
        instruments=[i for i in futures if any(e["instId"]==i["instId"] for e in eligible) and i["instFamily"]==family]
        steps={numeric(i["lotSz"]) for i in instruments}
        if len(steps)!=1 or next(iter(steps))<=0: raise RuntimeError("Ambiguous family lot grid")
        families[family]={"instruments":[i["instId"] for i in instruments],
            "tiers":tiers(records["tiers"],family,next(iter(steps))),
            "delivery":deliveries(records["delivery"],family,raw["observedAt"]),
            "dailySettlementFlag":all(i.get("futureSettlement") is True for i in instruments)}
    paths=[source,Path("docs/okx-dated-data-qualification-protocol-2026-10-27.md"),Path(__file__),
           Path("scripts/collect-okx-dated-qualification.py"),Path("scripts/okx-dated-qualification-test.py")]
    hashes={p.as_posix():hashlib.sha256(p.read_bytes()).hexdigest() for p in paths}
    result={"classification":"DATA_QUALIFICATION_ONLY","metadataCounts":{"FUTURES":len(futures),"SPOT":len(spots)},
        "universe":universe,"eligibleContracts":len(eligible),"families":families,
        "economicScreenPerformed":False,"productionEligible":False,
        "blockers":["June quarterly outside documented three-month delivery retention; two-vintage gate unmet",
                    "Only two inverse families currently available; five-asset stability evidence absent",
                    "Current default isolated tiers do not certify historical/account-specific margin",
                    "Historical product designation, full holding history, USD/USDT conversion and fees unqualified",
                    "Venue settlement/collateral mode must be modeled explicitly"],
        "hashes":hashes,"fingerprint":hashlib.sha256(json.dumps(hashes,sort_keys=True).encode()).hexdigest()}
    output=Path("artifacts/okx-dated-data-results-2026-10-27.json")
    output.write_text(json.dumps(result,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
    print(json.dumps({"eligibleContracts":len(eligible),"fingerprint":result["fingerprint"],
        "families":{f:{"tiersSchemaPassed":v["tiers"]["schemaPassed"],"tiers":v["tiers"]["rows"],
            "deliverySchemaPassed":v["delivery"]["schemaPassed"],"deliveries":len(v["delivery"]["deliveries"]),
            "twoRequiredVintages":v["delivery"]["requiredJuneAndSeptemberPresent"]} for f,v in families.items()}}))
if __name__=="__main__": main()
