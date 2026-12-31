"""Validate saved REST feasibility evidence; never computes cycle returns."""
import hashlib,importlib.util,json
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
s=importlib.util.spec_from_file_location("tri",Path(__file__).with_name("spot-triangle-qualification.py"))
m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
def sha(b):return hashlib.sha256(b).hexdigest()
def parsed(r):
    assert sha(r["body"].encode())==r["bodySha256"],"body hash"
    if r.get("error") or r.get("httpStatus")!=200:raise ValueError(r.get("error","HTTP failure"))
    d=json.loads(r["body"])
    if isinstance(d,dict) and "code" in d:raise ValueError("API error")
    return d
def main():
    path="artifacts/spot-triangle-input-2026-10-30.json"
    raw=json.loads((ROOT/path).read_text(encoding="utf-8"))
    assert sha((ROOT/"docs/spot-triangle-protocol-2026-10-30.md").read_bytes())==raw["protocolSha256"]
    result={"stage":"DATA_EXECUTION_QUALIFICATION_ONLY","metadataError":None,
        "topBookError":None,"depthDecisions":[],"qualifiedCandidates":0,"cycleReturnsComputed":False}
    graph=None
    try:
        meta=parsed(raw["metadata"]);graph=m.graph(meta);result["metadataSymbolCount"]=len(meta["symbols"])
        result.update(graph);assert graph["selectedAccessAssets"]==raw["selectionBeforeDepth"]
    except Exception as e:result["metadataError"]=str(e)
    try:
        books=parsed(raw["topBooks"])
        if not isinstance(books,list):raise ValueError("not a complete top-book list")
        by_symbol={};decisions=[]
        for row in books:
            symbol=row.get("symbol")
            if not isinstance(symbol,str) or not symbol or symbol in by_symbol:raise ValueError("duplicate/invalid book identity")
            by_symbol[symbol]=row
            try:m.top_book(row);error=None
            except Exception as e:error=str(e)
            decisions.append({"symbol":symbol,"schemaError":error,
                "eventTimestampFieldsPresent":[k for k in ("E","T","eventTime","time") if k in row],
                "sourceTimeSequenceQualified":False})
        result.update(topBookCount=len(books),topBookDecisions=decisions)
        if graph:
            result["cycleBookCoverage"]=[{"path":c["path"],"missingSymbols":[l["symbol"] for l in c["legs"] if l["symbol"] not in by_symbol],
                "executionEligible":False,"failure":"exchange event time/sequence not verified"} for c in graph["cycles"]]
    except Exception as e:result["topBookError"]=str(e)
    if graph:assert set(raw["depth"])==set(graph["depthSymbols"])
    for symbol,r in raw["depth"].items():
        d={"symbol":symbol,"httpStatus":r.get("httpStatus"),"error":None,
            "requestSpanMs":r["completedMs"]-r["startedMs"],"sourceTimeSequenceQualified":False}
        try:
            row=parsed(r);m.depth_book(row)
            d.update(fields=sorted(row),eventTimestampFieldsPresent=[k for k in ("E","T","eventTime","time") if k in row],
                schemaValid=True)
        except Exception as e:d.update(error=str(e),schemaValid=False)
        d["executionFailure"]="exchange event time/sequence not verified"
        result["depthDecisions"].append(d)
    result["freshnessDecision"]=m.freshness([],0,0,verified=False)
    files=[path,"docs/spot-triangle-protocol-2026-10-30.md",
        "scripts/spot-triangle-qualification.py","scripts/spot-triangle-test.py",
        "scripts/collect-spot-triangle.py","scripts/validate-spot-triangle.py",
        "artifacts/spot-triangle-sources-2026-10-30.json","artifacts/spot-triangle-production-2026-10-30.json"]
    manifest={p:sha((ROOT/p).read_bytes()) for p in sorted(files)}
    result.update(manifest=manifest,codeInputProtocolTestSha256=sha(json.dumps(manifest,sort_keys=True,separators=(",",":")).encode()))
    with (ROOT/"artifacts/spot-triangle-results-2026-10-30.json").open("x",encoding="utf-8") as f:json.dump(result,f,indent=2)
    print(json.dumps({k:result.get(k) for k in ("metadataSymbolCount","metadataError","topBookCount","topBookError","selectedAccessAssets","depthDecisions","codeInputProtocolTestSha256")}))
if __name__=="__main__":main()
