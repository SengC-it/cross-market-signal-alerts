"""Public unsigned data only; no quotes, account state, orders, or returns."""
import json, time, hashlib, math, urllib.request, urllib.error, urllib.parse
from pathlib import Path
from datetime import datetime, timezone

OUT = Path("artifacts/okx-dated-data-input-2026-10-27.json")
PUBLIC = "/api/v5/public/"
SOURCES = {
    "sdk": "https://raw.githubusercontent.com/okxapi/python-okx/master/okx/PublicData.py",
    "constants": "https://raw.githubusercontent.com/okxapi/python-okx/master/okx/consts.py",
}
def get(url):
    record = {"url": url, "startedAt": int(time.time()*1000)}
    try:
        request = urllib.request.Request(url, headers={"User-Agent": "cross-market-research/1.0", "Accept": "application/json,text/plain"})
        with urllib.request.urlopen(request, timeout=20) as response:
            record["httpStatus"] = response.status
            record["body"] = response.read().decode("utf-8")
    except urllib.error.HTTPError as exc:
        record["httpStatus"] = exc.code
        record["body"] = exc.read().decode("utf-8", errors="replace")
        record["error"] = str(exc)
    except Exception as exc:
        record["error"] = type(exc).__name__ + ": " + str(exc)
    record["completedAt"] = int(time.time()*1000)
    if "body" in record:
        record["bodySha256"] = hashlib.sha256(record["body"].encode()).hexdigest()
    return record

def parsed(record):
    if record.get("httpStatus") != 200:
        return None
    try:
        data = json.loads(record["body"])
        return data["data"] if data.get("code") == "0" and isinstance(data.get("data"), list) else None
    except (ValueError, KeyError):
        return None

def select_universe(futures, spots, observed_at):
    active = {s.get("instId"): s for s in spots if s.get("state") == "live" and s.get("instType") == "SPOT"}
    records=[]
    for instrument in futures:
        coin=instrument.get("settleCcy")
        family=instrument.get("instFamily")
        match=active.get(str(coin)+"-USDT")
        reasons=[]
        if instrument.get("state")!="live": reasons.append("not_live")
        if instrument.get("instType")!="FUTURES" or instrument.get("ctType")!="inverse": reasons.append("not_inverse_dated")
        if instrument.get("ctValCcy")!="USD" or family!=str(coin)+"-USD": reasons.append("ambiguous_units")
        if not match or match.get("baseCcy")!=coin or match.get("quoteCcy")!="USDT": reasons.append("no_live_matching_spot")
        try:
            if int(instrument.get("expTime",""))<=observed_at: reasons.append("expired")
            if not all(math.isfinite(float(instrument.get(k,""))) and float(instrument[k])>0 for k in ["ctVal","ctMult"]): reasons.append("invalid_contract_face")
        except (TypeError,ValueError): reasons.append("invalid_units_or_expiry")
        records.append({"instId":instrument.get("instId"),"instFamily":family,"eligible":not reasons,"exclusions":reasons})
    return records

def main():
    if OUT.exists(): raise RuntimeError("Refusing overwrite")
    if not Path("docs/okx-dated-data-qualification-protocol-2026-10-27.md").exists(): raise RuntimeError("Missing frozen protocol")
    result={"classification":"DATA_QUALIFICATION_ONLY","createdAt":datetime.now(timezone.utc).isoformat(),
            "sources":{},"metadata":{},"families":{}}
    for name,url in SOURCES.items(): result["sources"][name]=get(url)
    constants=result["sources"]["constants"].get("body","")
    required=["/api/v5/public/instruments","/api/v5/public/position-tiers","/api/v5/public/delivery-exercise-history"]
    if not all(path in constants for path in required): raise RuntimeError("SDK paths not verified")
    for kind in ["FUTURES","SPOT"]:
        result["metadata"][kind]=get("https://www.okx.com"+PUBLIC+"instruments?instType="+kind)
    now=int(time.time()*1000)
    futures=parsed(result["metadata"]["FUTURES"])
    spots=parsed(result["metadata"]["SPOT"])
    result["metadataComplete"]=futures is not None and spots is not None
    result["universe"]=select_universe(futures,spots,now) if result["metadataComplete"] else []
    families=sorted({i["instFamily"] for i in result["universe"] if i["eligible"]})
    for family in families:
        query=urllib.parse.urlencode({"instType":"FUTURES","instFamily":family})
        result["families"][family]={
            "tiers":get("https://www.okx.com"+PUBLIC+"position-tiers?"+query+"&tdMode=isolated"),
            "delivery":get("https://www.okx.com"+PUBLIC+"delivery-exercise-history?"+query+"&limit=100")}
    result["observedAt"]=now
    result["economicScreenPerformed"]=False
    OUT.write_text(json.dumps(result,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
    print(json.dumps({"metadataComplete":result["metadataComplete"],"metadataRecords":{k:len(parsed(v) or []) for k,v in result["metadata"].items()},
        "eligibleContracts":sum(i["eligible"] for i in result["universe"]),"families":families,
        "responses":{family:{k:{"status":r.get("httpStatus"),"error":r.get("error"),"rows":len(parsed(r) or [])} for k,r in records.items()} for family,records in result["families"].items()},
        "output":str(OUT)}))
if __name__=="__main__": main()
