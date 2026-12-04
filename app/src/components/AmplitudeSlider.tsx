/**
 * The amplitude control. The track is a true sine that grows taller as the
 * value rises (crest height 3 at 1x, 33 at 20x); the thumb is a rider dot on
 * the curve (sineAt). Drag anywhere on the drawing; screen readers adjust it
 * with swipe up and down; on web the arrow keys work. The wave travels right,
 * one period every 16 seconds, and holds still with reduced motion.
 */
import { useEffect, useRef, useState, type ComponentRef } from "react";
import { PanResponder, Platform, View, type GestureResponderEvent } from "react-native";
import Svg, { ClipPath, Circle, Defs, Line, Path, Rect, Text as SvgText } from "react-native-svg";
import { sineAt, sinePath } from "../brand/wave";
import { t as s } from "../strings";
import { color as C, font, radius } from "../theme/tokens";
import { MAX_AMPLITUDE, MIN_AMPLITUDE, type Side } from "../lib/trading";
import { useReducedMotion } from "../lib/hooks";

const VB = { w: 360, h: 94 };
const PAD = 14;
const CY = 42;
const WAVELENGTH = 60;
const TICKS = [1, 5, 10, 15, 20];

export const crestHeight = (v: number) => 3 + ((v - MIN_AMPLITUDE) / (MAX_AMPLITUDE - MIN_AMPLITUDE)) * 30;

const clampValue = (v: number) => Math.max(MIN_AMPLITUDE, Math.min(MAX_AMPLITUDE, Math.round(v)));

/** Phase for the travelling wave, about 30 frames a second. */
function useTravel(on: boolean): number {
  const [phase, setPhase] = useState(0);
  useEffect(() => {
    if (!on) {
      setPhase(0);
      return;
    }
    let raf = 0;
    let last = 0;
    const loop = (t: number) => {
      if (t - last > 33) {
        last = t;
        setPhase((-2 * Math.PI * (t % 16000)) / 16000);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [on]);
  return phase;
}

export function AmplitudeSlider({
  value,
  onChange,
  side,
  accessibilityLabel = s("extra.amplitudeShort"),
}: {
  value: number;
  onChange: (v: number) => void;
  side: Side;
  accessibilityLabel?: string;
}) {
  const reduced = useReducedMotion();
  const phase = useTravel(!reduced);
  const [focused, setFocused] = useState(false);
  const box = useRef<ComponentRef<typeof View>>(null);
  const origin = useRef({ x: 0, w: 1 });
  const valueRef = useRef(value);
  valueRef.current = value;
  const changeRef = useRef(onChange);
  changeRef.current = onChange;

  const fromPageX = (pageX: number) => {
    const { x, w } = origin.current;
    const vbX = ((pageX - x) / w) * VB.w;
    const frac = (vbX - PAD) / (VB.w - 2 * PAD);
    const v = clampValue(MIN_AMPLITUDE + frac * (MAX_AMPLITUDE - MIN_AMPLITUDE));
    if (v !== valueRef.current) changeRef.current(v);
  };

  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (e: GestureResponderEvent) => {
        const pageX = e.nativeEvent.pageX;
        box.current?.measureInWindow((x: number, _y: number, w: number) => {
          origin.current = { x, w: w || 1 };
          fromPageX(pageX);
        });
      },
      onPanResponderMove: (_e, g) => fromPageX(g.moveX),
    }),
  ).current;

  const A = crestHeight(value);
  const x0 = PAD;
  const x1 = VB.w - PAD;
  const frac = (value - MIN_AMPLITUDE) / (MAX_AMPLITUDE - MIN_AMPLITUDE);
  const tx = x0 + frac * (x1 - x0);
  const wave = { x0, x1, y: CY, amplitude: A, wavelength: WAVELENGTH, phase };
  const d = sinePath(wave);
  const thumb = sineAt(wave, tx);
  const tone = side === "crest" ? C.crest : C.trough;

  const webKeys =
    Platform.OS === "web"
      ? {
          tabIndex: 0,
          onKeyDown: (e: { key: string; preventDefault: () => void }) => {
            const step: Record<string, number> = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 5, PageDown: -5 };
            if (e.key in step) {
              e.preventDefault();
              onChange(clampValue(value + step[e.key]));
            } else if (e.key === "Home") onChange(MIN_AMPLITUDE);
            else if (e.key === "End") onChange(MAX_AMPLITUDE);
          },
          onFocus: () => setFocused(true),
          onBlur: () => setFocused(false),
          role: "slider",
          "aria-valuemin": MIN_AMPLITUDE,
          "aria-valuemax": MAX_AMPLITUDE,
          "aria-valuenow": value,
          "aria-valuetext": `${value}× amplitude`,
        }
      : {};

  return (
    <View
      ref={box}
      {...pan.panHandlers}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={accessibilityLabel}
      accessibilityValue={{ min: MIN_AMPLITUDE, max: MAX_AMPLITUDE, now: value, text: `${value}× amplitude` }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(e) => {
        if (e.nativeEvent.actionName === "increment") onChange(clampValue(value + 1));
        if (e.nativeEvent.actionName === "decrement") onChange(clampValue(value - 1));
      }}
      {...(webKeys as object)}
      style={[
        { width: "100%", aspectRatio: VB.w / VB.h, borderRadius: radius.md },
        Platform.OS === "web" ? ({ cursor: "pointer", touchAction: "none", userSelect: "none" } as object) : null,
        focused ? ({ outlineStyle: "solid", outlineWidth: 3, outlineColor: C.hero, outlineOffset: 4 } as object) : null,
      ]}
    >
      <Svg width="100%" height="100%" viewBox={`0 0 ${VB.w} ${VB.h}`} pointerEvents="none">
        <Defs>
          <ClipPath id={`amp-clip-${side}`}>
            <Rect x={0} y={0} width={tx} height={VB.h} />
          </ClipPath>
        </Defs>
        <Line x1={x0} x2={x1} y1={CY} y2={CY} stroke={C.stone} strokeWidth={1} strokeDasharray="2 5" />
        <Path d={d} fill="none" stroke={C.stone} strokeWidth={3} strokeLinecap="round" />
        <Path d={d} fill="none" stroke={tone} strokeWidth={3} strokeLinecap="round" clipPath={`url(#amp-clip-${side})`} />
        <Circle cx={tx} cy={thumb.y} r={10} fill={tone} stroke={C.sand} strokeWidth={3} />
        {TICKS.map((v) => {
          const x = x0 + ((v - MIN_AMPLITUDE) / (MAX_AMPLITUDE - MIN_AMPLITUDE)) * (x1 - x0);
          const on = v === value;
          return (
            <SvgText
              key={v}
              x={x}
              y={VB.h - 2}
              fontSize={13}
              fontFamily={on ? font.semibold : font.regular}
              fill={on ? C.ink : C.inkSoft}
              textAnchor={v === 1 ? "start" : v === 20 ? "end" : "middle"}
              fontFeatureSettings="'tnum'"
            >
              {`${v}×`}
            </SvgText>
          );
        })}
      </Svg>
    </View>
  );
}
