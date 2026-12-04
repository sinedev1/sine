/**
 * The recap: what changed for your positions over the period, where each plan
 * stands, anything that needs attention, and one result for the period.
 * Cadence from settings (daily, weekly or off).
 * STUB: built from GET /positions, theses and the feed until GET /digests/latest exists.
 */
import { View } from "react-native";
import { router } from "expo-router";
import { usePolled } from "../api/hooks";
import { latestRecap } from "../api/stubs";
import { HiddenValue, Page, SectionTitle } from "../components/controls";
import { EmptyState } from "../components/Positions";
import { Badge, Button, LinkButton, T } from "../components/primitives";
import { ErrorState, Loading } from "../components/status";
import { pnlText } from "../lib/format";
import { waveName } from "../lib/markets";
import { useHidden, useSession } from "../session/SessionProvider";
import { t as s } from "../strings";
import { color as C, radius, space } from "../theme/tokens";

const STATUS_TONE = { on_plan: C.crest, invalidated: C.trough, horizon_reached: C.hero, no_plan: C.inkSoft } as const;

export default function RecapScreen() {
  const { userId, settings } = useSession();
  const hidden = useHidden();
  const cadence = settings?.digest_cadence ?? "weekly";
  const period = cadence === "daily" ? "daily" : "weekly";
  const recap = usePolled(userId && `recap:${userId}:${period}`, () => latestRecap(period), 120_000);
  const r = recap.data;
  const range = r ? `${new Date(r.from).toLocaleDateString("en-US", { month: "short", day: "numeric" })} to ${new Date(r.to).toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : "";

  return (
    <Page title={s("nav.recap")} line={period === "daily" ? s("recap.lineDaily") : s("recap.lineWeekly")} testID="recap">
      {r?.stub && (
        <View style={{ flexDirection: "row", gap: space[2], alignItems: "flex-start", marginTop: space[4] }}>
          <Badge label={s("stub.badge")} />
          <T step="small" tone={C.inkSoft} style={{ flex: 1 }}>
            {s("recap.stubNote")}
          </T>
        </View>
      )}
      {cadence === "off" && (
        <View style={{ marginTop: space[4], gap: space[2] }}>
          <T step="small" weight="medium">
            {s("recap.off")}
          </T>
          <LinkButton label={s("nav.settings")} onPress={() => router.push("/settings")} />
        </View>
      )}
      {!userId ? (
        <EmptyState line={s("pos.signedOut")} action={s("acct.signIn")} onAction={() => router.push("/welcome")} />
      ) : recap.loading && !r ? (
        <Loading line={s("recap.loading")} />
      ) : !r ? (
        <ErrorState failure={recap.error} onRetry={recap.refresh} />
      ) : (
        <>
          <View style={{ marginTop: space[5], padding: space[5], borderRadius: radius.lg, backgroundColor: C.sand, gap: space[2] }}>
            <T step="small" tone={C.inkSoft} figures>
              {range}
            </T>
            {hidden.balances || hidden.pnl ? (
              <HiddenValue step="subtitle" />
            ) : r.result_usd === null ? (
              <T step="subtitle" tone={C.inkSoft}>
                {s("recap.quiet")}
              </T>
            ) : (
              <T step="title" weight="medium" tone={r.result_usd >= 0 ? C.crest : C.trough} figures>
                {pnlText(r.result_usd)}
              </T>
            )}
            <T step="small" tone={C.inkSoft} figures>
              {s("recap.counts", { opened: r.opened_count, closed: r.closed_count })}
            </T>
          </View>

          {r.attention.length > 0 && (
            <>
              <SectionTitle title={s("recap.attention")} />
              {r.attention.map((a) => (
                <T key={a} step="body" weight="medium" tone={C.trough} style={{ paddingVertical: space[2], borderTopWidth: 1, borderTopColor: C.stone }}>
                  {a}
                </T>
              ))}
            </>
          )}

          <SectionTitle title={s("recap.plans")} line={s("recap.plansLine")} />
          {r.plans.length === 0 ? (
            <EmptyState line={s("empty.positions")} />
          ) : (
            r.plans.map((p, i) => (
              <View key={`${p.market}${i}`} style={{ paddingVertical: space[4], borderTopWidth: 1, borderTopColor: C.stone, gap: 2 }}>
                <T step="body" weight="medium">
                  {waveName(p.market)}, {p.side === "long" ? s("pos.onCrest").toLowerCase() : s("pos.inTrough").toLowerCase()}
                </T>
                <T step="small" weight="medium" tone={STATUS_TONE[p.status]}>
                  {p.line}
                </T>
              </View>
            ))
          )}
          <View style={{ marginTop: space[6] }}>
            <Button tone="quiet" label={s("recap.toFeed")} onPress={() => router.push("/agent")} />
          </View>
        </>
      )}
    </Page>
  );
}
