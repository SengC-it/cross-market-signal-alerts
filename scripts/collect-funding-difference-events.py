"""Fixed five-product actual funding history archival; no rates summed or returns tested."""
import importlib.util,json
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urlencode
spec=importlib.util.spec_from_file_location("public_get",Path(__file__).with_name("collect-okx-dated-qualification.py"))
api=importlib.util.module_from_spec(spec);spec.loader.exec_module(api)
ASSETS=["BTC","ETH","A","AAVE","ACH"]
START=1785542400000;END=1792800000000;EDGE=28800000
def capture(asset):
    pages=[];cursor=END+EDGE;error=None
    for _ in range(8):
        response=api.get("https://www.okx.com/api/v5/public/funding-rate-history?"+urlencode({
            "instId":asset+"-USDT-SWAP","after":cursor,"before":START-EDGE-1,"limit":400}))
        pages.append(response)
        data=api.parsed(response)
        if data is None:error="HTTP/API/malformed response";break
        if not data:break
        try: earliest=min(int(r["fundingTime"]) for r in data)
        except (ValueError,TypeError,KeyError):error="Invalid event timestamp";break
        if earliest>=cursor:error="Nonadvancing page";break
        cursor=earliest
        if len(data)<400:break
    else:error="Fixed page budget exhausted"
    return asset,{"pages":pages,"error":error}
def main():
    out=Path("artifacts/funding-difference-okx-events-2026-10-28-1408.json")
    if out.exists():raise RuntimeError("Refusing overwrite")
    if not Path("docs/funding-difference-events-protocol-2026-10-28.md").exists() or not Path("artifacts/funding-difference-product-audit-2026-10-28-1408.json").exists():raise RuntimeError("Missing pre-data protocol/audit")
    with ThreadPoolExecutor(max_workers=3) as pool:results=dict(pool.map(capture,ASSETS))
    result={"stage":"RAW_ACTUAL_EVENT_ARCHIVE_NO_ECONOMICS","assets":ASSETS,"startInclusive":START,"endExclusive":END,"edgeMs":EDGE,"results":results}
    out.write_text(json.dumps(result,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
    print(json.dumps({a:{"pages":len(r["pages"]),"rows":sum(len(api.parsed(p) or []) for p in r["pages"]),"error":r["error"]} for a,r in results.items()}))
if __name__=="__main__":main()
