import { useLocalSearchParams } from "expo-router";
import { MarketScreen } from "../../screens/MarketScreen";
import { DEFAULT_MARKET } from "../../lib/markets";

export default function Market() {
  const { symbol } = useLocalSearchParams<{ symbol?: string }>();
  return <MarketScreen symbol={(symbol ?? DEFAULT_MARKET).toUpperCase()} />;
}
