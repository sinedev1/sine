import { Redirect } from "expo-router";
import { View } from "react-native";
import { DEFAULT_MARKET } from "../lib/markets";
import { useSession } from "../session/SessionProvider";
import { color as C } from "../theme/tokens";

/** Signed out (and not browsing): the welcome screen. Otherwise the default wave. */
export default function Index() {
  const { status, browsing } = useSession();
  if (status === "restoring") return <View style={{ flex: 1, backgroundColor: C.paper }} />;
  if (status === "signedOut" && !browsing) return <Redirect href="/welcome" />;
  return <Redirect href={`/trade/${DEFAULT_MARKET}`} />;
}
