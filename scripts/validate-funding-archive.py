"""Reproduce archive schema/breadth findings without calculating funding or returns."""
import csv, hashlib, importlib.util, io, json, zipfile
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
SOURCE="artifacts/funding-difference-archive-2026-10-29.json"
OUTPUT=ROOT/"artifacts/funding-difference-archive-results-2026-10-29.json"
def sha(data): return hashlib.sha256(data).hexdigest()
def main():
    if OUTPUT.exists(): raise ValueError("result exists")
    raw=json.loads((ROOT/SOURCE).read_text(encoding="utf-8"))
    protocol=ROOT/"docs/funding-difference-archive-protocol-2026-10-29.md"
    assert sha(protocol.read_bytes())==raw["protocolSha256"]
    assert len(raw["probes"])==6
    decisions=[]; files=[SOURCE,protocol.relative_to(ROOT).as_posix(),
        "scripts/qualify-funding-archive.py","scripts/funding-archive-test.py",
        "scripts/validate-funding-archive.py",
        "artifacts/funding-difference-archive-source-notes-2026-10-29.json",
        "artifacts/funding-difference-archive-production-2026-10-29.json",
        "artifacts/funding-difference-okx-api-reference-2026-10-28.json",
        "artifacts/funding-difference-events-results-2026-10-28-1408.json"]
    for rec in raw["probes"]:
        assert sha(rec["body"].encode("utf-8"))==rec["bodySha256"]
        d={"asset":rec["asset"],"listingFailure":rec.get("qualificationFailure"),
           "eventMarkCertified":False,"historicalScheduleCertified":False,
           "economicEligible":False}
        if rec.get("members"):
            p=ROOT/rec["download"]["path"]; binary=p.read_bytes()
            assert sha(binary)==rec["download"]["bodySha256"]
            files.append(p.relative_to(ROOT).as_posix())
            with zipfile.ZipFile(io.BytesIO(binary)) as z:
                name=rec["members"][0]["name"]; body=z.read(name)
            assert sha(body)==rec["members"][0]["csvSha256"]
            rows=list(csv.DictReader(io.StringIO(body.decode("utf-8-sig"))))
            names=sorted({r["instrument_name"] for r in rows})
            times=[int(r["funding_time"]) for r in rows]
            assert len(rows)==rec["members"][0]["rowCount"]
            if rec["asset"]!="ANY": assert names==[rec["asset"]+"-USDT-SWAP"]
            assert all(1785513600000<=t<1788192000000 for t in times)
            if rec["asset"]=="ANY": assert all(t<1785600000000 for t in times)
            d.update(columns=list(rows[0]),rowCount=len(rows),instrumentCount=len(names),
                instruments=names,minimumRawTimestamp=min(times),maximumRawTimestamp=max(times),
                eventMarkFailure="Only instrument_name,funding_rate,funding_time; no settlement mark or historical interval field",
                archiveRateSemanticsCertified=False)
        decisions.append(d)
    manifest={f:sha((ROOT/f).read_bytes()) for f in sorted(files)}
    bundle=sha(json.dumps(manifest,sort_keys=True,separators=(",",":")).encode())
    result={"stage":"SCHEMA_ONLY_NO_ECONOMICS","decisions":decisions,"manifest":manifest,
        "codeInputProtocolTestSha256":bundle,"qualifiedCandidates":0,
        "rawBinanceGapDiagnosticFailuresRetained":356,
        "testScope":"synthetic URL/CSV/ZIP/size tests, not observed financial performance"}
    with OUTPUT.open("x",encoding="utf-8") as w: json.dump(result,w,indent=2)
    print(json.dumps({"fingerprint":bundle,"decisions":[{k:v for k,v in d.items() if k!="instruments"} for d in decisions]}))
if __name__=="__main__": main()
