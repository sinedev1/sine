import { Redirect, useLocalSearchParams } from "expo-router";
import { MarketScreen } from "../../screens/MarketScreen";

export default function Market() {
  const { symbol } = useLocalSearchParams<{ symbol?: string }>();
  if (!symbol) return <Redirect href="/" />;
  return <MarketScreen symbol={symbol.toUpperCase()} />;
}
