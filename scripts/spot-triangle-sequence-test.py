"""Synthetic sequence-linkage and invalidation tests; not market evidence."""
import copy,importlib.util
from pathlib import Path
s=importlib.util.spec_from_file_location("seq",Path(__file__).with_name("spot-triangle-sequence.py"))
m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
raw={"lastUpdateId":100,"bids":[["9","2"],["8","3"]],"asks":[["11","2"],["12","3"]]}
def new():return m.snapshot("AB",copy.deepcopy(raw))
def event(**kw):return {"e":"depthUpdate","s":"AB","U":99,"u":101,"E":1000,"b":[["9","0"],["8.5","4"]],"a":[],**kw}
def reject(state,e):
    before=(state["lastId"],state["bids"].copy())
    try:m.apply(state,e)
    except (ValueError,KeyError,TypeError):pass
    else:raise AssertionError("bad event accepted")
    assert state["invalid"] and (state["lastId"],state["bids"])==before
b=new();assert m.apply(b,event())=="applied" and b["lastId"]==101 and m.Decimal("9") not in b["bids"]
assert m.apply(b,event())=="obsolete" and b["applied"]==1
assert m.apply(b,event(U=101,u=103,E=1001,b=[]))=="applied" # overlap bridges next id
for e in (event(U=102,u=103),event(s="WRONG"),event(e="trade"),event(U=True),
    event(U=105,u=104),event(E=0),event(b=[["9","-1"]]),event(b=[["NaN","2"]]),
    event(b=[["9","1"],["9","2"]]),event(b=[["12","1"]])):
    reject(new(),e)
b=new();m.apply(b,event());reject(b,event(U=102,u=102,E=999))
b=new();reject(b,event(U=102,u=103))
try:m.apply(b,event())
except ValueError:pass
else:raise AssertionError("invalid state reused")
for r in ({**raw,"lastUpdateId":True},{**raw,"bids":[["8","1"],["9","1"]]},
    {**raw,"asks":[["8","1"]]}):
    try:m.snapshot("AB",r)
    except ValueError:pass
    else:raise AssertionError("invalid snapshot accepted")
assert not new()["outsideSnapshotKnown"]
print("PASS: bridging, obsolete/overlap, gap persistence, zero-delete, identity/time/range, bad numbers/levels, atomic invalidation, snapshot bounds")
