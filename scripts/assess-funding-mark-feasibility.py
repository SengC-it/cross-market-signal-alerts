"""Reproduce bounded document evidence extraction; no prices/returns or network."""
import hashlib,json
from html.parser import HTMLParser
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
class Text(HTMLParser):
    def __init__(self): super().__init__();self.parts=[];self.skip=0
    def handle_starttag(self,tag,attrs):
        if tag in ("script","style"):self.skip+=1
    def handle_endtag(self,tag):
        if tag in ("script","style"):self.skip=max(0,self.skip-1)
    def handle_data(self,value):
        if not self.skip and value.strip():self.parts.append(value.strip())
def sha(data):return hashlib.sha256(data).hexdigest()
def main():
    source="artifacts/funding-difference-okx-api-reference-2026-10-28.json"
    raw=json.loads((ROOT/source).read_text(encoding="utf-8"))
    assert sha(raw["body"].encode())==raw["bodySha256"]
    p=Text();p.feed(raw["body"]);text="\n".join(p.parts)
    pairs=[("Get mark price candlesticks history","Get exchange rate"),
           ("Mark price channel","Index tickers channel"),
           ("Get funding rate history","Get open interest")]
    sections={}
    for start,end in pairs:
        i=text.index("\n"+start+"\n",40000)
        j=text.index("\n"+end+"\n",i+len(start)+2)
        sections[start]=text[i:j]
    # Evidence-presence checks only; not an automated legal/economic certificate.
    assert "Opening time of the candlestick" in sections[pairs[0][0]]
    assert "1m/3m/5m" in sections[pairs[0][0]]
    assert "200 ms" in sections[pairs[1][0]] and "Price update time" in sections[pairs[1][0]]
    assert "Actual funding rate" in sections[pairs[2][0]]
    files=[source,"scripts/assess-funding-mark-feasibility.py",
        "docs/funding-mark-feasibility-protocol-2026-10-29.md",
        "artifacts/funding-mark-feasibility-sources-2026-10-29.json",
        "artifacts/funding-mark-feasibility-production-2026-10-29.json",
        "artifacts/funding-difference-archive-results-2026-10-29.json"]
    manifest={f:sha((ROOT/f).read_bytes()) for f in sorted(files)}
    result={"stage":"PARKED_DATA_BLOCKED","sectionsFromReusedGuide":sections,
        "exactHistoricalSettlementMarkEstablished":False,"economicQualifiedCandidates":0,
        "rawBinanceGapDiagnosticFailuresRetained":356,
        "manifest":manifest,
        "codeInputProtocolSha256":sha(json.dumps(manifest,sort_keys=True,separators=(",",":")).encode())}
    out=ROOT/"artifacts/funding-mark-feasibility-results-2026-10-29.json"
    with out.open("x",encoding="utf-8") as f:json.dump(result,f,indent=2)
    print(json.dumps({"status":result["stage"],"fingerprint":result["codeInputProtocolSha256"],"sections":list(sections)}))
if __name__=="__main__":main()
