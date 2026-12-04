/**
 * Give tweetnacl a secure random source on every platform. Hermes has no
 * crypto.getRandomValues, so on native the bytes come from expo-crypto
 * (in Expo Go). Import this module before generating any key.
 */
import { Platform } from "react-native";
import * as Crypto from "expo-crypto";
import nacl from "tweetnacl";

let ready = false;

export function ensureRandom() {
  if (ready) return;
  const webCrypto = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (Platform.OS === "web" && webCrypto?.getRandomValues) {
    // tweetnacl finds the browser's crypto by itself
  } else {
    nacl.setPRNG((x: Uint8Array, n: number) => {
      for (let i = 0; i < n; i += 1024) {
        const chunk = Crypto.getRandomBytes(Math.min(1024, n - i));
        x.set(chunk, i);
      }
    });
  }
  ready = true;
}

ensureRandom();
