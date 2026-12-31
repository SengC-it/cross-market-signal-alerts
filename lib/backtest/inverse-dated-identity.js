// Research-only inverse contract identities. Prices below are USD per coin, never implicit USDT.
function positive(v) { if (!Number.isFinite(v) || v <= 0) throw Error("invalid_positive_value"); }
function fee(v) { if (!Number.isFinite(v) || v < 0 || v >= 1) throw Error("invalid_fee"); }
export function inverseEntry(fills, contractSize) {
  positive(contractSize);
  if (!Array.isArray(fills) || !fills.length) throw Error("missing_fills");
  let contracts = 0, inverseCoin = 0, weightedPrice = 0;
  for (const { quantity, price } of fills) {
    positive(quantity); positive(price);
    if (!Number.isSafeInteger(quantity)) throw Error("non_integer_contracts");
    contracts += quantity;
    inverseCoin += quantity * contractSize / price;
    weightedPrice += quantity * price;
  }
  const faceUsd = contracts * contractSize;
  return { contracts, faceUsd, inverseCoin, effectivePrice: faceUsd / inverseCoin,
    arithmeticPrice: weightedPrice / contracts };
}
export function requiredPurchase({ entry, spotStep, spotBuyFeeRate, openingFeeRate }) {
  positive(spotStep); fee(spotBuyFeeRate); fee(openingFeeRate);
  const openingFeeCoin = entry.inverseCoin * openingFeeRate;
  const required = (entry.inverseCoin + openingFeeCoin) / (1 - spotBuyFeeRate);
  let purchasedCoin = Math.ceil(required / spotStep) * spotStep;
  if (purchasedCoin * (1 - spotBuyFeeRate) - openingFeeCoin < entry.inverseCoin) purchasedCoin += spotStep;
  const collateralCoin = purchasedCoin * (1 - spotBuyFeeRate) - openingFeeCoin;
  return { purchasedCoin, openingFeeCoin, collateralCoin, residualCoin: collateralCoin - entry.inverseCoin };
}
export function inverseSettlement({ entry, collateralCoin, index, spotExitUsd,
  settlementFeeRate = 0, spotSellFeeRate = 0 }) {
  positive(index); positive(spotExitUsd); fee(settlementFeeRate); fee(spotSellFeeRate);
  if (!Number.isFinite(collateralCoin) || collateralCoin < 0) throw Error("invalid_collateral");
  const shortPnlCoin = entry.faceUsd / index - entry.inverseCoin;
  const settlementFeeCoin = settlementFeeRate * entry.faceUsd / index;
  const finalCoin = collateralCoin + shortPnlCoin - settlementFeeCoin;
  return { shortPnlCoin, settlementFeeCoin, finalCoin,
    terminalUsd: finalCoin * spotExitUsd * (1 - spotSellFeeRate) };
}
export function inverseMark({ entry, collateralCoin, mark, spotUsd, maintenanceRate = 0.05 }) {
  positive(mark); positive(spotUsd); fee(maintenanceRate);
  if (!Number.isFinite(collateralCoin) || collateralCoin < 0) throw Error("invalid_collateral");
  const equityCoin = collateralCoin + entry.faceUsd / mark - entry.inverseCoin;
  const hypotheticalMaintenanceCoin = maintenanceRate * entry.faceUsd / mark;
  return { equityCoin, equityUsd: equityCoin * spotUsd, hypotheticalMaintenanceCoin,
    hypotheticalMarginPassed: equityCoin > hypotheticalMaintenanceCoin,
    actualMarginVerified: false };
}
