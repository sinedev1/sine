/**
 * Tiny persisted flags. expo-secure-store on native (it is what the session
 * token will use later), localStorage on web where secure-store is not available.
 */
import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";

export async function getFlag(key: string): Promise<boolean> {
  try {
    if (Platform.OS === "web") return globalThis.localStorage?.getItem(`sine.${key}`) === "1";
    return (await SecureStore.getItemAsync(`sine.${key}`)) === "1";
  } catch {
    return false;
  }
}

export async function setFlag(key: string, on: boolean): Promise<void> {
  try {
    if (Platform.OS === "web") globalThis.localStorage?.setItem(`sine.${key}`, on ? "1" : "0");
    else await SecureStore.setItemAsync(`sine.${key}`, on ? "1" : "0");
  } catch {
    // a missing flag only means the plain-words pairing shows again
  }
}
