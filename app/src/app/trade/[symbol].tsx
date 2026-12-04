import { useLocalSearchParams } from "expo-router";
import { TradeScreen } from "../../screens/TradeScreen";
import { DEFAULT_MARKET } from "../../lib/markets";

export default function Trade() {
  const { symbol } = useLocalSearchParams<{ symbol?: string }>();
  return <TradeScreen symbol={(symbol ?? DEFAULT_MARKET).toUpperCase()} />;
}
