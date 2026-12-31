"""One bounded unsigned REST probe; archives full responses, never orders."""
import hashlib,importlib.util,json,time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime,timezone
from pathlib import Path
from urllib.request import Request,urlopen
from urllib.error import HTTPError
from urllib.parse import urlencode,urlsplit
ROOT=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location("tri",Path(__file__).with_name("spot-triangle-qualification.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
OUT=ROOT/"artifacts/spot-triangle-input-2026-10-30.json"
def fetch(path):
    url="https://api.binance.com"+path
    r={"url":url,"startedAt":datetime.now(timezone.utc).isoformat(),"startedMs":time.time_ns()//1000000}
    body=b""
    try:
        with urlopen(Request(url,headers={"User-Agent":"cross-market-research/1.0"}),timeout=20) as h:
            r.update(httpStatus=h.status,finalUrl=h.url)
            if urlsplit(h.url).hostname!="api.binance.com":raise ValueError("unexpected host")
            body=h.read(16*1024*1024+1)
            if len(body)>16*1024*1024:raise ValueError("body cap; prefix retained")
    except HTTPError as e:
        r.update(httpStatus=e.code,error=str(e));body=e.read(16*1024*1024+1)
    except Exception as e:r["error"]=str(e)
    r.update(completedAt=datetime.now(timezone.utc).isoformat(),completedMs=time.time_ns()//1000000,
        body=body.decode("utf-8",errors="replace"),bodySha256=hashlib.sha256(body).hexdigest())
    return r
def parsed(r):
    if r.get("error") or r.get("httpStatus")!=200:raise ValueError("HTTP/request failure")
    d=json.loads(r["body"])
    if isinstance(d,dict) and "code" in d:raise ValueError("API error")
    return d
def main():
    protocol=ROOT/"docs/spot-triangle-protocol-2026-10-30.md"
    if OUT.exists() or not protocol.exists():raise ValueError("exists/protocol missing")
    with ThreadPoolExecutor(max_workers=2) as pool:
        rs=list(pool.map(fetch,["/api/v3/exchangeInfo","/api/v3/ticker/bookTicker"]))
    result={"protocolSha256":hashlib.sha256(protocol.read_bytes()).hexdigest(),"metadata":rs[0],"topBooks":rs[1],"depth":{}}
    try:
        g=m.graph(parsed(rs[0]));result["selectionBeforeDepth"]=g["selectedAccessAssets"]
        if len(g["depthSymbols"])>6:raise ValueError("probe cap")
        with ThreadPoolExecutor(max_workers=6) as pool:
            books=list(pool.map(fetch,["/api/v3/depth?"+urlencode({"symbol":s,"limit":20}) for s in g["depthSymbols"]]))
        result["depth"]=dict(zip(g["depthSymbols"],books))
    except Exception as e:result["metadataQualificationError"]=str(e)
    with OUT.open("x",encoding="utf-8") as f:json.dump(result,f,indent=2)
    print(json.dumps({"metadataHttp":rs[0].get("httpStatus"),"bookHttp":rs[1].get("httpStatus"),
        "depthSymbols":list(result["depth"]),"failure":result.get("metadataQualificationError")}))
if __name__=="__main__":main()
