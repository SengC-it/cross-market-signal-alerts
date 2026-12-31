"""Frozen public access probes, no funding values or profitability."""
import json,importlib.util,sys
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime,timezone
from urllib.parse import urlencode
spec=importlib.util.spec_from_file_location("public_get",Path(__file__).with_name("collect-okx-dated-qualification.py"))
api=importlib.util.module_from_spec(spec);spec.loader.exec_module(api)
ASSETS=["BTC","ETH","A","AAVE","ACH"]
ROOT=Path("artifacts")
START=int(datetime(2026,8,1,tzinfo=timezone.utc).timestamp()*1000)
HOUR=3600000
SOURCES={
 "binanceMarket":"https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/rest-api/market-data",
 "binanceUnits":"https://www.binance.com/en-AE/support/faq/detail/360033161972",
 "okxMarketSdk":"https://raw.githubusercontent.com/okxapi/python-okx/master/okx/MarketData.py",
 "okxPublicSdk":"https://raw.githubusercontent.com/okxapi/python-okx/master/okx/PublicData.py",
 "okxConstants":"https://raw.githubusercontent.com/okxapi/python-okx/master/okx/consts.py",
 "okxFunding":"https://www.okx.com/en-sg/help/perps-funding-fee-mechanism",
 "okxFees":"https://www.okx.com/en-ae/help/trading-fee-rules-faq",
 "binanceVaulta":"https://www.binance.com/en/support/announcement/detail/099cc488ede44c64b51a454410c49d4e",
 "okxVaulta":"https://www.okx.com/en-us/help/okx-completed-eos-token-migration",
 "okxMode":"https://www.okx.com/docs-v5/trick_en/"
}
def collect(requests):
    with ThreadPoolExecutor(max_workers=3) as pool:
        results=list(pool.map(api.get,[url for _,url in requests]))
    return dict(zip([name for name,_ in requests],results))
def save(path,result):
    if path.exists(): raise RuntimeError("Refusing overwrite")
    path.write_text(json.dumps(result,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
def main():
    if not Path("docs/funding-difference-access-protocol-2026-10-28.md").exists(): raise RuntimeError("No protocol")
    phase=sys.argv[1]
    out=ROOT/("funding-difference-access-"+phase+"-2026-10-28.json")
    if out.exists(): raise RuntimeError("Refusing overwrite")
    result={"phase":phase,"createdAt":datetime.now(timezone.utc).isoformat(),"assets":ASSETS,"ratesFetched":False}
    if phase=="sources":
        result["responses"]=collect(list(SOURCES.items()))
    elif phase=="probes":
        if not (ROOT/"funding-difference-access-sources-2026-10-28.json").exists(): raise RuntimeError("No archived sources")
        result["metadata"]=collect([
          ("binance","https://fapi.binance.com/fapi/v1/exchangeInfo"),
          ("okx","https://www.okx.com/api/v5/public/instruments?instType=SWAP")])
        requests=[]
        for asset in ASSETS:
            requests.append(("binance:"+asset,"https://fapi.binance.com/fapi/v1/markPriceKlines?"+urlencode({
                "symbol":asset+"USDT","interval":"1h","startTime":START,"endTime":START+2*HOUR-1,"limit":2})))
            requests.append(("okx:"+asset,"https://www.okx.com/api/v5/market/history-mark-price-candles?"+urlencode({
                "instId":asset+"-USDT-SWAP","bar":"1H","after":START+2*HOUR,"before":START-1,"limit":2})))
        result["startInclusive"]=START;result["endExclusive"]=START+2*HOUR
        result["responses"]=collect(requests)
    else: raise ValueError("Unknown fixed phase")
    save(out,result)
    print(json.dumps({"phase":phase,"responses":{k:{"httpStatus":v.get("httpStatus"),"bytes":len(v.get("body","")),"error":v.get("error")} for k,v in result["responses"].items()}}))
if __name__=="__main__": main()
