import { sendEmail } from "../lib/email.js";
import { renderTestEmail } from "../lib/report.js";
import { isAuthorizedRequest, setPrivateResponseHeaders } from "../lib/api-auth.js";
import { runClearflowScan } from "../lib/clearflow-180.js";
import { runClearflow14Scan } from "../lib/clearflow-14.js";

export const config = { maxDuration: 300 };

export default async function handler(req, res) {
  setPrivateResponseHeaders(res);
  if (!isAuthorizedRequest(req)) {
    res.status(401).json({ ok: false, error: "unauthorized" });
    return;
  }

  try {
    let message = { subject: "测试：云端跨市场信号提醒已接通", text: renderTestEmail() };
    if (req.query?.template === "clearflow14") {
      const preview = await runClearflow14Scan({ dryRun: true });
      message = {
        subject: preview.emailPreview.subject,
        text: "【格式更新补发】这是原日线轮动信号的新版格式副本，不是新增信号。报价重新采集，原信号日期及策略目标不变。\n\n" + preview.emailPreview.text
      };
    } else if (req.query?.template === "clearflow") {
      const previews = await Promise.all([
        runClearflowScan({ dryRun: true }), runClearflow14Scan({ dryRun: true })
      ]);
      message = {
        subject: "[TEST][CLEARFLOW_180][CLEARFLOW_14] 新版交易清单测试邮件",
        text: ["【测试邮件】用于确认新版邮件内容，不是新的交易信号，不改变策略持仓或正常通知记录。",
          ...previews.map((preview) => preview.emailPreview.text)].join("\n\n====================\n\n")
      };
    }
    const result = await sendEmail(message);
    if (result?.skipped || (Array.isArray(result?.accepted) && result.accepted.length === 0)) {
      throw new Error("邮件服务未接受测试邮件");
    }

    res.status(200).json({ ok: true, sent: true, messageId: result?.messageId || result?.id || null });
  } catch (error) {
    console.error(error);
    res.status(500).json({
      ok: false,
      error: error instanceof Error ? error.message : String(error)
    });
  }
}
