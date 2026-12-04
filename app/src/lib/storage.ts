/**
 * Small persisted strings. expo-secure-store on native (Keychain on iOS,
 * Keystore-backed on Android); localStorage on web, where secure-store does
 * not exist. The web fallback is fine for development and the practice wallet,
 * and is the reason the web build should not be used with real funds.
 *
 * Keys may only use letters, digits, ".", "-" and "_" (secure-store's rule).
 */
import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";

const k = (key: string) => `sine.${key}`;
const web = Platform.OS === "web";

export async function getItem(key: string): Promise<string | null> {
  try {
    if (web) return globalThis.localStorage?.getItem(k(key)) ?? null;
    return await SecureStore.getItemAsync(k(key));
  } catch {
    return null;
  }
}

export async function setItem(key: string, value: string): Promise<void> {
  try {
    if (web) globalThis.localStorage?.setItem(k(key), value);
    else await SecureStore.setItemAsync(k(key), value);
  } catch {
    // a value that cannot be stored only means it is asked for again next launch
  }
}

export async function removeItem(key: string): Promise<void> {
  try {
    if (web) globalThis.localStorage?.removeItem(k(key));
    else await SecureStore.deleteItemAsync(k(key));
  } catch {
    // nothing to remove
  }
}

export async function getJson<T>(key: string): Promise<T | null> {
  const raw = await getItem(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export const setJson = (key: string, value: unknown) => setItem(key, JSON.stringify(value));
