import fs from "node:fs";
import crypto from "node:crypto";
import { inverseEntry, inverseSettlement, inverseMark } from "../lib/backtest/inverse-dated-identity.js";
const inputPath="artifacts/inverse-dated-metadata-2026-10-26.json";
const files=[inputPath,"docs/inverse-dated-qualification-protocol-2026-10-26.md",
  "lib/backtest/inverse-dated-identity.js","scripts/inverse-dated-identity-test.js","scripts/research-inverse-dated-qualification.js"];
const sha=s=>crypto.createHash("sha256").update(s).digest("hex");
const hashes=Object.fromEntries(files.map(p=>[p,sha(fs.readFileSync(p))]));
const input=JSON.parse(fs.readFileSync(inputPath,"utf8"));
const dated=input.metadata.symbols.filter(s=>["CURRENT_QUARTER","NEXT_QUARTER"].includes(s.contractType));
const spot=input.spot.flatMap(r=>r.status==="fulfilled"&&!r.value.error?r.value.data.symbols:[]);
const products=dated.map(s=>{
  const match=spot.find(p=>p.symbol===s.baseAsset+"USDT"&&p.baseAsset===s.baseAsset&&p.status==="TRADING"&&p.isSpotTradingAllowed===true);
  return { symbol:s.symbol,base:s.baseAsset,contractSizeUsd:s.contractSize,deliveryDate:s.deliveryDate,
    contractStatus:s.contractStatus,metadataEligible:s.contractStatus==="TRADING"&&s.quoteAsset==="USD"&&s.marginAsset===s.baseAsset&&s.contractSize>0&&Boolean(match),
    spotSymbol:match?.symbol??null,exchangeInfoMarginFieldsIgnored:true,productionEligible:false };
});
const entry=inverseEntry([{quantity:2,price:100}],100);
const synthetic={label:"SYNTHETIC_UNIT_FIXTURES_NOT_MARKET_RESULTS",
  terminalIndexCases:[25,100,300].map(index=>({index,...inverseSettlement({entry,collateralCoin:2,index,spotExitUsd:index})})),
  widening:inverseMark({entry,collateralCoin:2,mark:120,spotUsd:100})};
const result={classification:"DATA_QUALIFICATION_ONLY",capturedAt:input.capturedAt,hashes,
  fingerprint:sha(JSON.stringify(hashes)),products,spotErrors:input.spot.filter(r=>r.status!=="fulfilled"||r.value.error),
  synthetic,blockers:["Public live maintenance brackets absent; exchangeInfo margin placeholders ignored",
  "USD/USDT conversion not verified","No timestamped simultaneous executable quotes collected",
  "No completed delivery cohorts or mark/index/spot exit history",
  "No account tier, transfer/settlement timing or forward evidence"],
  economicScreenPerformed:false,productionEligible:false,noOrdersOrEmails:true};
fs.writeFileSync("artifacts/inverse-dated-qualification-results-2026-10-26.json",JSON.stringify(result,null,2)+"\n");
console.log(JSON.stringify({fingerprint:result.fingerprint,products:products.length,metadataEligible:products.filter(p=>p.metadataEligible).length,economicScreenPerformed:false}));
