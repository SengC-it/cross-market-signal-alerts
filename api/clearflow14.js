import { isAuthorizedRequest, setPrivateResponseHeaders } from "../lib/api-auth.js";
import { runClearflow14Scan } from "../lib/clearflow-14.js";

export const config = { maxDuration: 300 };

export default async function handler(req, res) {
  setPrivateResponseHeaders(res);
  if (!isAuthorizedRequest(req)) return res.status(401).json({ ok: false, error: "unauthorized" });
  try {
    const result = await runClearflow14Scan({ dryRun: req.query?.dryRun === "1", testEmail: req.query?.testEmail === "1" });
    res.status(result.ok ? 200 : 503).json(result);
  } catch (error) {
    console.error("CLEARFLOW_14 scan failed", error.message);
    res.status(503).json({ ok: false, model: "CLEARFLOW_14", error: error.message });
  }
}
