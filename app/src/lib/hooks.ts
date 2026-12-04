import { useEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";
import { getFlag, setFlag } from "./prefs";

/** The OS reduced-motion setting, live. */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    let alive = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((v) => alive && setReduced(v))
      .catch(() => {});
    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduced);
    return () => {
      alive = false;
      sub.remove();
    };
  }, []);
  return reduced;
}

/**
 * True on the first visit, so the sine word is paired with the usual one:
 * "Crest (long)". Marked as seen for the next launch.
 */
export function useFirstView(): boolean {
  const [first, setFirst] = useState(true);
  useEffect(() => {
    getFlag("vocabSeen").then((seen) => {
      if (seen) setFirst(false);
      else setFlag("vocabSeen", true);
    });
  }, []);
  return first;
}

/** A clock that ticks every `ms`. */
export function useNow(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}
