/**
 * The browser demo on a desktop screen: on the web, in a window wider than
 * FRAME_MIN_WINDOW, the whole app runs inside a phone-sized column on a calm
 * sand backdrop, with the wordmark and two lines beside it (or above it when
 * the window is not wide enough for both). On native and on narrow web
 * windows it renders its children as they are.
 *
 * Everything that would place itself against the window uses the frame
 * instead: useAppFrame() gives the column's size (the tab bar, sheets, the
 * chart's height), and FrameModal puts dialogs and sheets inside the column
 * (react-native-web's Modal portals to the page body, which is the window).
 */
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { Modal, Platform, StyleSheet, useWindowDimensions, View, type ModalProps } from "react-native";
import { portal } from "./framePortal";
import { Lockup } from "../brand/Logo";
import { t as s } from "../strings";
import { color as C, radius, space } from "../theme/tokens";
import { T } from "./primitives";

/** Wider than this, a web window shows the phone column. */
export const FRAME_MIN_WINDOW = 520;
const FRAME_W = 430;
const FRAME_MAX_H = 900;
/** A window at least this tall shows the column as a floating phone (rounded, lifted); shorter, it runs edge to edge. */
const TALL = 700;
/** At least this wide, the words sit beside the phone; narrower, above it (when there is height to spare). */
const SIDE_BY_SIDE = 900;
const ABOVE_H = 120;

type Frame = { width: number; height: number; framed: boolean; host: HTMLElement | null };

const FrameContext = createContext<Frame | null>(null);

/** The size the app lays itself out in: the phone column on a desktop browser, else the window. */
export function useAppFrame(): { width: number; height: number; framed: boolean } {
  const win = useWindowDimensions();
  const f = useContext(FrameContext);
  return f ? { width: f.width, height: f.height, framed: f.framed } : { width: win.width, height: win.height, framed: false };
}

export function AppFrame({ children }: { children: ReactNode }) {
  const win = useWindowDimensions();
  const [host, setHost] = useState<HTMLElement | null>(null);
  // on the web a View's ref is its DOM element
  const hostRef = useCallback((el: unknown) => setHost((el as HTMLElement | null) ?? null), []);
  const framed = Platform.OS === "web" && win.width > FRAME_MIN_WINDOW;

  const side = framed && win.width >= SIDE_BY_SIDE;
  const tall = framed && win.height >= TALL;
  const above = framed && !side && win.height >= TALL + ABOVE_H;
  const gutter = tall ? space[6] : 0;
  const width = framed ? FRAME_W : win.width;
  const height = framed ? Math.min(FRAME_MAX_H, win.height - gutter * 2 - (above ? ABOVE_H : 0)) : win.height;

  // the same tree framed or not, so crossing the width threshold never remounts the app
  return (
    <View
      style={
        framed
          ? { flex: 1, backgroundColor: C.sand, flexDirection: side ? "row" : "column", alignItems: "center", justifyContent: "center", gap: side ? space[7] * 2 : space[4] }
          : { flex: 1 }
      }
    >
      {(side || above) && (
        <View style={{ gap: space[3], maxWidth: side ? 300 : FRAME_W, alignItems: side ? "flex-start" : "center" }}>
          <Lockup height={side ? 40 : 28} />
          <T step={side ? "subtitle" : "body"} weight="medium" style={{ textAlign: side ? "left" : "center" }}>
            {s("frame.line")}
          </T>
          <T step="small" tone={C.inkSoft} style={{ textAlign: side ? "left" : "center" }}>
            {s("frame.note")}
          </T>
        </View>
      )}
      <View
        ref={hostRef}
        style={
          framed
            ? [
                { width, height, overflow: "hidden", backgroundColor: C.paper },
                tall ? { borderRadius: radius.xl + 12, borderWidth: 1, borderColor: "rgba(29, 27, 42, 0.08)", boxShadow: "0px 24px 60px rgba(42, 34, 48, 0.18), 0px 4px 14px rgba(42, 34, 48, 0.08)" } : null,
              ]
            : { flex: 1 }
        }
      >
        <FrameContext.Provider value={{ width, height, framed, host }}>{children}</FrameContext.Provider>
      </View>
    </View>
  );
}

/**
 * A transparent Modal that stays inside the phone column on the web demo
 * (portalled into the column, covering it, Escape closes it); everywhere
 * else the plain Modal.
 */
export function FrameModal({ visible, onRequestClose, children, ...rest }: ModalProps & { children: ReactNode }) {
  const f = useContext(FrameContext);
  const host = f?.framed ? f.host : null;
  useEffect(() => {
    if (!host || !visible || !onRequestClose) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onRequestClose(e as never);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [host, visible, onRequestClose]);
  if (!host) {
    return (
      <Modal visible={visible} onRequestClose={onRequestClose} {...rest}>
        {children}
      </Modal>
    );
  }
  if (!visible) return null;
  return portal(<View style={[StyleSheet.absoluteFill, { zIndex: 1000 }]}>{children}</View>, host);
}
