/**
 * Settings: every switch from GET /settings, saved with PUT /settings as it
 * changes (any subset; trigger thresholds merge per trigger). Hide numbers has
 * three levels and is honoured across the app with a one-tap reveal.
 */
import { router } from "expo-router";
import { View } from "react-native";
import type { Settings, SettingsUpdate, TriggerKind } from "../api/types";
import { Choice, Page, SectionTitle, SettingRow, Stepper, Toggle } from "../components/controls";
import { useToast } from "../components/overlays";
import { Button, LinkButton, T } from "../components/primitives";
import { Loading } from "../components/status";
import { useSession } from "../session/SessionProvider";
import { t as s, type StringKey } from "../strings";
import { color as C, space } from "../theme/tokens";

const pct = (v: number) => `${v}%`;
const QUIET = [
  { value: "22:00-07:00", label: "22:00 to 07:00" },
  { value: "23:00-08:00", label: "23:00 to 08:00" },
  { value: "00:00-09:00", label: "00:00 to 09:00" },
];

type Threshold = { field: string; label: StringKey; step: number; min: number; max: number; format: (v: number) => string };
const TRIGGERS: { kind: TriggerKind; label: StringKey; line: StringKey; thresholds?: Threshold[] }[] = [
  { kind: "invalidation_hit", label: "settings.t.invalidation", line: "settings.t.invalidationLine" },
  {
    kind: "liq_distance",
    label: "settings.t.liq",
    line: "settings.t.liqLine",
    thresholds: [
      { field: "warn_pct", label: "settings.t.liqWarn", step: 1, min: 2, max: 50, format: pct },
      { field: "critical_pct", label: "settings.t.liqCritical", step: 1, min: 1, max: 30, format: pct },
    ],
  },
  { kind: "abnormal_move", label: "settings.t.abnormal", line: "settings.t.abnormalLine", thresholds: [{ field: "sigma", label: "settings.t.sigma", step: 0.5, min: 1, max: 5, format: (v) => `${v}σ` }] },
  { kind: "funding_extreme", label: "settings.t.funding", line: "settings.t.fundingLine", thresholds: [{ field: "percentile", label: "settings.t.percentile", step: 5, min: 50, max: 99, format: (v) => `${v}th` }] },
  { kind: "oi_shift", label: "settings.t.oi", line: "settings.t.oiLine", thresholds: [{ field: "change_1h_pct", label: "settings.t.oiChange", step: 1, min: 1, max: 50, format: pct }] },
  { kind: "horizon_reached", label: "settings.t.horizon", line: "settings.t.horizonLine" },
  { kind: "close_in_drawdown", label: "settings.t.checkin", line: "settings.t.checkinLine", thresholds: [{ field: "min_loss_pct", label: "settings.t.minLoss", step: 1, min: 0, max: 90, format: pct }] },
  { kind: "overtrading", label: "settings.t.overtrading", line: "settings.t.overtradingLine", thresholds: [{ field: "min_trades", label: "settings.t.minTrades", step: 1, min: 2, max: 50, format: (v) => `${v}` }] },
  { kind: "normal_move", label: "settings.t.normal", line: "settings.t.normalLine" },
];

export default function SettingsScreen() {
  const { status, settings, updateSettings, kind, wallet, signOut, revealed, setRevealed } = useSession();
  const toast = useToast();

  const save = (u: SettingsUpdate) =>
    updateSettings(u).catch(() => toast({ text: s("settings.saveFailed"), icon: "info", tone: "plain" }));

  if (status !== "signedIn") {
    return (
      <Page title={s("nav.settings")} line={s("settings.signedOut")}>
        <View style={{ marginTop: space[5] }}>
          <Button tone="hero" label={s("acct.signIn")} onPress={() => router.push("/welcome")} />
        </View>
      </Page>
    );
  }
  if (!settings) {
    return (
      <Page title={s("nav.settings")}>
        <Loading line={s("settings.loading")} />
      </Page>
    );
  }

  const off = !settings.agent_enabled;
  const trig = settings.triggers as unknown as Record<string, Record<string, number | boolean>>;
  const quietKey = settings.quiet_hours ? `${settings.quiet_hours.start}-${settings.quiet_hours.end}` : null;
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

  return (
    <Page title={s("nav.settings")} line={s("settings.line")} testID="settings">
      {/* hide numbers */}
      <SectionTitle title={s("settings.hideTitle")} line={s("settings.hideLine")} />
      <Choice<Settings["hide_pnl"]>
        label={s("settings.hideTitle")}
        value={settings.hide_pnl}
        onChange={(v) => {
          setRevealed(false);
          save({ hide_pnl: v });
        }}
        options={[
          { value: "show", label: s("settings.hideShow") },
          { value: "positions", label: s("settings.hidePositions") },
          { value: "all", label: s("settings.hideAll") },
        ]}
      />
      <T step="small" tone={C.inkSoft} style={{ marginTop: space[3] }}>
        {s(settings.hide_pnl === "show" ? "settings.hideShowLine" : settings.hide_pnl === "positions" ? "settings.hidePositionsLine" : "settings.hideAllLine")}
      </T>
      {settings.hide_pnl !== "show" && revealed && (
        <View style={{ marginTop: space[2] }}>
          <LinkButton label={s("hide.hideAgain")} onPress={() => setRevealed(false)} />
        </View>
      )}

      {/* recap */}
      <SectionTitle title={s("settings.recapTitle")} line={s("settings.recapLine")} />
      <Choice<Settings["digest_cadence"]>
        label={s("settings.recapTitle")}
        value={settings.digest_cadence}
        onChange={(v) => save({ digest_cadence: v })}
        options={[
          { value: "daily", label: s("settings.recapDaily") },
          { value: "weekly", label: s("settings.recapWeekly") },
          { value: "off", label: s("settings.recapOff") },
        ]}
      />

      {/* the agent */}
      <SectionTitle title={s("settings.agentTitle")} line={s("settings.agentLine")} />
      <SettingRow
        label={s("settings.agentOn")}
        line={s("settings.agentOnLine")}
        control={<Toggle label={s("settings.agentOn")} value={settings.agent_enabled} onChange={(v) => save({ agent_enabled: v })} />}
      />
      <SettingRow
        label={s("settings.checkins")}
        line={s("settings.checkinsLine")}
        control={<Toggle label={s("settings.checkins")} disabled={off} value={settings.checkins_enabled} onChange={(v) => save({ checkins_enabled: v })} />}
      />
      <SettingRow
        label={s("settings.notify")}
        line={s("settings.notifyLine")}
        below={
          <Choice<Settings["notify_level"]>
            label={s("settings.notify")}
            value={settings.notify_level}
            onChange={(v) => save({ notify_level: v })}
            options={[
              { value: "all", label: s("settings.notifyAll") },
              { value: "important", label: s("settings.notifyImportant") },
              { value: "critical", label: s("settings.notifyCritical") },
            ]}
          />
        }
      />
      <SettingRow
        label={s("settings.quiet")}
        line={s("settings.quietLine")}
        control={
          <Toggle
            label={s("settings.quiet")}
            value={!!settings.quiet_hours}
            onChange={(v) => save({ quiet_hours: v ? { start: "22:00", end: "07:00", tz } : null })}
          />
        }
        below={
          settings.quiet_hours ? (
            <Choice
              label={s("settings.quiet")}
              value={quietKey}
              onChange={(v) => {
                const [start, end] = v.split("-");
                save({ quiet_hours: { start, end, tz: settings.quiet_hours?.tz ?? tz } });
              }}
              options={QUIET.some((q) => q.value === quietKey) || !quietKey ? QUIET : [...QUIET, { value: quietKey, label: quietKey.replace("-", " to ") }]}
            />
          ) : undefined
        }
      />
      <SettingRow
        label={s("settings.nudge")}
        line={s("settings.nudgeLine")}
        control={<Toggle label={s("settings.nudge")} value={settings.max_leverage_nudge !== null} onChange={(v) => save({ max_leverage_nudge: v ? 10 : null })} />}
        below={
          settings.max_leverage_nudge !== null ? (
            <Stepper label={s("settings.nudge")} value={settings.max_leverage_nudge} step={1} min={2} max={20} format={(v) => `${v}×`} onChange={(v) => save({ max_leverage_nudge: v })} />
          ) : undefined
        }
      />

      {/* each trigger */}
      <SectionTitle title={s("settings.watchTitle")} line={s("settings.watchLine")} />
      {TRIGGERS.map((x) => {
        const cur = trig[x.kind] ?? {};
        const on = !!cur.enabled;
        return (
          <SettingRow
            key={x.kind}
            label={s(x.label)}
            line={s(x.line)}
            control={<Toggle label={s(x.label)} disabled={off} value={on} onChange={(v) => save({ triggers: { [x.kind]: { enabled: v } } })} />}
            below={
              on && x.thresholds ? (
                <View style={{ gap: space[2] }}>
                  {x.thresholds.map((th) => (
                    <View key={th.field} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space[3] }}>
                      <T step="small" tone={C.inkSoft} style={{ flex: 1 }}>
                        {s(th.label)}
                      </T>
                      <Stepper
                        label={s(th.label)}
                        value={Number(cur[th.field] ?? th.min)}
                        step={th.step}
                        min={th.min}
                        max={th.max}
                        format={th.format}
                        onChange={(v) => save({ triggers: { [x.kind]: { [th.field]: v } } })}
                      />
                    </View>
                  ))}
                </View>
              ) : undefined
            }
          />
        );
      })}
      <T step="small" tone={C.inkSoft} style={{ marginTop: space[3] }}>
        {s("settings.safety")}
      </T>

      {/* account */}
      <SectionTitle title={s("settings.accountTitle")} />
      <SettingRow
        label={kind === "practice" ? s("acct.practice") : s("acct.phantom")}
        line={`${wallet?.address.slice(0, 4)}…${wallet?.address.slice(-4)} · ${kind === "practice" ? s("acct.practiceLine") : s("acct.phantomLine")}`}
      />
      {kind === "phantom" && (
        <View style={{ marginBottom: space[4] }}>
          <LinkButton label={s("nav.venue")} onPress={() => router.push("/venue")} />
        </View>
      )}
      <Button tone="quiet" label={s("acct.signOut")} onPress={() => void signOut().then(() => router.replace("/welcome"))} />
    </Page>
  );
}
