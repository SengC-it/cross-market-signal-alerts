"""Synthetic bounded-archive parser and URL checks; not performance tests."""
import importlib.util, io, zipfile
from pathlib import Path
s=importlib.util.spec_from_file_location("archive",Path(__file__).with_name("qualify-funding-archive.py"))
m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
def rejects(fn):
    try: fn()
    except (ValueError,zipfile.BadZipFile): return
    raise AssertionError("invalid input accepted")
def zipped(text):
    b=io.BytesIO()
    with zipfile.ZipFile(b,"w",zipfile.ZIP_DEFLATED) as z: z.writestr("../never-extracted.csv",text)
    return b.getvalue()
assert m.official("https://static.okx.com/a.zip")
for u in ("http://static.okx.com/a.zip","https://static.okx.com.evil/a.zip","https://evil/a","https://user@static.okx.com/a","https://static.okx.com:444/a"):
    rejects(lambda:m.official(u))
assert m.inspect_zip(zipped("instId,rate\nBTC-USDT-SWAP,0\n"))[0]["rowCount"]==1
for data in (b"not zip",zipped("a,a\n1,2\n"),zipped("a,\n1,2\n"),zipped("a,b\n1\n"),zipped("")):
    rejects(lambda:m.inspect_zip(data))
old=m.CAP;m.CAP=1;rejects(lambda:m.inspect_zip(b"ab"));m.CAP=old
old=m.EXPANDED;m.EXPANDED=1;rejects(lambda:m.inspect_zip(zipped("a,b\n1,2\n")));m.EXPANDED=old
print("PASS: official host, CSV schema/width, invalid ZIP, compressed/expanded size; no archive extraction")
