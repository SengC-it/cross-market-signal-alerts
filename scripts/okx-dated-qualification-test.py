import copy, importlib.util, json, unittest
from pathlib import Path
from decimal import Decimal
spec=importlib.util.spec_from_file_location("validate",Path(__file__).with_name("validate-okx-dated-qualification.py"))
v=importlib.util.module_from_spec(spec);spec.loader.exec_module(v)
def record(data,url="https://www.okx.com/api/v5/public/position-tiers?instType=FUTURES&instFamily=BTC-USD&tdMode=isolated"):
    return {"url":url,"httpStatus":200,"body":json.dumps({"code":"0","data":data})}
class QualificationTests(unittest.TestCase):
    def test_tiers(self):
        rows=[{"tier":"1","instFamily":"BTC-USD","minSz":"0","maxSz":"10","mmr":"0.01","imr":"0.1","maxLever":"10"},
              {"tier":"2","instFamily":"BTC-USD","minSz":"10.1","maxSz":"20","mmr":"0.02","imr":"0.2","maxLever":"5"}]
        self.assertTrue(v.tiers(record(rows),"BTC-USD",Decimal(".1"))["schemaPassed"])
        for key,value in [("minSz","10"),("minSz","10.2"),("mmr","NaN"),("mmr","0.9"),("instFamily","ETH-USD"),("tier","1"),("maxSz","Infinity")]:
            bad=copy.deepcopy(rows);bad[1][key]=value
            self.assertFalse(v.tiers(record(bad),"BTC-USD",Decimal(".1"))["schemaPassed"])
        self.assertFalse(v.tiers(record(rows,url="https://www.okx.com/api/v5/account/position-tiers"),"BTC-USD",Decimal(".1"))["schemaPassed"])
    def test_deliveries(self):
        row={"ts":"1790323200000","details":[{"insId":"BTC-USD-260925","px":"100","type":"delivery"}]}
        result=v.deliveries(record([row]),"BTC-USD",1800000000000)
        self.assertTrue(result["schemaPassed"]);self.assertFalse(result["requiredJuneAndSeptemberPresent"])
        self.assertFalse(result["historicalQuarterlyDesignationVerified"])
        for key,value in [("insId","ETH-USD-260925"),("px","NaN"),("type","exercised")]:
            bad=copy.deepcopy(row);bad["details"][0][key]=value
            self.assertFalse(v.deliveries(record([bad]),"BTC-USD",1800000000000)["schemaPassed"])
        self.assertFalse(v.deliveries(record([row,row]),"BTC-USD",1800000000000)["schemaPassed"])
    def test_universe(self):
        inst={"instId":"BTC-USD-261225","instFamily":"BTC-USD","settleCcy":"BTC","instType":"FUTURES","ctType":"inverse","ctValCcy":"USD","ctVal":"100","ctMult":"1","expTime":"1800000000000","state":"live"}
        spot={"instId":"BTC-USDT","baseCcy":"BTC","quoteCcy":"USDT","state":"live","instType":"SPOT"}
        self.assertTrue(v.collect.select_universe([inst],[spot],1700000000000)[0]["eligible"])
        for key,value in [("ctVal","NaN"),("ctMult","Infinity"),("ctType","linear"),("expTime","1")]:
            bad={**inst,key:value};self.assertFalse(v.collect.select_universe([bad],[spot],1700000000000)[0]["eligible"])
        self.assertFalse(v.collect.select_universe([inst],[],1700000000000)[0]["eligible"])
    def test_api_error(self):
        r=record([]);r["httpStatus"]=403
        self.assertIsNone(v.collect.parsed(r))
if __name__=="__main__": unittest.main()
