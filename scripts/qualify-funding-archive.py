"""Bounded official funding archive schema qualification; no economic calculations."""
import csv, hashlib, io, json, sys, zipfile
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, urlopen
from urllib.error import HTTPError

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "artifacts/funding-difference-archive-2026-10-29.json"
PROTOCOL = ROOT / "docs/funding-difference-archive-protocol-2026-10-29.md"
CAP, EXPANDED = 10 * 1024**2, 50 * 1024**2

def stamp():
    return datetime.now(timezone.utc).isoformat()

def digest(b):
    return hashlib.sha256(b).hexdigest()

def official(url):
    p = urlsplit(url)
    if p.scheme != "https" or p.hostname != "static.okx.com" or p.username or p.password or p.port not in (None, 443):
        raise ValueError("nonofficial download URL")
    return url

def fetch(url):
    r = {"url": url, "startedAt": stamp()}
    raw = b""
    try:
        with urlopen(Request(url, headers={"User-Agent": "cross-market-research/1.0"}), timeout=25) as h:
            r.update(httpStatus=h.status, finalUrl=h.url)
            if urlsplit(url).hostname == "static.okx.com":
                official(h.url)
            raw = h.read(CAP + 1)
            if len(raw) > CAP:
                raise ValueError("compressed size cap exceeded; prefix retained")
    except HTTPError as e:
        r.update(httpStatus=e.code, error=str(e))
        raw = e.read(CAP + 1)
    except Exception as e:
        r["error"] = str(e)
    r.update(completedAt=stamp(), bytes=len(raw), bodySha256=digest(raw))
    return r, raw

def inspect_zip(raw):
    if len(raw) > CAP:
        raise ValueError("compressed size cap exceeded")
    members = []
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        files = z.infolist()
        if sum(f.file_size for f in files) > EXPANDED:
            raise ValueError("expanded size cap exceeded")
        if len(files) > 100:
            raise ValueError("too many members")
        for f in files:
            m = {"name": f.filename, "bytes": f.file_size, "compressedBytes": f.compress_size}
            if not f.is_dir() and f.filename.lower().endswith(".csv"):
                data = z.read(f)
                rows = csv.reader(io.StringIO(data.decode("utf-8-sig")))
                header = next(rows, [])
                if not header or any(not s.strip() for s in header) or len(set(header)) != len(header):
                    raise ValueError("missing/duplicate CSV headers")
                count = 0
                for row in rows:
                    if len(row) != len(header):
                        raise ValueError("CSV width mismatch")
                    count += 1
                m.update(header=header, rowCount=count, csvSha256=digest(data))
            members.append(m)
    if not members or not any("header" in m for m in members):
        raise ValueError("no CSV member")
    return members

def main():
    if not PROTOCOL.exists() or OUT.exists():
        raise ValueError("protocol missing or result exists")
    probes = [(a, "monthly", 1785513600000, 1788105600000) for a in ("BTC", "ETH", "A", "AAVE", "ACH")]
    probes.append(("ANY", "daily", 1785513600000, 1785513600000))
    result = {"stage": "SCHEMA_ONLY_NO_ECONOMICS", "startedAt": stamp(), "protocolSha256": digest(PROTOCOL.read_bytes()), "probes": []}
    for asset, aggr, begin, end in probes:
        family = asset + "-USDT" if asset != "ANY" else "ANY"
        q = {"module": "3", "instType": "SWAP", "instFamilyList": family, "dateAggrType": aggr, "begin": str(begin), "end": str(end)}
        rec, raw = fetch("https://www.okx.com/api/v5/public/market-data-history?" + urlencode(q))
        rec.update(asset=asset, request=q, body=raw.decode("utf-8", errors="replace"))
        try:
            if rec.get("httpStatus") != 200 or rec.get("error"):
                raise ValueError("listing HTTP/error")
            d = json.loads(rec["body"])
            if d.get("code") != "0" or not isinstance(d.get("data"), list):
                raise ValueError("listing API/schema")
            groups = [g for x in d["data"] for g in x.get("details", [])]
            if asset != "ANY" and any(g.get("instFamily") != family for g in groups):
                raise ValueError("wrong family in listing")
            links = [f for g in groups for f in g.get("groupDetails", [])]
            rec["listedFiles"] = len(links)
            if links:
                # Deterministic first response entry; no choosing by content/performance.
                link = links[0]
                url = official(link["url"])
                bmeta, binary = fetch(url)
                dest = ROOT / ("artifacts/funding-difference-archive-2026-10-29-" + asset + ".zip")
                with dest.open("xb") as w:
                    w.write(binary)
                bmeta["path"] = dest.relative_to(ROOT).as_posix()
                rec["download"] = bmeta
                if bmeta.get("httpStatus") != 200 or bmeta.get("error"):
                    raise ValueError("download HTTP/error")
                rec["members"] = inspect_zip(binary)
            else:
                rec["qualificationFailure"] = "no archive returned"
        except Exception as e:
            rec["qualificationFailure"] = str(e)
        result["probes"].append(rec)
    result.update(completedAt=stamp(), eventMarkCertified=False, historicalScheduleCertified=False, economicQualifiedPairs=0)
    with OUT.open("x", encoding="utf-8") as w:
        json.dump(result, w, ensure_ascii=False, indent=2)
    print(json.dumps([{"asset": r["asset"], "files": r.get("listedFiles"), "failure": r.get("qualificationFailure"), "members": r.get("members")} for r in result["probes"]]))

if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
