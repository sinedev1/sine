import { useEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";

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

/** A clock that ticks every `ms`. */
export function useNow(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

/**
 * A font size that fits `text` on one line in `width` points: `max` when it
 * fits, else smaller, never under `min`. For the web, where
 * adjustsFontSizeToFit does nothing; native keeps that too. `em` is a
 * generous average glyph width for figures in the brand face.
 */
export function fitFontSize(text: string, width: number, max: number, min: number, em = 0.62): number {
  if (!(width > 0) || text.length === 0) return max;
  return Math.max(min, Math.min(max, Math.floor(width / (text.length * em))));
}
