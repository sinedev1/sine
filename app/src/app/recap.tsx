/**
 * The recap (GET /digests/latest): one result for the period, where each plan
 * stands, anything that needs attention. Made on the cadence in settings;
 * "Make one now" asks for the current period (POST /digests).
 * The result, the attention list and the plans each sit on a raised card and
 * arrive one after another.
 *
 * With a reflection on the answer (the weekly one), the top card says the
 * period's trades and plans ("12 trades. 5 plans.") over the cumulative
 * result by day, two tiles carry the net result and the trading costs, and
 * up to three template sentences take the place of the recap's paragraph
 * (which repeats the same counts). Every figure is the backend's; money
 * follows hide the numbers.
 */
import { useState } from "react";
import { View } from "react-native";
import { router } from "expo-router";
import { api } from "../api/client";
import type { DigestData } from "../api/cards";
import { toReflection, type Reflection } from "../api/fingerprint";
import { usePolled } from "../api/hooks";
import { SectionHead } from "../components/AccountControls";
import { HiddenValue, Page } from "../components/controls";
import { Curve, TileGrid, type Tile } from "../components/HistoryFigures";
import { EmptyState } from "../components/Positions";
import { Button, LinkButton, T } from "../components/primitives";
import { ErrorState, Loading } from "../components/status";
import { Card, Surface } from "../components/surface";
import { Arrive } from "../lib/motion";
import { money, pnlText } from "../lib/format";
import { signedMoney } from "../lib/homeView";
import { waveName } from "../lib/markets";
import { useHidden, useSession } from "../session/SessionProvider";
import { t as s } from "../strings";
import { color as C, space } from "../theme/tokens";
import { tradeMessage } from "../trading/messages";

const STATUS: Record<string, { key: Parameters<typeof s>[0]; tone: string }> = {
  intact: { key: "recap.intact", tone: C.crest },
  invalidation_hit: { key: "recap.invalidated", tone: C.trough },
  horizon_reached: { key: "recap.horizon", tone: C.hero },
  no_conditions: { key: "recap.noConditions", tone: C.inkSoft },
  no_thesis: { key: "recap.noPlan", tone: C.inkSoft },
};

// each as wide as its label, the two sharing what is left (equal halves cut "Open the Agent tab" at 375pt)
const RECAP_BUTTON = { flexGrow: 1, alignSelf: "auto", paddingHorizontal: space[3] } as const;

const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });

export default function RecapScreen() {
  const { userId, settings, revealed, hide } = useSession();
  const reveal = revealed && hide !== "show";
  const latest = usePolled(userId && `recap:${userId}:${reveal}`, () => api.latestDigest(reveal), 300_000);
  const [making, setMaking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const d = latest.data?.digest ?? null;
  const data = (d?.data ?? {}) as DigestData;
  const refl = d ? toReflection(latest.data) : null;
  const hidePnl = useHidden().pnl;
  const moneyHidden = !!d?.hidden || hidePnl;

  const makeNow = async () => {
    setMaking(true);
    setError(null);
    try {
      await api.createDigest();
      latest.refresh();
    } catch (e) {
      setError(tradeMessage(e));
    } finally {
      setMaking(false);
    }
  };

  return (
    <Page title={s("nav.recap")} line={settings?.digest_cadence === "daily" ? s("recap.lineDaily") : s("recap.lineWeekly")} testID="recap" arrive={false}>
      {settings?.digest_cadence === "off" && (
        <View style={{ marginTop: space[4], gap: space[2] }}>
          <T step="small" weight="medium">
            {s("recap.off")}
          </T>
          <LinkButton label={s("nav.settings")} onPress={() => router.push("/settings")} />
        </View>
      )}
      {!userId ? (
        <EmptyState line={s("pos.signedOut")} action={s("acct.signIn")} onAction={() => router.push("/welcome")} />
      ) : latest.loading && !latest.data ? (
        <Loading line={s("recap.loading")} />
      ) : !latest.data ? (
        <ErrorState failure={latest.error} onRetry={latest.refresh} />
      ) : !d ? (
        <EmptyState line={s("recap.none")} action={s("recap.changeCadence")} onAction={() => router.push("/settings")} />
      ) : (
        <>
          <Arrive>
          <Surface style={{ marginTop: space[5], padding: space[5], gap: space[2] }}>
            <T step="small" tone={C.inkSoft} figures>
              {s("recap.range", { from: day(d.period_start), to: day(d.period_end) })}
            </T>
            {refl ? (
              <ReflectionHead r={refl} hidden={moneyHidden} />
            ) : d.hidden ? (
              <HiddenValue step="subtitle" />
            ) : data.portfolio?.result_usd == null ? (
              <T step="subtitle" tone={C.inkSoft}>
                {s("recap.quiet")}
              </T>
            ) : (
              <T step="title" weight="medium" tone={data.portfolio.result_usd >= 0 ? C.crest : C.trough} figures>
                {pnlText(data.portfolio.result_usd)}
              </T>
            )}
            {data.activity && !refl && (
              <T step="small" tone={C.inkSoft} figures>
                {s("recap.counts", { opened: data.activity.opened, closed: data.activity.closed })}
              </T>
            )}
          </Surface>
          </Arrive>

          <Arrive index={1}>
            {refl ? (
              <ReflectionBody r={refl} hidden={moneyHidden} />
            ) : (
              <T step="bodyL" figures style={{ marginTop: space[5] }}>
                {d.body}
              </T>
            )}
          </Arrive>

          {(data.attention ?? []).length > 0 && (
            <Arrive index={2}>
              <SectionHead title={s("recap.attention")} />
              <Card>
                {data.attention!.map((a, i) => (
                  <T key={a} step="body" weight="medium" tone={C.trough} style={{ paddingVertical: space[3], borderTopWidth: i ? 1 : 0, borderTopColor: C.sand }}>
                    {a}
                  </T>
                ))}
              </Card>
            </Arrive>
          )}

          {(data.positions ?? []).length > 0 && (
            <Arrive index={3}>
              <SectionHead title={s("recap.plans")} line={s("recap.plansLine")} />
              <Card>
              {data.positions!.map((p, i) => {
                const st = STATUS[p.thesis.status] ?? STATUS.no_thesis;
                return (
                  <View key={p.position_id} style={{ paddingVertical: space[4], borderTopWidth: i ? 1 : 0, borderTopColor: C.sand, gap: 2 }}>
                    <T step="body" weight="medium">
                      {waveName(p.market)} {p.side === "long" ? s("pos.onCrest").toLowerCase() : s("pos.inTrough").toLowerCase()}
                    </T>
                    {p.thesis.in_your_words && (
                      <T step="small" style={{ fontStyle: "italic" }}>
                        {s("checkin.yourWords", { words: p.thesis.in_your_words })}
                      </T>
                    )}
                    <T step="small" weight="medium" tone={st.tone}>
                      {s(st.key)}
                    </T>
                  </View>
                );
              })}
              </Card>
            </Arrive>
          )}
        </>
      )}
      {userId && (
        <View style={{ marginTop: space[6], gap: space[3] }}>
          {error && (
            <T step="small" weight="medium" tone={C.trough}>
              {error}
            </T>
          )}
          {/* one row of two buttons: with their wide padding they did not fit at 375pt and wrapped onto two uneven rows */}
          <View style={{ flexDirection: "row", gap: space[3] }}>
            <Button tone="quiet" label={making ? s("recap.making") : s("recap.makeNow")} disabled={making} onPress={() => !making && makeNow()} style={RECAP_BUTTON} />
            <Button tone="quiet" label={s("recap.toFeed")} onPress={() => router.push("/agent")} style={RECAP_BUTTON} />
          </View>
        </View>
      )}
    </Page>
  );
}

/** "12 trades. 5 plans." and, while money shows, the cumulative result by day under it. */
function ReflectionHead({ r, hidden }: { r: Reflection; hidden: boolean }) {
  const trades = r.trades === 1 ? s("reflect.trades1") : s("reflect.trades", { n: r.trades });
  const plans = r.plans === 1 ? s("reflect.plans1") : s("reflect.plans", { n: r.plans });
  return (
    <View testID="recap-reflection" style={{ gap: space[3] }}>
      <T step="title" weight="medium" figures accessibilityRole="header">
        {s("reflect.headline", { trades, plans })}
      </T>
      {!hidden && r.curve.length >= 2 && <Curve values={r.curve.map((p) => p.cumulative_usd)} label={s("reflect.curve")} />}
    </View>
  );
}

/** The net result and trading costs as two tiles, then the sentences that have something true to say. */
function ReflectionBody({ r, hidden }: { r: Reflection; hidden: boolean }) {
  const tiles: Tile[] = [];
  if (r.net_usd !== null) tiles.push({ key: "net", label: s("reflect.net"), value: hidden ? null : signedMoney(r.net_usd), tone: r.net_usd >= 0 ? C.crest : C.trough });
  if (r.costs_usd !== null) tiles.push({ key: "costs", label: s("reflect.costs"), value: hidden ? null : money(Math.abs(r.costs_usd)) });
  const lines = (
    [
      ["consistent", s("reflect.consistent"), r.consistent],
      ["review", s("reflect.review"), r.review],
      ["question", s("reflect.question"), r.question],
    ] as const
  ).filter(([, , text]) => text);
  return (
    <View style={{ marginTop: space[5], gap: space[5] }}>
      <TileGrid tiles={tiles} testID="recap-tiles" />
      {lines.map(([key, title, text]) => (
        <View key={key} testID={`recap-${key}`} style={{ gap: space[1], paddingHorizontal: space[1] }}>
          <T step="small" weight="medium" tone={C.inkSoft} accessibilityRole="header">
            {title}
          </T>
          <T step="bodyL" figures>
            {text}
          </T>
        </View>
      ))}
    </View>
  );
}
