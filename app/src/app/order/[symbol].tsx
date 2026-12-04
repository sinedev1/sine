import { useLocalSearchParams } from "expo-router";
import { OrderScreen } from "../../screens/OrderScreen";
import { DEFAULT_MARKET } from "../../lib/markets";

/** The order, presented as a modal from the market screen's Long and Short buttons. side is long or short. */
export default function Order() {
  const { symbol, side } = useLocalSearchParams<{ symbol?: string; side?: string }>();
  return <OrderScreen symbol={(symbol ?? DEFAULT_MARKET).toUpperCase()} initialSide={side === "short" || side === "trough" ? "trough" : "crest"} />;
}
