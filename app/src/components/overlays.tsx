/**
 * Things that sit over the page: the tooltip note, toasts and the confirm dialog.
 * Arrivals rise 12px (tooltips 4px) with the rise ease; nothing springs.
 * With reduced motion they appear without moving.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AccessibilityInfo, Animated, Modal, Platform, Pressable, View, type ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon, type IconName } from "../brand/Icon";
import { t as s } from "../strings";
import { color as C, duration, ease, nativeDriver, radius, space, TOUCH } from "../theme/tokens";
import { useReducedMotion } from "../lib/hooks";
import { Button, IconButton, ring, T } from "./primitives";

/* ------------------------------------------------------------------ arrival */

function useArrival(visible: boolean, rise: number, ms: number) {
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
    transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [reduced ? 0 : rise, 0] }) }],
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
  const anim = useArrival(true, 12, duration.slow);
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
          bottom: space[4] + insets.bottom,
          maxWidth: 440,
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
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const tone = p.tone ?? "hero";
  const reduced = useReducedMotion();
  const scrim = useRef(new Animated.Value(0)).current;
  const panel = useArrival(p.visible, 12, duration.slow);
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
          accessibilityRole={Platform.OS === "web" ? undefined : "alert"}
          {...(Platform.OS === "web" ? { role: "dialog", "aria-modal": true, "aria-label": p.title } : {})}
          style={[
            {
              width: "100%",
              maxWidth: 520,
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
            <T step="small" weight="medium" style={{ marginBottom: space[6] }}>
              {p.note}
            </T>
          )}
          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: space[3], flexWrap: "wrap" }}>
            <Button label={s("btn.cancel")} tone="quiet" onPress={p.onCancel} />
            <Button label={p.confirmLabel ?? s("btn.confirm")} tone={tone} onPress={p.onConfirm} />
          </View>
        </Animated.View>
      </View>
    </Modal>
  );
}
