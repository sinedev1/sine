/**
 * Where Phantom sends its answers: exp://…/--/phantom/<method>?… in Expo Go,
 * sine://phantom/<method>?… in a build. Hands the answer to the waiting
 * request and steps back to the screen that asked. Shows nothing.
 */
import { useEffect } from "react";
import { View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { color as C } from "../../theme/tokens";

export default function PhantomAnswer() {
  const params = useLocalSearchParams<Record<string, string>>();
  useEffect(() => {
    const { method, ...rest } = params;
    // loaded lazily so practice mode never depends on the Phantom module
    import("../../wallet/phantom")
      .then((m) => {
        if (method === "connect" || method === "disconnect" || method === "signMessage" || method === "signTransaction") {
          const flat: Record<string, string> = {};
          for (const [k, v] of Object.entries(rest)) flat[k] = Array.isArray(v) ? String(v[0]) : String(v);
          m.deliverPhantomAnswer(method, flat);
        }
      })
      .catch(() => {})
      .finally(() => (router.canGoBack() ? router.back() : router.replace("/")));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <View style={{ flex: 1, backgroundColor: C.paper }} />;
}
