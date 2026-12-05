import { Redirect, useLocalSearchParams } from "expo-router";
import { OrderScreen } from "../../screens/OrderScreen";

/** The order, presented as a modal from the market screen's Long and Short buttons. side is long or short. */
export default function Order() {
  const { symbol, side } = useLocalSearchParams<{ symbol?: string; side?: string }>();
  if (!symbol) return <Redirect href="/" />;
  return <OrderScreen symbol={symbol.toUpperCase()} initialSide={side === "short" || side === "trough" ? "trough" : "crest"} />;
}
