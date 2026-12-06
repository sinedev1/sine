/**
 * Settings: every switch from GET /settings, saved with PUT /settings as it
 * changes (any subset; trigger thresholds merge per trigger). One structure
 * throughout: a 17pt section title, an optional quiet line, then a card of
 * rows with the same hairline inset and the control centred on the right.
 *
 * What the switches really do (backend/src/agent):
 * - Agent off: the engine evaluates nothing, so no alerts, no check-ins and no
 *   recaps. Liquidation price and distance still show on every position.
 * - An alert's own switch off: that alert stops.
 * - Notify level and quiet hours only decide whether a fired alert notifies
 *   (high severity ignores both). Push delivery is not built yet (the notifier
 *   is a stub), so the page says so instead of promising anything. Every alert
 *   shows in the Agent tab either way.
 *
 * Thresholds say in words what they mean, with the backend's definitions:
 * sigma of the last year's daily moves (24h move / daily stdev), funding
 * percentile of its own ~30-day history, open interest change in 1 hour (USD,
 * across venues). The second liquidation alert stays closer than the first.
 *
 * Your rules: three optional limits the trader sets for themselves (highest
 * leverage, most margin on one trade, most loss in a day), each off (null)
 * by default, saved as `rules` on PUT /settings (always all three). They are
 * reminders only: the order review mentions one an order goes past and
 * nothing is ever blocked. The group shows only when GET /settings carries
 * `rules` (a backend that does not know them yet shows nothing).
 *
 * Practice accounts can start over with $10,000 (POST /paper/reset, after a
 * confirm). The Demo section (POST /demo/scenario on a held market) shows only
 * when GET /demo/access answers { allowed: true }; any error means it stays hidden.
 */
import { useState } from "react";
import { router } from "expo-router";
import { View } from "react-native";
import { api } from "../api/client";
import { usePolled } from "../api/hooks";
import type { DemoScenarioRequest, Settings, SettingsUpdate, TriggerKind } from "../api/types";
import { Group, LimitStepper, OptionList, SetRow } from "../components/AccountControls";
import { Choice, Page, Toggle } from "../components/controls";
import { ConfirmDialog, useToast } from "../components/overlays";
import { Button, LinkButton, T } from "../components/primitives";
import { Loading } from "../components/status";
import { liqLimits, ordinal, sigmaFrequency } from "../lib/accountView";
import { MAX_AMPLITUDE } from "../lib/trading";
import { haptic } from "../lib/motion";
import { useAccount } from "../session/AccountProvider";
import { useAgentFeed } from "../session/AgentFeedProvider";
import { useSession } from "../session/SessionProvider";
import { tradeMessage } from "../trading/messages";
import { t as s, type StringKey } from "../strings";
import { color as C, space } from "../theme/tokens";

const pct = (v: number) => `${v}%`;
const QUIET = [
  { value: "22:00-07:00", label: "22:00 to 07:00" },
  { value: "23:00-08:00", label: "23:00 to 08:00" },
  { value: "00:00-09:00", label: "00:00 to 09:00" },
];

type Trig = Record<string, number | boolean>;
type Threshold = {
  field: string;
  label: StringKey;
  step: number;
  min: number;
  max: number;
  format: (v: number) => string;
  /** what the value means, in words */
  explain: (v: number, cur: Trig) => string;
};

const sigmaText = (v: number) => {
  const f = sigmaFrequency(v);
  return s("settings.x.sigma", { v: `${v}σ`, freq: "days" in f ? s("settings.x.sigmaDays", { n: f.days }) : s("settings.x.sigmaYears", { n: f.years.toLocaleString("en-US") }) });
};

// close_in_drawdown is not listed: its switch is "Check-in when closing" in the agent group
const TRIGGERS: { kind: TriggerKind; label: StringKey; line: StringKey; thresholds?: Threshold[] }[] = [
  { kind: "invalidation_hit", label: "settings.t.invalidation", line: "settings.t.invalidationLine" },
  {
    kind: "liq_distance",
    label: "settings.t.liq",
    line: "settings.t.liqLine",
    thresholds: [
      { field: "warn_pct", label: "settings.t.liqWarn", step: 1, min: 2, max: 50, format: pct, explain: (v) => s("settings.x.liqWarn", { v: pct(v) }) },
      { field: "critical_pct", label: "settings.t.liqCritical", step: 1, min: 1, max: 30, format: pct, explain: (v) => s("settings.x.liqCritical", { v: pct(v) }) },
    ],
  },
  {
    kind: "abnormal_move",
    label: "settings.t.abnormal",
    line: "settings.t.abnormalLine",
    thresholds: [{ field: "sigma", label: "settings.t.sigma", step: 0.5, min: 1, max: 4, format: (v) => `${v}σ`, explain: sigmaText }],
  },
  {
    kind: "funding_extreme",
    label: "settings.t.funding",
    line: "settings.t.fundingLine",
    thresholds: [{ field: "percentile", label: "settings.t.percentile", step: 5, min: 50, max: 95, format: ordinal, explain: (v) => s("settings.x.percentile", { v: ordinal(v), p: v }) }],
  },
  {
    kind: "oi_shift",
    label: "settings.t.oi",
    line: "settings.t.oiLine",
    thresholds: [{ field: "change_1h_pct", label: "settings.t.oiChange", step: 1, min: 1, max: 50, format: pct, explain: (v) => s("settings.x.oi", { v: pct(v) }) }],
  },
  { kind: "horizon_reached", label: "settings.t.horizon", line: "settings.t.horizonLine" },
  {
    kind: "overtrading",
    label: "settings.t.overtrading",
    line: "settings.t.overtradingLine",
    thresholds: [
      {
        field: "min_trades",
        label: "settings.t.minTrades",
        step: 1,
        min: 2,
        max: 50,
        format: (v) => `${v}`,
        explain: (v, cur) => s("settings.x.minTrades", { v, h: Number(cur.window_hours ?? 24), m: Number(cur.baseline_multiple ?? 3) }),
      },
    ],
  },
  { kind: "normal_move", label: "settings.t.normal", line: "settings.t.normalLine" },
];

/** The trader's own rules, as GET /settings carries them (not in schema.d.ts yet). */
type Rules = { max_leverage: number | null; max_margin_usd: number | null; max_daily_loss_usd: number | null };
type RuleKey = keyof Rules;
/** Dollar rules step along a ladder, so a few taps reach any sensible amount. */
const MARGIN_LADDER = [25, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 25000];
const LOSS_LADDER = [10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000];
const nearest = (ladder: number[], v: number) => ladder.reduce((best, x, i) => (Math.abs(x - v) < Math.abs(ladder[best] - v) ? i : best), 0);
const usd = (v: number) => `$${v.toLocaleString("en-US")}`;
const RULES: { key: RuleKey; label: StringKey; ladder: number[] | null; start: number }[] = [
  { key: "max_leverage", label: "rules.maxLeverage", ladder: null, start: 10 },
  { key: "max_margin_usd", label: "rules.maxMargin", ladder: MARGIN_LADDER, start: 500 },
  { key: "max_daily_loss_usd", label: "rules.maxLoss", ladder: LOSS_LADDER, start: 100 },
];

/** One rule: its switch, and when on, its stepper. */
function RuleRow({ rule, value, first, onChange }: { rule: (typeof RULES)[number]; value: number | null; first: boolean; onChange: (v: number | null) => void }) {
  const label = s(rule.label);
  const ladder = rule.ladder;
  let stepper = null;
  if (value !== null) {
    stepper = ladder ? (
      <LimitStepper label={label} value={nearest(ladder, value)} step={1} min={0} max={ladder.length - 1} format={(k) => usd(ladder[k])} onChange={(k) => onChange(ladder[k])} />
    ) : (
      <LimitStepper label={label} value={value} step={1} min={1} max={MAX_AMPLITUDE} format={(x) => `${x}×`} onChange={onChange} />
    );
  }
  return (
    <SetRow
      first={first}
      label={label}
      line={value === null ? s("rules.off") : undefined}
      control={<Toggle label={label} value={value !== null} onChange={(on) => onChange(on ? rule.start : null)} />}
      below={stepper ? <View style={{ alignItems: "flex-end" }}>{stepper}</View> : undefined}
    />
  );
}

const DEMO: { scenario: DemoScenarioRequest["scenario"]; label: Parameters<typeof s>[0] }[] = [
  { scenario: "dip", label: "demo.dip" },
  { scenario: "near_liquidation", label: "demo.nearLiq" },
  { scenario: "reset", label: "demo.reset" },
];

/** A threshold under its switch: the label and stepper, then what the value means. Off with its switch. */
function ThresholdRow({ th, value, min, max, off, cur, onChange }: { th: Threshold; value: number; min: number; max: number; off: boolean; cur: Trig; onChange: (v: number) => void }) {
  return (
    <View style={{ gap: space[1] }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space[3] }}>
        <T step="small" weight="medium" tone={off ? C.stone : C.ink} style={{ flex: 1 }}>
          {s(th.label)}
        </T>
        <LimitStepper label={s(th.label)} value={value} step={th.step} min={min} max={max} format={th.format} disabled={off} onChange={onChange} />
      </View>
      <T step="small" tone={off ? C.stone : C.inkSoft} figures>
        {th.explain(value, cur)}
      </T>
    </View>
  );
}

export default function SettingsScreen() {
  const { status, settings, updateSettings, kind, wallet, signOut, revealed, setRevealed, userId } = useSession();
  const account = useAccount();
  const { feed } = useAgentFeed();
  const toast = useToast();
  const signedIn = status === "signedIn";
  const practiceAccount = account.simulated === true;
  // demo controls: only when the backend says so; a missing route or any error means no
  const demoAccess = usePolled(signedIn && userId ? `demo:${userId}` : null, () => api.demoAccess().catch(() => ({ allowed: false })), 300_000);
  const demoAllowed = demoAccess.data?.allowed === true;
  const [resetOpen, setResetOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const [demoPick, setDemoPick] = useState<string | null>(null);
  const [demoBusy, setDemoBusy] = useState<string | null>(null);
  const heldMarkets = [...new Set(account.open.map((p) => p.market))];
  const demoMarket = demoPick && heldMarkets.includes(demoPick) ? demoPick : (heldMarkets[0] ?? null);

  const resetPractice = () => {
    setResetting(true);
    setResetError(null);
    api
      .paperReset()
      .then(() => {
        setResetOpen(false);
        haptic.success();
        toast({ text: s("reset.done"), icon: "check", tone: "plain" });
        return account.refresh();
      })
      .catch((e) => setResetError(tradeMessage(e)))
      .finally(() => setResetting(false));
  };

  const runDemo = (scenario: DemoScenarioRequest["scenario"]) => {
    if (!demoMarket || demoBusy) return;
    setDemoBusy(scenario);
    api
      .demoScenario({ scenario, market: demoMarket })
      .then((r) => {
        toast({ text: r.fired.length > 0 ? s("demo.fired", { n: r.fired.length }) : s("demo.done"), icon: "agent", tone: "plain" });
        return Promise.all([account.refresh(), feed.refresh()]);
      })
      .catch((e) => toast({ text: tradeMessage(e), icon: "info", tone: "plain" }))
      .finally(() => setDemoBusy(null));
  };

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
  const trig = settings.triggers as unknown as Record<string, Trig>;
  const quietKey = settings.quiet_hours ? `${settings.quiet_hours.start}-${settings.quiet_hours.end}` : null;
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const liq = trig.liq_distance ?? {};
  const limits = liqLimits(Number(liq.warn_pct ?? 15), Number(liq.critical_pct ?? 7));
  const checkinsOn = settings.checkins_enabled && !!trig.close_in_drawdown?.enabled;
  const rules = (settings as { rules?: Rules | null }).rules ?? null;
  const minLoss: Threshold = { field: "min_loss_pct", label: "settings.t.minLoss", step: 1, min: 0, max: 90, format: pct, explain: (v) => s("settings.x.minLoss", { v: pct(v) }) };

  return (
    <Page title={s("nav.settings")} testID="settings">
      <T step="small" tone={C.inkSoft} style={{ marginTop: space[1] }}>
        {s("settings.line")}
      </T>

      {/* hide numbers */}
      <Group first title={s("settings.hideTitle")} line={s("settings.hideLine")}>
        <OptionList<Settings["hide_pnl"]>
          label={s("settings.hideTitle")}
          value={settings.hide_pnl}
          onChange={(v) => {
            setRevealed(false);
            save({ hide_pnl: v });
          }}
          options={[
            { value: "show", label: s("settings.hideShow"), line: s("settings.hideShowLine") },
            { value: "positions", label: s("settings.hidePositions"), line: s("settings.hidePositionsLine") },
            { value: "all", label: s("settings.hideAll"), line: s("settings.hideAllLine") },
          ]}
        />
      </Group>
      {settings.hide_pnl !== "show" && revealed && (
        <View style={{ marginTop: space[2] }}>
          <LinkButton label={s("hide.hideAgain")} onPress={() => setRevealed(false)} />
        </View>
      )}

      {/* the agent */}
      <Group title={s("settings.agentTitle")} line={s("settings.agentLine")}>
        <SetRow
          first
          label={s("settings.agentOn")}
          line={s("settings.agentOnLine")}
          control={<Toggle label={s("settings.agentOn")} value={settings.agent_enabled} onChange={(v) => save({ agent_enabled: v })} />}
        />
        <SetRow
          dim={off}
          label={s("settings.checkins")}
          line={s("settings.checkinsLine")}
          control={
            <Toggle
              label={s("settings.checkins")}
              disabled={off}
              value={checkinsOn}
              // both switches gate the check-in on the server; one switch here sets both
              onChange={(v) => save({ checkins_enabled: v, triggers: { close_in_drawdown: { enabled: v } } })}
            />
          }
          below={
            <ThresholdRow
              th={minLoss}
              value={Number(trig.close_in_drawdown?.min_loss_pct ?? 1)}
              min={minLoss.min}
              max={minLoss.max}
              off={off || !checkinsOn}
              cur={trig.close_in_drawdown ?? {}}
              onChange={(v) => save({ triggers: { close_in_drawdown: { min_loss_pct: v } } })}
            />
          }
        />
        <SetRow
          label={s("settings.recapTitle")}
          line={s("settings.recapLine")}
          dim={off}
          below={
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
          }
        />
      </Group>

      {/* notifications */}
      <Group title={s("settings.notifyTitle")} line={s("settings.notifyNote")}>
        <SetRow first dim={off} label={s("settings.notify")} line={s("settings.notifyLine")} />
        <View style={{ borderTopWidth: 1, borderTopColor: C.sand }}>
        <OptionList<Settings["notify_level"]>
          label={s("settings.notify")}
          value={settings.notify_level}
          disabled={off}
          onChange={(v) => save({ notify_level: v })}
          options={[
            { value: "all", label: s("settings.notifyAll"), line: s("settings.notifyAllLine") },
            { value: "important", label: s("settings.notifyImportant"), line: s("settings.notifyImportantLine") },
            { value: "critical", label: s("settings.notifyCritical"), line: s("settings.notifyCriticalLine") },
          ]}
        />
        </View>
        <SetRow
          dim={off}
          label={s("settings.quiet")}
          line={s("settings.quietLine")}
          control={
            <Toggle
              label={s("settings.quiet")}
              disabled={off}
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
      </Group>

      {/* each alert */}
      <Group title={s("settings.watchTitle")} line={s("settings.watchLine")}>
        {TRIGGERS.map((x, i) => {
          const cur = trig[x.kind] ?? {};
          const on = !!cur.enabled;
          return (
            <SetRow
              key={x.kind}
              first={i === 0}
              dim={off}
              label={s(x.label)}
              line={s(x.line)}
              control={<Toggle label={s(x.label)} disabled={off} value={on} onChange={(v) => save({ triggers: { [x.kind]: { enabled: v } } })} />}
              below={
                x.thresholds ? (
                  <View style={{ gap: space[3] }}>
                    {x.thresholds.map((th) => {
                      // the second liquidation alert stays closer than the first
                      const lim = x.kind === "liq_distance" ? (th.field === "warn_pct" ? limits.warn : limits.critical) : { min: th.min, max: th.max };
                      return (
                        <ThresholdRow
                          key={th.field}
                          th={th}
                          value={Number(cur[th.field] ?? th.min)}
                          min={lim.min}
                          max={lim.max}
                          off={off || !on}
                          cur={cur}
                          onChange={(v) => save({ triggers: { [x.kind]: { [th.field]: v } } })}
                        />
                      );
                    })}
                  </View>
                ) : undefined
              }
            />
          );
        })}
      </Group>
      <T step="small" tone={C.inkSoft} style={{ marginTop: space[3] }}>
        {s("settings.safety")}
      </T>

      {/* the trader's own rules: reminders, never blocks */}
      {rules && (
        <Group title={s("rules.title")} line={s("rules.line")} testID="settings-rules">
          {RULES.map((r, i) => (
            <RuleRow key={r.key} rule={r} first={i === 0} value={rules[r.key]} onChange={(v) => save({ rules: { ...rules, [r.key]: v } } as SettingsUpdate)} />
          ))}
        </Group>
      )}

      {/* account */}
      <Group title={s("settings.accountTitle")}>
        <SetRow
          first
          label={kind === "practice" ? s("acct.practice") : s("acct.phantom")}
          line={
            <T step="small" tone={C.inkSoft} figures>
              {/* the row's title already names the wallet: the line is its address and, for practice, what that means */}
              {`${wallet?.address.slice(0, 4)}…${wallet?.address.slice(-4)}${kind === "practice" ? ` · ${s("acct.practiceLine")}` : ""}`}
            </T>
          }
          below={
            kind === "phantom" && account.simulated === false ? <LinkButton label={s("nav.venue")} onPress={() => router.push("/venue")} /> : undefined
          }
        />
        {practiceAccount && (
          <SetRow
            label={s("reset.row")}
            line={s("reset.line")}
            control={
              <Button
                tone="quiet"
                icon="refresh"
                label={s("reset.button")}
                onPress={() => {
                  setResetError(null);
                  setResetOpen(true);
                }}
              />
            }
          />
        )}
      </Group>

      {demoAllowed && (
        <Group title={s("demo.title")} line={s("demo.line")}>
          <View style={{ paddingVertical: space[4] }}>
            {heldMarkets.length === 0 ? (
              <T step="small" tone={C.inkSoft}>
                {s("demo.needPosition")}
              </T>
            ) : (
              <View style={{ gap: space[3] }}>
                {heldMarkets.length > 1 && <Choice label={s("demo.market")} value={demoMarket} onChange={setDemoPick} options={heldMarkets.map((m) => ({ value: m, label: m }))} />}
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space[2] }}>
                  {DEMO.map((d) => (
                    <Button
                      key={d.scenario}
                      tone="quiet"
                      label={demoBusy === d.scenario ? s("demo.running") : s(d.label, { market: demoMarket ?? "" })}
                      disabled={!!demoBusy}
                      onPress={() => runDemo(d.scenario)}
                    />
                  ))}
                </View>
              </View>
            )}
          </View>
        </Group>
      )}

      <View style={{ marginTop: space[6] }}>
        <Button tone="quiet" label={s("acct.signOut")} onPress={() => void signOut().then(() => router.replace("/welcome"))} />
      </View>

      <ConfirmDialog
        visible={resetOpen}
        tone="trough"
        icon="refresh"
        title={s("reset.title")}
        body={s("reset.body")}
        confirmLabel={s("reset.confirm")}
        busyLabel={resetting ? s("reset.resetting") : null}
        error={resetError}
        onCancel={() => !resetting && setResetOpen(false)}
        onConfirm={resetPractice}
      />
    </Page>
  );
}
