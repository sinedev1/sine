import { Redirect } from "expo-router";
import { DEFAULT_MARKET } from "../lib/markets";

export default function Index() {
  return <Redirect href={`/trade/${DEFAULT_MARKET}`} />;
}
