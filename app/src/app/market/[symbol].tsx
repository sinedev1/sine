import { Redirect, useLocalSearchParams } from "expo-router";
import { MarketScreen } from "../../screens/MarketScreen";

/** One market. Optional param `plan`: a position id whose plan sheet opens once that position is on screen (the agent's "write a plan" action). */
export default function Market() {
  const { symbol, plan } = useLocalSearchParams<{ symbol?: string; plan?: string }>();
  if (!symbol) return <Redirect href="/" />;
  return <MarketScreen symbol={symbol.toUpperCase()} openPlan={typeof plan === "string" && plan ? plan : null} />;
}
