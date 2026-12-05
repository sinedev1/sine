/**
 * Things that sit over the page: the tooltip note, toasts and the confirm dialog.
 * Arrivals rise 12px (tooltips 4px) with the rise ease; nothing springs.
 * With reduced motion they appear without moving.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AccessibilityInfo, Animated, KeyboardAvoidingView, Modal, PanResponder, Platform, Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon, type IconName } from "../brand/Icon";
import { t as s } from "../strings";
import { color as C, duration, ease, nativeDriver, radius, space, TOUCH } from "../theme/tokens";
import { useReducedMotion } from "../lib/hooks";
import { Button, IconButton, ring, T } from "./primitives";

/* ------------------------------------------------------------------ arrival */

function useArrival(visible: boolean, rise: number, ms: number, from = 1) {
  const reduced = useReducedMotion();
  const v = useRef(new Animated.Value(visible ? 1 : 0)).current;
  useEffect(() => {
    Animated.timing(v, {
      toValue: visible ? 1 : 0,
      duration: reduced ? 1 : visible ? ms : duration.quick,
      easing: visible ? ease.rise : ease.fall,
      useNativeDriver: nativeDriver,
    }).start();
  }, [visible, reduced, ms, v]);
  return {
    opacity: v,
    transform: [
      { translateY: v.interpolate({ inputRange: [0, 1], outputRange: [reduced ? 0 : rise, 0] }) },
      { scale: v.interpolate({ inputRange: [0, 1], outputRange: [reduced ? 1 : from, 1] }) },
    ],
  };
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
  const anim = useArrival(!!open, 4, duration.quick);
  const last = useRef("");
  if (open) last.current = open.text;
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
            borderWidth: 1,
            borderColor: C.ink,
            borderRadius: radius.md,
            backgroundColor: C.shell,
          }}
        >
          <T step="small">{last.current}</T>
        </Pressable>
      </Animated.View>
    </TipContext.Provider>
  );
}

let tipSeq = 0;
/** A 28pt "i" after the word it explains. Tap toggles the note. */
export function Tip({ label, text }: { label: string; text: string }) {
  const { open, toggle } = useContext(TipContext);
  const id = useRef(`tip-${++tipSeq}`).current;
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

/* ------------------------------------------------------------------ toasts */

export type ToastTone = "plain" | "crest" | "trough";
export type ToastItem = { id: number; text: string; icon: IconName; tone: ToastTone };

const ToastContext = createContext<(t: Omit<ToastItem, "id">) => void>(() => {});
export const useToast = () => useContext(ToastContext);

const TOAST_DISC: Record<ToastTone, string> = { plain: C.hero, crest: C.crest, trough: C.trough };

function ToastView({ item, onDismiss }: { item: ToastItem; onDismiss: () => void }) {
  const anim = useArrival(true, -12, duration.slow);
  useEffect(() => {
    const id = setTimeout(onDismiss, 5200);
    return () => clearTimeout(id);
  }, [onDismiss]);
  return (
    <Animated.View
      style={[
        {
          flexDirection: "row",
          alignItems: "center",
          gap: space[3],
          padding: space[3],
          borderRadius: radius.md,
          backgroundColor: C.ink,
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
  const [items, setItems] = useState<ToastItem[]>([]);
  const insets = useSafeAreaInsets();
  const seq = useRef(0);
  const push = useCallback((t: Omit<ToastItem, "id">) => {
    const item = { ...t, id: ++seq.current };
    setItems((xs) => [...xs, item].slice(-3));
    AccessibilityInfo.announceForAccessibility(t.text);
  }, []);
  const dismiss = useCallback((id: number) => setItems((xs) => xs.filter((x) => x.id !== id)), []);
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
          <ToastView key={x.id} item={x} onDismiss={() => dismiss(x.id)} />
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
  const reduced = useReducedMotion();
  const scrim = useRef(new Animated.Value(0)).current;
  // the dialog grows in a little as it rises: 96 to 100 percent
  const panel = useArrival(p.visible, 12, duration.base, 0.96);
  useEffect(() => {
    if (!p.visible) return;
    scrim.setValue(0);
    Animated.timing(scrim, {
      toValue: 1,
      duration: reduced ? 1 : duration.base,
      easing: ease.rise,
      useNativeDriver: nativeDriver,
    }).start();
  }, [p.visible, reduced, scrim]);
  return (
    <Modal visible={p.visible} transparent animationType="none" onRequestClose={p.onCancel} statusBarTranslucent>
      <View style={{ flex: 1, justifyContent: "center", padding: space[4] }}>
        <Animated.View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: C.scrim, opacity: scrim }}>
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
              borderWidth: 1,
              borderColor: C.ink,
              borderRadius: radius.lg,
              backgroundColor: C.paper,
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
    </Modal>
  );
}

/* ------------------------------------------------------------------ sheet */

/**
 * A sheet that slides up from the bottom edge: paper, ink hairline on top,
 * radius 20 on the top corners, a grabber, the same scrim as the dialog.
 * It slides back down when closed, and a downward swipe on its top closes it.
 * Scrolls when tall.
 */
export function Sheet(p: { visible: boolean; title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; testID?: string }) {
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const { height: winH } = useWindowDimensions();
  // the Modal stays up while the sheet slides out
  const [shown, setShown] = useState(p.visible);
  // 0 open, 1 off screen
  const off = useRef(new Animated.Value(1)).current;
  const drag = useRef(new Animated.Value(0)).current;
  const closeRef = useRef(p.onClose);
  closeRef.current = p.onClose;

  useEffect(() => {
    if (p.visible) {
      setShown(true);
      drag.setValue(0);
      Animated.timing(off, { toValue: 0, duration: reduced ? 1 : duration.base + 60, easing: ease.rise, useNativeDriver: nativeDriver }).start();
    } else {
      Animated.timing(off, { toValue: 1, duration: reduced ? 1 : duration.quick + 40, easing: ease.fall, useNativeDriver: nativeDriver }).start(({ finished }) => {
        if (finished) setShown(false);
      });
    }
  }, [p.visible, reduced, off, drag]);

  const swipe = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_e, g) => g.dy > 6 && Math.abs(g.dy) > Math.abs(g.dx),
      onPanResponderMove: (_e, g) => drag.setValue(Math.max(0, g.dy)),
      onPanResponderRelease: (_e, g) => {
        if (g.dy > 90 || g.vy > 0.9) closeRef.current();
        else Animated.timing(drag, { toValue: 0, duration: duration.quick, easing: ease.swell, useNativeDriver: nativeDriver }).start();
      },
      onPanResponderTerminate: () => Animated.timing(drag, { toValue: 0, duration: duration.quick, useNativeDriver: nativeDriver }).start(),
    }),
  ).current;

  const translateY = Animated.add(off.interpolate({ inputRange: [0, 1], outputRange: [0, winH] }), drag);
  const scrimOpacity = off.interpolate({ inputRange: [0, 1], outputRange: [1, 0] });

  return (
    <Modal visible={shown} transparent animationType="none" onRequestClose={p.onClose} statusBarTranslucent>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1, justifyContent: "flex-end" }}>
        <Animated.View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: C.scrim, opacity: scrimOpacity }}>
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
              borderTopWidth: 1,
              borderLeftWidth: 1,
              borderRightWidth: 1,
              borderColor: C.ink,
              borderTopLeftRadius: radius.lg,
              borderTopRightRadius: radius.lg,
              backgroundColor: C.paper,
            },
            { transform: [{ translateY }] },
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
    </Modal>
  );
}
