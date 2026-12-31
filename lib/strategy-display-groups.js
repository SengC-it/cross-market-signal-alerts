// Deployed as lib/strategy-display-groups.js. Original production bytes are retained next to it.
import * as base from "./strategy-display-groups.production.js";
export * from "./strategy-display-groups.production.js";

const clearflows = Object.freeze([
  Object.freeze({ id: "CLEARFLOW_180", key: "clearflow180", label: "CLEARFLOW_180", order: 45 }),
  Object.freeze({ id: "CLEARFLOW_14", key: "clearflow14", label: "CLEARFLOW_14", order: 46 })
]);
export const STRATEGY_DISPLAY_GROUPS = Object.freeze([...base.STRATEGY_DISPLAY_GROUPS, ...clearflows]);
const matches = (record = {}) => clearflows.find((group) => [record.model_id, record.model_version, record.strategy_id,
  record.modelId, record.modelVersion, record.strategyId, record.payload?.modelId,
  record.payload?.modelVersion, record.payload?.strategyId].includes(group.id));

export function orderedStrategyGroups(groups = {}) {
  const rows = base.orderedStrategyGroups(groups).filter((row) => !clearflows.some((group) => group.id === row.id));
  for (const group of clearflows) {
    const item = groups[group.key] || groups[group.id];
    if (item) rows.push(item);
  }
  return rows.sort((a, b) => (a.order ?? base.STRATEGY_DISPLAY_GROUPS.find((g) => g.id === a.id)?.order ?? 100)
    - (b.order ?? base.STRATEGY_DISPLAY_GROUPS.find((g) => g.id === b.id)?.order ?? 100));
}
export const strategyGroupForSignal = (record) => matches(record) || base.strategyGroupForSignal(record);
export const strategyGroupForPaperRun = (record) => matches(record) || base.strategyGroupForPaperRun(record);
export const strategyGroupLabelForSignal = (record) => matches(record)?.label || base.strategyGroupLabelForSignal(record);
