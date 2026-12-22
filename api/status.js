// Deployed as api/status.js; all existing production behavior is delegated unchanged.
import productionHandler from "../lib/status.production.js";
export * from "../lib/status.production.js";
import { addClearflowStatus, addClearflow14Status } from "../lib/clearflow-status.js";
import { fetchPaperModelRunsForModel } from "../lib/storage.js";

export default async function handler(req, res) {
  let completion;
  const proxy = new Proxy(res, {
    get(target, property) {
      if (property === "status") return (code) => { target.status(code); return proxy; };
      if (property === "json") return (body) => {
        if (!body?.ok) return target.json(body);
        completion = (async () => {
          const models = [
            { id: "btc_extreme_paper_1", limit: 1, enrich: (data, rows) => ({ ...data, btcPaper: rows[0]?.diagnostics?.btc || null }) },
            { id: "CLEARFLOW_180", enrich: addClearflowStatus },
            { id: "CLEARFLOW_14", enrich: addClearflow14Status }
          ];
          const results = await Promise.allSettled(models.map((model) =>
            fetchPaperModelRunsForModel({ modelId: model.id, beforeTime: Date.now() + 1, limit: model.limit || 1000 })));
          let output = body;
          for (const [index, result] of results.entries()) {
            if (result.status === "fulfilled") output = models[index].enrich(output, result.value);
            else output = { ...output, warnings: [...(output.warnings || []), { source: models[index].id, message: result.reason.message }] };
          }
          return target.json(output);
        })();
        return completion;
      };
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    }
  });
  await productionHandler(req, proxy);
  if (completion) await completion;
}
