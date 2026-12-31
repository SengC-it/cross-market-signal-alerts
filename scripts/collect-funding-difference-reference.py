"""Archive the referenced official API guide; no rate endpoint calls."""
import importlib.util,json
from pathlib import Path
spec=importlib.util.spec_from_file_location("public_get",Path(__file__).with_name("collect-okx-dated-qualification.py"))
api=importlib.util.module_from_spec(spec);spec.loader.exec_module(api)
out=Path("artifacts/funding-difference-okx-api-reference-2026-10-28.json")
if out.exists():raise RuntimeError("Refusing overwrite")
record=api.get("https://www.okx.com/docs-v5/en/")
out.write_text(json.dumps(record,ensure_ascii=False)+"\n",encoding="utf-8")
print(json.dumps({"httpStatus":record.get("httpStatus"),"bytes":len(record.get("body","")),"error":record.get("error")}))
