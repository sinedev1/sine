/**
 * Things that sit over the page: the tooltip note, toasts, the confirm dialog
 * and the bottom sheet. They all move the same way (see lib/motion):
 * - arrivals: panels and toasts rise 12px and fade in over 640ms (rise ease),
 *   the tooltip 4px over 200ms; the sheet slides up from the bottom edge
 *   over 640ms; the scrim fades in over 320ms.
 * - exits: everything leaves over 320ms with the fall ease, then unmounts.
 * Nothing springs or scales. With reduced motion they appear and go in place.
 * Reanimated shared values: the motion runs on the UI thread.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AccessibilityInfo, KeyboardAvoidingView, PanResponder, Platform, Pressable, ScrollView, View } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon, type IconName } from "../brand/Icon";
import { t as s } from "../strings";
import { color as C, duration, elevation, radius, space, TOUCH } from "../theme/tokens";
import { LIFT, LIFT_SM, motion, sine } from "../lib/motion";
import { FrameModal, useAppFrame } from "./AppFrame";
import { Button, IconButton, ring, T } from "./primitives";

/**
 * A sheet's exit (320ms) plus a beat. iOS will not present a second Modal
 * while one is still leaving, so anything opened from inside a sheet waits
 * this long after the sheet is closed.
 */
export const SHEET_LEAVE_MS = 400;

/* ------------------------------------------------------------------ arrival and exit */

/**
 * One overlay's motion: `p` runs 0 to 1 as it arrives (over `ms`, rise ease)
 * and back to 0 as it leaves (320ms, fall ease); `scrim` does the same over
 * 320ms. `shown` stays true until the exit has finished, so a Modal can stay
 * up while its panel leaves.
 */
function useOverlay(visible: boolean, ms: number = duration.slow) {
  const reduced = useReducedMotion();
  const [shown, setShown] = useState(visible);
  const p = useSharedValue(0);
  const scrim = useSharedValue(0);
  const [prevVisible, setPrevVisible] = useState(visible);
  if (visible !== prevVisible) {
    setPrevVisible(visible);
    // arriving: mount now; leaving: stay until the exit is done (at once with reduced motion)
    if (visible) setShown(true);
    else if (reduced) setShown(false);
  }
  useEffect(() => {
    if (visible) {
      p.value = reduced ? 1 : withTiming(1, { duration: ms, easing: sine.rise });
      scrim.value = reduced ? 1 : withTiming(1, motion.fade);
      return;
    }
    if (reduced) {
      p.value = 0;
      scrim.value = 0;
      return;
    }
    scrim.value = withTiming(0, motion.leave);
    p.value = withTiming(0, motion.leave, (finished) => {
      if (finished) scheduleOnRN(setShown, false);
    });
  }, [visible, reduced, ms, p, scrim]);
  const scrimStyle = useAnimatedStyle(() => ({ opacity: scrim.value }));
  return { shown, p, scrimStyle, reduced };
}

/** Fade in and rise `lift` px with an overlay's progress (negative lifts come down from above). */
function useLift(p: ReturnType<typeof useOverlay>["p"], lift: number) {
  return useAnimatedStyle(() => ({ opacity: p.value, transform: [{ translateY: (1 - p.value) * lift }] }));
}

/* ------------------------------------------------------------------ tooltip */

type TipState = { id: string; text: string } | null;
const TipContext = createContext<{ open: TipState; toggle: (id: string, text: string) => void; close: () => void }>({
  open: null,
  toggle: () => {},
  close: () => {},
});

/**
 * On a phone the explanation is a note fixed along the bottom edge, 16px from the
 * sides and bottom (as the design's 640px rule). One note at a time.
 */
export function TipLayer({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<TipState>(null);
  const insets = useSafeAreaInsets();
  const toggle = useCallback((id: string, text: string) => {
    setOpen((o) => {
      if (o?.id === id) return null;
      AccessibilityInfo.announceForAccessibility(text);
      return { id, text };
    });
  }, []);
  const close = useCallback(() => setOpen(null), []);
  const value = useMemo(() => ({ open, toggle, close }), [open, toggle, close]);
  const tip = useOverlay(!!open, duration.quick);
  const anim = useLift(tip.p, LIFT_SM);
  // the last note's words stay while it fades out
  const [last, setLast] = useState("");
  if (open && open.text !== last) setLast(open.text);
  return (
    <TipContext.Provider value={value}>
      {children}
      <Animated.View
        pointerEvents={open ? "auto" : "none"}
        style={[
          {
            position: "absolute",
            left: space[4],
            right: space[4],
            bottom: space[4] + insets.bottom,
            zIndex: 30,
          },
          anim,
        ]}
      >
        <Pressable
          onPress={close}
          accessibilityRole="text"
          accessibilityHint="Tap to close"
          style={{
            paddingVertical: space[3],
            paddingHorizontal: space[4],
            borderRadius: radius.lg,
            backgroundColor: C.shell,
            ...elevation.floating,
          }}
        >
          <T step="small">{last}</T>
        </Pressable>
      </Animated.View>
    </TipContext.Provider>
  );
}

let tipSeq = 0;
/** A 28pt "i" after the word it explains. Tap toggles the note. */
export function Tip({ label, text }: { label: string; text: string }) {
  const { open, toggle } = useContext(TipContext);
  const [id] = useState(() => `tip-${++tipSeq}`);
  const isOpen = open?.id === id;
  return (
    <Pressable
      onPress={() => toggle(id, text)}
      hitSlop={(TOUCH - 28) / 2}
      accessibilityRole="button"
      accessibilityLabel={`About ${label.toLowerCase()}`}
      accessibilityState={{ expanded: isOpen }}
      style={(st) => [
        { width: 28, height: 28, marginVertical: -4, borderRadius: radius.round, alignItems: "center", justifyContent: "center" },
        ring((st as { focused?: boolean }).focused),
      ]}
    >
      {(st) => <Icon name="info" size={16} color={isOpen || (st as { hovered?: boolean }).hovered ? C.ink : C.inkSoft} />}
    </Pressable>
  );
}

/** A quiet sand tag (like "Practice only") that explains itself: a tap toggles the same bottom note as Tip. */
export function TipTag({ label, text }: { label: string; text: string }) {
  const { open, toggle } = useContext(TipContext);
  const [id] = useState(() => `tip-${++tipSeq}`);
  const isOpen = open?.id === id;
  return (
    <Pressable
      onPress={() => toggle(id, text)}
      hitSlop={{ top: (TOUCH - 22) / 2, bottom: (TOUCH - 22) / 2, left: 4, right: 4 }}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={text}
      accessibilityState={{ expanded: isOpen }}
      style={(st) => [
        { height: 22, flexDirection: "row", alignItems: "center", gap: 3, paddingLeft: space[2], paddingRight: 6, borderRadius: radius.round, backgroundColor: isOpen || st.pressed ? C.stone : C.sand },
        ring((st as { focused?: boolean }).focused),
      ]}
    >
      <T step="label" tone={C.inkSoft} numberOfLines={1}>
        {label}
      </T>
      <Icon name="info" size={12} color={C.inkSoft} />
    </Pressable>
  );
}

/* ------------------------------------------------------------------ toasts */

export type ToastTone = "plain" | "crest" | "trough";
export type ToastItem = { id: number; text: string; icon: IconName; tone: ToastTone };

const ToastContext = createContext<(t: Omit<ToastItem, "id">) => void>(() => {});
export const useToast = () => useContext(ToastContext);

const TOAST_DISC: Record<ToastTone, string> = { plain: C.hero, crest: C.crest, trough: C.trough };

function ToastView({ item, onDismiss, onGone }: { item: ToastItem & { leaving?: boolean }; onDismiss: () => void; onGone: () => void }) {
  const t = useOverlay(!item.leaving);
  // toasts sit at the top: they come down 12px into place
  const anim = useLift(t.p, -LIFT);
  const gone = useRef(onGone);
  useEffect(() => {
    gone.current = onGone;
  }, [onGone]);
  useEffect(() => {
    if (!t.shown) gone.current();
  }, [t.shown]);
  useEffect(() => {
    const id = setTimeout(onDismiss, 5200);
    return () => clearTimeout(id);
  }, [onDismiss]);
  return (
    <Animated.View
      pointerEvents={item.leaving ? "none" : "auto"}
      style={[
        {
          flexDirection: "row",
          alignItems: "center",
          gap: space[3],
          padding: space[3],
          borderRadius: radius.lg,
          backgroundColor: C.ink,
          ...elevation.floating,
        },
        anim,
      ]}
    >
      <View
        style={{
          width: 36,
          height: 36,
          borderRadius: radius.round,
          backgroundColor: TOAST_DISC[item.tone],
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Icon name={item.icon} size={22} color={C.paper} />
      </View>
      <T step="body" tone={C.paper} figures style={{ flex: 1 }}>
        {item.text}
      </T>
      <IconButton icon="close" iconSize={18} size={32} color={C.paper} hoverFill={C.hero} label={s("extra.dismiss")} onPress={onDismiss} />
    </Animated.View>
  );
}

export function ToastLayer({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<(ToastItem & { leaving?: boolean })[]>([]);
  const insets = useSafeAreaInsets();
  const seq = useRef(0);
  const push = useCallback((t: Omit<ToastItem, "id">) => {
    const item = { ...t, id: ++seq.current };
    setItems((xs) => [...xs, item].slice(-3));
    AccessibilityInfo.announceForAccessibility(t.text);
  }, []);
  // a dismissed toast leaves first (fall ease), then is removed
  const dismiss = useCallback((id: number) => setItems((xs) => xs.map((x) => (x.id === id && !x.leaving ? { ...x, leaving: true } : x))), []);
  const remove = useCallback((id: number) => setItems((xs) => xs.filter((x) => x.id !== id)), []);
  return (
    <ToastContext.Provider value={push}>
      {children}
      <View
        pointerEvents="box-none"
        accessibilityLiveRegion="polite"
        style={{
          position: "absolute",
          left: space[4],
          right: space[4],
          // at the top: the bottom edge holds the tab bar and the trade buttons
          top: space[2] + insets.top,
          maxWidth: 440,
          alignSelf: "center",
          gap: space[2],
          zIndex: 60,
        }}
      >
        {items.map((x) => (
          <ToastView key={x.id} item={x} onDismiss={() => dismiss(x.id)} onGone={() => remove(x.id)} />
        ))}
      </View>
    </ToastContext.Provider>
  );
}

/* ------------------------------------------------------------------ confirm dialog */

export type ConfirmTone = "crest" | "trough" | "hero";
const DIALOG_ICON: Record<ConfirmTone, { bg: string; fg: string }> = {
  crest: { bg: C.crestSoft, fg: C.crest },
  trough: { bg: C.troughSoft, fg: C.trough },
  hero: { bg: C.sand, fg: C.hero },
};

export function ConfirmDialog(p: {
  visible: boolean;
  title: string;
  body: string;
  note?: string;
  tone?: ConfirmTone;
  icon?: IconName;
  confirmLabel?: string;
  /** extra content between the body and the actions (figures, a check-in card) */
  children?: ReactNode;
  /** the confirm button cannot be used yet (e.g. waiting for the exact figures) */
  confirmDisabled?: boolean;
  /** a step is running: the confirm button shows this label and does nothing */
  busyLabel?: string | null;
  /** a plain sentence under the body when something went wrong */
  error?: string | null;
  /** replaces Cancel and Confirm (a dialog that must not be confirmed again) */
  actions?: ReactNode;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const tone = p.tone ?? "hero";
  const o = useOverlay(p.visible);
  const panel = useLift(o.p, LIFT);
  return (
    <FrameModal visible={o.shown} transparent animationType="none" onRequestClose={p.onCancel} statusBarTranslucent>
      <View style={{ flex: 1, justifyContent: "center", padding: space[4] }} pointerEvents={p.visible ? "auto" : "none"}>
        <Animated.View style={[{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: C.scrim }, o.scrimStyle]}>
          <Pressable style={{ flex: 1 }} onPress={p.onCancel} accessibilityLabel={s("btn.cancel")} accessible={false} />
        </Animated.View>
        <Animated.View
          accessibilityViewIsModal
          testID="confirm-dialog"
          accessibilityRole={Platform.OS === "web" ? undefined : "alert"}
          {...(Platform.OS === "web" ? { role: "dialog", "aria-modal": true, "aria-label": p.title } : {})}
          style={[
            {
              width: "100%",
              maxWidth: 520,
              maxHeight: "100%",
              alignSelf: "center",
              paddingTop: space[7],
              paddingHorizontal: space[6],
              paddingBottom: space[6],
              borderRadius: radius.xl,
              backgroundColor: C.paper,
              ...elevation.overlay,
            },
            panel,
          ]}
        >
          <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ flexGrow: 0 }} keyboardShouldPersistTaps="handled">
          {p.icon && (
            <View
              style={{
                width: 56,
                height: 56,
                borderRadius: radius.round,
                backgroundColor: DIALOG_ICON[tone].bg,
                alignItems: "center",
                justifyContent: "center",
                marginBottom: space[5],
              }}
            >
              <Icon name={p.icon} size={28} color={DIALOG_ICON[tone].fg} />
            </View>
          )}
          <T step="title" accessibilityRole="header">
            {p.title}
          </T>
          <T step="bodyL" tone={C.inkSoft} figures style={{ marginTop: space[4], marginBottom: p.note ? space[3] : space[6] }}>
            {p.body}
          </T>
          {p.note && (
            <T step="small" weight="medium" style={{ marginBottom: p.children ? space[4] : space[6] }}>
              {p.note}
            </T>
          )}
          {p.children && <View style={{ marginBottom: space[6], gap: space[4] }}>{p.children}</View>}
          </ScrollView>
          {p.error ? (
            <T step="small" weight="medium" tone={C.trough} style={{ marginBottom: space[4] }} accessibilityLiveRegion="polite">
              {p.error}
            </T>
          ) : null}
          {p.actions ? (
            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: space[3], flexWrap: "wrap" }}>{p.actions}</View>
          ) : (
          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: space[3], flexWrap: "wrap" }}>
            <Button label={s("btn.cancel")} tone="quiet" onPress={p.onCancel} />
            <Button
              label={p.busyLabel ?? p.confirmLabel ?? s("btn.confirm")}
              tone={tone}
              haptic="medium"
              disabled={!!p.confirmDisabled || !!p.busyLabel}
              onPress={() => {
                if (!p.confirmDisabled && !p.busyLabel) p.onConfirm();
              }}
            />
          </View>
          )}
        </Animated.View>
      </View>
    </FrameModal>
  );
}

/* ------------------------------------------------------------------ sheet */

/**
 * A sheet that slides up from the bottom edge: paper, lifted on the overlay
 * shadow (no outline), radius 28 on the top corners, a grabber, the same scrim as the dialog.
 * It slides back down when closed, and a downward swipe on its top closes it.
 * Scrolls when tall.
 */
export function Sheet(p: { visible: boolean; title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; testID?: string }) {
  const insets = useSafeAreaInsets();
  const { height: winH } = useAppFrame();
  // the Modal stays up while the sheet slides out
  const o = useOverlay(p.visible);
  const drag = useSharedValue(0);
  const closeRef = useRef(p.onClose);
  useEffect(() => {
    closeRef.current = p.onClose;
  }, [p.onClose]);
  useEffect(() => {
    if (p.visible) drag.value = 0;
  }, [p.visible, drag]);

  // a downward swipe on the top closes it; a short one settles back (200ms, swell)
  const swipe = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_e, g) => g.dy > 6 && Math.abs(g.dy) > Math.abs(g.dx),
        onPanResponderMove: (_e, g) => drag.set(Math.max(0, g.dy)),
        onPanResponderRelease: (_e, g) => {
          if (g.dy > 90 || g.vy > 0.9) closeRef.current();
          else drag.set(withTiming(0, motion.colour));
        },
        onPanResponderTerminate: () => drag.set(withTiming(0, motion.colour)),
      }),
    [drag],
  );

  // slides the whole way up from the bottom edge (or just appears with reduced motion)
  const { p: progress, reduced } = o;
  const panel = useAnimatedStyle(() => ({ transform: [{ translateY: (1 - progress.value) * (reduced ? 0 : winH) + drag.value }] }));

  return (
    <FrameModal visible={o.shown} transparent animationType="none" onRequestClose={p.onClose} statusBarTranslucent>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1, justifyContent: "flex-end" }} pointerEvents={p.visible ? "auto" : "none"}>
        <Animated.View style={[{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: C.scrim }, o.scrimStyle]}>
          <Pressable style={{ flex: 1 }} onPress={p.onClose} accessible={false} />
        </Animated.View>
        <Animated.View
          testID={p.testID}
          accessibilityViewIsModal
          {...(Platform.OS === "web" ? { role: "dialog", "aria-modal": true, "aria-label": p.title } : {})}
          style={[
            {
              maxHeight: "92%",
              width: "100%",
              maxWidth: 640,
              alignSelf: "center",
              borderTopLeftRadius: radius.xl,
              borderTopRightRadius: radius.xl,
              backgroundColor: C.paper,
              ...elevation.overlay,
              shadowOffset: { width: 0, height: -8 },
            },
            panel,
          ]}
        >
          <View {...swipe.panHandlers}>
            <View style={{ alignItems: "center", paddingTop: space[2] }} accessible={false}>
              <View style={{ width: 36, height: 5, borderRadius: radius.round, backgroundColor: C.stone }} />
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: space[3], paddingTop: space[3], paddingHorizontal: space[5], paddingBottom: space[3] }}>
              <T step="subtitle" accessibilityRole="header" style={{ flex: 1 }}>
                {p.title}
              </T>
              <IconButton icon="close" label={s("extra.dismiss")} onPress={p.onClose} />
            </View>
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: space[5], paddingBottom: space[4] + (p.footer ? 0 : insets.bottom) }}>
            {p.children}
          </ScrollView>
          {p.footer && (
            <View style={{ paddingHorizontal: space[5], paddingTop: space[3], paddingBottom: space[5] + insets.bottom, borderTopWidth: 1, borderTopColor: C.stone }}>
              {p.footer}
            </View>
          )}
        </Animated.View>
      </KeyboardAvoidingView>
    </FrameModal>
  );
}
