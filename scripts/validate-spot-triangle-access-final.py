"""Reproduce metadata/sequence-access qualification; never calculates PnL."""
import hashlib,importlib.util,json
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
def sha(b):return hashlib.sha256(b).hexdigest()
def read(p):return json.loads((ROOT/p).read_text(encoding="utf-8"))
def main():
    source="artifacts/spot-triangle-access-final-input-2026-10-31.json"
    graphfile="artifacts/spot-triangle-access-final-graph-2026-10-31.json"
    streamfile="artifacts/spot-triangle-access-final-stream-2026-10-31.json"
    data,g,stream=read(source),read(graphfile),read(streamfile)
    rows=[dict(zip(data["fields"],r)) for r in data["records"]]
    assert len(rows)==data["returnedSymbolCount"] and rows
    assert all(r["status"]=="TRADING" for r in rows)
    s=importlib.util.spec_from_file_location("tri",ROOT/"scripts/spot-triangle-qualification.py")
    m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
    rebuilt=m.graph({"symbols":rows})
    for k in ("decisions","cycles","depthSymbols","selectedAccessAssets"):assert rebuilt[k]==g[k]
    assert g["selectedCycle"]==rebuilt["cycles"][0]
    assert stream["symbols"]==[l["symbol"] for l in g["selectedCycle"]["legs"]]
    for message in stream["messages"]:assert sha(message["raw"].encode())==message["sha256"]
    for rec in list(stream["snapshots"].values())+([stream["clock"]] if stream["clock"] else []):
        if "body" in rec:assert sha(rec["body"].encode())==rec["bodySha256"]
    # A transport-only failure supplies no initial snapshots or replay evidence.
    if stream["messages"] or stream["snapshots"]:raise ValueError("nonempty stream requires actual replay validation; not certified")
    assert not stream["bootstrapStarted"] and stream["errors"]
    files=[source,graphfile,streamfile,
        "docs/spot-triangle-access-final-protocol-2026-10-31.md",
        "docs/spot-triangle-protocol-2026-10-30.md",
        "docs/spot-triangle-sequence-protocol-2026-10-31.md",
        "scripts/spot-triangle-qualification.py","scripts/spot-triangle-test.py",
        "scripts/spot-triangle-sequence.py","scripts/spot-triangle-sequence-test.py",
        "scripts/probe-spot-triangle-sequence.mjs","scripts/validate-spot-triangle-access-final.py",
        "artifacts/spot-triangle-access-final-production-2026-10-31.json",
        "artifacts/spot-triangle-access-final-sources-2026-10-31.json"]
    manifest={p:sha((ROOT/p).read_bytes()) for p in sorted(files)}
    result={"stage":"IDENTITY_ACCESS_PASS_STREAM_TRANSPORT_BLOCKED",
        "metadataSymbolCount":len(rows),"eligibleIdentities":sum(r["eligibleIdentity"] for r in g["decisions"]),
        "orientedCycleCount":len(g["cycles"]),"selectedCycle":g["selectedCycle"],
        "scope":data["scope"],"streamMessageCount":0,"snapshotCount":0,
        "observedProbeElapsedMs":stream["elapsedMs"],"stopReason":stream["stopReason"],
        "sequenceQualified":False,"freshnessQualified":False,"economicQualifiedCandidates":0,
        "cycleReturnsComputed":False,"manifest":manifest,
        "codeInputProtocolTestSha256":sha(json.dumps(manifest,sort_keys=True,separators=(",",":")).encode())}
    with (ROOT/"artifacts/spot-triangle-access-final-results-2026-10-31.json").open("x",encoding="utf-8") as f:json.dump(result,f,indent=2)
    print(json.dumps({k:result[k] for k in ("stage","metadataSymbolCount","orientedCycleCount","codeInputProtocolTestSha256")}))
if __name__=="__main__":main()
