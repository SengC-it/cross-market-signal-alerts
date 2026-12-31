"""Metadata-only cross-venue funding product qualification. Never fetches rates."""
import json, importlib.util
from pathlib import Path
from datetime import datetime,timezone
spec=importlib.util.spec_from_file_location("okx_collect",Path(__file__).with_name("collect-okx-dated-qualification.py"))
api=importlib.util.module_from_spec(spec);spec.loader.exec_module(api)

def main():
    output=Path("artifacts/cross-venue-funding-product-input-2026-10-27-1404.json")
    if output.exists(): raise RuntimeError("Refusing overwrite")
    if not Path("docs/cross-venue-funding-product-protocol-2026-10-27.md").exists(): raise RuntimeError("Missing frozen protocol")
    prior=json.loads(Path("artifacts/okx-dated-data-input-2026-10-27.json").read_text(encoding="utf-8"))
    result={"classification":"METADATA_ONLY_NO_RATE_VALUES","createdAt":datetime.now(timezone.utc).isoformat(),
            "sourceSdkSnapshotsFromPriorInput":prior["sources"],
            "binanceProjectionFile":"artifacts/cross-venue-binance-symbol-projection-2026-10-27-1404.json",
            "okx":{},"sources":{}}
    for kind in ["SWAP","FUTURES"]:
        result["okx"][kind]=api.get("https://www.okx.com/api/v5/public/instruments?instType="+kind)
    for name,url in {
        "usdSettlement":"https://www.okx.com/en-gb/help/faq-on-usd-margined-futures-contracts",
        "xperp":"https://www.okx.com/en-us/help/x-perps-guide",
    }.items(): result["sources"][name]=api.get(url)
    result["ratesFetched"]=False
    output.write_text(json.dumps(result,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
    summary={kind:{"httpStatus":r.get("httpStatus"),"records":len(api.parsed(r) or []),"error":r.get("error")}
             for kind,r in result["okx"].items()}
    print(json.dumps({"okx":summary,"sources":{k:r.get("httpStatus") for k,r in result["sources"].items()},"ratesFetched":False}))
if __name__=="__main__":main()
