import { Redirect, useLocalSearchParams } from "expo-router";
import { readOrderPrefill } from "../../lib/orderPrefill";
import { OrderScreen } from "../../screens/OrderScreen";

/**
 * The order, presented as a modal from the market screen's Long and Short buttons.
 * Params: side (long or short); optional leverage and margin, filled in by the
 * agent's "draft an order" action. The trader still reviews and confirms.
 */
export default function Order() {
  const { symbol, side, leverage, margin } = useLocalSearchParams<{ symbol?: string; side?: string; leverage?: string; margin?: string }>();
  if (!symbol) return <Redirect href="/" />;
  const p = readOrderPrefill({ side, leverage, margin });
  return <OrderScreen symbol={symbol.toUpperCase()} initialSide={p.side} initialLeverage={p.leverage} initialMargin={p.margin} />;
}
