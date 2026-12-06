/**
 * The playbook editor, one sheet, quick to fill: a name, "When I take it"
 * (one text field), "I'm wrong if" (the same simple choices as the plan step:
 * it moves N% against me, N hours or days pass, or own words), the expected
 * hold and an optional leverage ceiling. Editing shows "Archive this
 * playbook" under the fields. Used by the Playbooks screen and by the plan
 * step after an order ("Save a setup you reuse").
 */
import { useState, type ReactNode } from "react";
import { View } from "react-native";
import { archivePlaybook, draftFrom, draftInput, durationText, ENTRY_MAX, NAME_MAX, savePlaybook, type Draft, type Playbook, type TimeUnit, type WrongKind } from "../api/playbooks";
import { LimitStepper } from "./AccountControls";
import { Choice, TextField } from "./controls";
import { ConfirmDialog, Sheet, useToast } from "./overlays";
import { Button, LinkButton, T } from "./primitives";
import { haptic } from "../lib/motion";
import { t as s } from "../strings";
import { color as C, space } from "../theme/tokens";
import { tradeMessage } from "../trading/messages";

const HOLDS = [4, 24, 72, 168, 720];
const CEILINGS = [2, 3, 5, 10, 20];

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <View style={{ gap: space[2] }}>
      <T step="small" weight="medium" tone={C.inkSoft} accessibilityRole="header">
        {label}
      </T>
      {children}
    </View>
  );
}

export function PlaybookEditor({
  visible,
  playbook,
  userKey,
  onClose,
  onSaved,
}: {
  visible: boolean;
  /** null: a new playbook */
  playbook: Playbook | null;
  /** the account the playbooks belong to */
  userKey: string;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const toast = useToast();
  const [d, setD] = useState<Draft>(() => draftFrom(playbook));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [archiveAsk, setArchiveAsk] = useState(false);

  // a fresh draft each time the sheet opens (adjusted while rendering, not in an effect)
  const [shownFor, setShownFor] = useState({ visible, playbook });
  if (shownFor.visible !== visible || shownFor.playbook !== playbook) {
    setShownFor({ visible, playbook });
    if (visible) {
      setD(draftFrom(playbook));
      setError(null);
      setBusy(false);
    }
  }

  const set = (p: Partial<Draft>) => setD((x) => ({ ...x, ...p }));
  const input = draftInput(d);

  const save = async () => {
    if (!input || busy) {
      haptic.error();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await savePlaybook(userKey, input, playbook?.id);
      haptic.success();
      toast({ text: s("pb.saved"), icon: "check", tone: "plain" });
      onSaved?.();
      onClose();
    } catch (e) {
      setError(tradeMessage(e));
      haptic.error();
    } finally {
      setBusy(false);
    }
  };

  const archive = async () => {
    if (!playbook || busy) return;
    setBusy(true);
    try {
      await archivePlaybook(userKey, playbook.id);
      setArchiveAsk(false);
      toast({ text: s("pb.archived"), icon: "check", tone: "plain" });
      onClose();
    } catch (e) {
      setArchiveAsk(false);
      setError(tradeMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const holdOptions = [{ value: 0, label: s("pb.notSet") }, ...[...new Set([...HOLDS, ...(d.holdHours && !HOLDS.includes(d.holdHours) ? [d.holdHours] : [])])].sort((a, b) => a - b).map((h) => ({ value: h, label: durationText(h) }))];
  const ceilingOptions = [{ value: 0, label: s("pb.none") }, ...[...new Set([...CEILINGS, ...(d.maxLeverage && !CEILINGS.includes(d.maxLeverage) ? [d.maxLeverage] : [])])].sort((a, b) => a - b).map((x) => ({ value: x, label: `${x}×` }))];

  return (
    <>
      <Sheet
        visible={visible}
        title={playbook ? s("pb.edit") : s("pb.new")}
        onClose={onClose}
        testID="playbook-editor"
        footer={
          <View style={{ gap: space[2] }}>
            {error ? (
              <T step="small" weight="medium" tone={C.trough} accessibilityLiveRegion="polite">
                {error}
              </T>
            ) : null}
            <Button big tone="hero" label={busy ? s("pb.saving") : s("pb.save")} disabled={!input} onPress={() => void save()} />
          </View>
        }
      >
        <View style={{ gap: space[5] }}>
          <Field label={s("pb.name")}>
            <TextField testID="pb-name" value={d.name} onChangeText={(v) => set({ name: v })} placeholder={s("pb.namePh")} maxLength={NAME_MAX} accessibilityLabel={s("pb.name")} returnKeyType="next" />
          </Field>
          <Field label={s("pb.entry")}>
            <TextField testID="pb-entry" multiline value={d.entry} onChangeText={(v) => set({ entry: v })} placeholder={s("pb.entryPh")} maxLength={ENTRY_MAX} accessibilityLabel={s("pb.entry")} />
          </Field>
          <Field label={s("pb.wrong")}>
            <Choice<WrongKind>
              label={s("pb.wrong")}
              value={d.wrongKind}
              onChange={(v) => set({ wrongKind: v })}
              options={[
                { value: "move", label: s("pb.kindMove") },
                { value: "time", label: s("pb.kindTime") },
                { value: "own", label: s("pb.kindOwn") },
              ]}
            />
            {d.wrongKind === "move" ? (
              <Row label={s("pb.howFar")}>
                <LimitStepper value={d.movePct} onChange={(v) => set({ movePct: v })} step={1} min={1} max={50} format={(v) => `${v}%`} label={s("pb.howFar")} />
              </Row>
            ) : d.wrongKind === "time" ? (
              <Row
                label={s("pb.howLong")}
                lead={
                  <Choice<TimeUnit>
                    label={s("pb.howLong")}
                    value={d.timeUnit}
                    onChange={(v) => set({ timeUnit: v, timeN: v === "days" ? Math.max(1, Math.round(d.timeN / 24)) || 1 : Math.min(72, d.timeN * 24) })}
                    options={[
                      { value: "hours", label: s("pb.unitHours") },
                      { value: "days", label: s("pb.unitDays") },
                    ]}
                  />
                }
              >
                <LimitStepper value={d.timeN} onChange={(v) => set({ timeN: v })} step={1} min={1} max={d.timeUnit === "days" ? 90 : 72} format={(v) => String(v)} label={s("pb.howLong")} />
              </Row>
            ) : (
              <TextField testID="pb-own" value={d.ownText} onChangeText={(v) => set({ ownText: v })} placeholder={s("pb.ownPh")} maxLength={500} accessibilityLabel={s("pb.kindOwn")} />
            )}
          </Field>
          <Field label={s("pb.hold")}>
            <Choice<number> label={s("pb.hold")} value={d.holdHours ?? 0} onChange={(v) => set({ holdHours: v || null })} options={holdOptions} />
          </Field>
          <Field label={s("pb.maxLev")}>
            <Choice<number> label={s("pb.maxLev")} value={d.maxLeverage ?? 0} onChange={(v) => set({ maxLeverage: v || null })} options={ceilingOptions} />
          </Field>
          {playbook ? (
            <View style={{ minHeight: 44, justifyContent: "center" }}>
              <LinkButton label={s("pb.archive")} onPress={() => setArchiveAsk(true)} />
            </View>
          ) : null}
        </View>
      </Sheet>
      <ConfirmDialog
        visible={archiveAsk}
        title={s("pb.archiveTitle")}
        body={s("pb.archiveBody")}
        icon="history"
        confirmLabel={s("pb.archiveConfirm")}
        busyLabel={busy ? s("pb.saving") : null}
        onConfirm={() => void archive()}
        onCancel={() => setArchiveAsk(false)}
      />
    </>
  );
}

/** A setting under a choice: an optional lead on the left, the control on the right. */
function Row({ label, lead, children }: { label: string; lead?: ReactNode; children: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space[3], minHeight: 44 }}>
      {lead ?? (
        <T step="body" tone={C.ink}>
          {label}
        </T>
      )}
      {children}
    </View>
  );
}
