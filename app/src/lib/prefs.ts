/** Tiny persisted flags, on top of `storage.ts` (secure-store on native, localStorage on web). */
import { getItem, setItem } from "./storage";

export async function getFlag(key: string): Promise<boolean> {
  return (await getItem(key)) === "1";
}

export async function setFlag(key: string, on: boolean): Promise<void> {
  await setItem(key, on ? "1" : "0");
}
