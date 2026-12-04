/**
 * The reframed portfolio: one result for the whole account first, then each
 * position over its own plan's horizon, today's move against the market's
 * typical day, and the distance to the closing line (never hidden).
 * Long-horizon positions are grouped apart and reported at portfolio level only.
 * STUB: assembled from GET /portfolio, theses and markets (src/api/stubs.ts)
 * until the backend's reframed view exists.
 */
import { View } from "react-native";
import { router } from "expo-router";
import { usePolled } from "../api/hooks";
import { reframedPortfolio, type ReframedPosition } from "../api/stubs";
import { Icon } from "../brand/Icon";
import { MarketGlyph } from "../brand/MarketGlyph";
import { HiddenValue, Page, SectionTitle } from "../components/controls";
import { EmptyState, SideTag } from "../components/Positions";
import { Badge, T } from "../components/primitives";
import { ErrorState, Loading } from "../components/status";
import { money, pctFromPct, pnlText } from "../lib/format";
import { waveName } from "../lib/markets";
import { useHidden, useSession } from "../session/SessionProvider";
import { t as s } from "../strings";
import { color as C, radius, space } from "../theme/tokens";

function Result({ usd, pct, big }: { usd: number | null; pct?: number | null; big?: boolean }) {
  if (usd === null) return <T step="body" tone={C.inkSoft}>{s("pos.pnlUnknown")}</T>;
  const up = usd >= 0;
  const tone = up ? C.crest : C.trough;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
      <Icon name={up ? "arrow-up" : "arrow-down"} size={big ? 28 : 18} color={tone} />
      <T step={big ? "title" : "body"} weight="medium" tone={tone} figures>
        {pnlText(usd)}
        {pct != null && (
          <T step={big ? "subtitle" : "small"} tone={tone} figures>
            {`  ${pctFromPct(Math.abs(pct))}`}
          </T>
        )}
      </T>
    </View>
  );
}

function Row({ r, hidePnl }: { r: ReframedPosition; hidePnl: boolean }) {
  const p = r.position;
  const side = p.side === "long" ? "crest" : "trough";
  const left = r.horizon_ends_at ? Math.ceil((Date.parse(r.horizon_ends_at) - Date.now()) / 86_400_000) : null;
  return (
    <View style={{ paddingVertical: space[5], borderTopWidth: 1, borderTopColor: C.stone, gap: space[3] }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space[3] }}>
        <MarketGlyph symbol={p.market} size={32} />
        <View style={{ flex: 1, gap: 2 }}>
          <T step="body" weight="medium">
            {waveName(p.market)}
          </T>
          <SideTag side={side} amplitude={p.leverage} />
        </View>
        {hidePnl ? <HiddenValue /> : <Result usd={p.unrealized_pnl_usd} />}
      </View>
      <T step="small" tone={C.inkSoft} figures>
        {left === null ? s("pf.noHorizon") : left > 0 ? s("pf.horizonLeft", { days: left }) : s("pf.horizonPassed")}
      </T>
      {r.move_24h_pct !== null && r.typical_daily_move_pct !== null && (
        <T step="small" tone={C.inkSoft} figures>
          {s("pf.dayVsTypical", { market: p.market, move: pctFromPct(Math.abs(r.move_24h_pct)), typical: pctFromPct(r.typical_daily_move_pct) })}
        </T>
      )}
      {r.liquidation_distance_pct !== null && (
        <T step="small" weight="medium" figures>
          {s("pf.liqDistance", { pct: pctFromPct(r.liquidation_distance_pct, 1) })}
        </T>
      )}
    </View>
  );
}

export default function PortfolioScreen() {
  const { userId } = useSession();
  const hidden = useHidden();
  const pf = usePolled(userId && `reframed:${userId}`, reframedPortfolio, 30_000);
  const d = pf.data;
  return (
    <Page title={s("nav.portfolio")} line={s("pf.line")} testID="portfolio">
      {d?.stub && (
        <View style={{ flexDirection: "row", gap: space[2], alignItems: "flex-start", marginTop: space[4] }}>
          <Badge label={s("stub.badge")} />
          <T step="small" tone={C.inkSoft} style={{ flex: 1 }}>
            {s("pf.stubNote")}
          </T>
        </View>
      )}
      {!userId ? (
        <EmptyState line={s("pos.signedOut")} action={s("acct.signIn")} onAction={() => router.push("/welcome")} />
      ) : pf.loading && !d ? (
        <Loading line={s("pf.loading")} />
      ) : !d ? (
        <ErrorState failure={pf.error} onRetry={pf.refresh} />
      ) : (
        <>
          <View style={{ marginTop: space[5], padding: space[5], borderRadius: radius.lg, backgroundColor: C.sand, gap: space[2] }}>
            <T step="small" tone={C.inkSoft}>
              {s("pf.overall")}
            </T>
            {hidden.balances ? <HiddenValue step="subtitle" /> : <Result usd={d.total_pnl_usd} pct={d.total_pnl_pct} big />}
            <T step="small" tone={C.inkSoft} figures>
              {hidden.balances ? s("pf.equityHidden") : s("pf.equity", { equity: money(d.equity_usd) })}
            </T>
          </View>
          <SectionTitle title={s("pf.active")} line={s("pf.activeLine")} />
          {d.active.length === 0 ? <EmptyState line={s("empty.positions")} /> : d.active.map((r) => <Row key={r.position.id} r={r} hidePnl={hidden.pnl} />)}
          {d.long_term.length > 0 && (
            <>
              <SectionTitle title={s("pf.longTerm")} line={s("pf.longTermLine")} />
              {/* long-horizon positions: portfolio level only, numbers stay hidden */}
              {d.long_term.map((r) => (
                <Row key={r.position.id} r={r} hidePnl />
              ))}
            </>
          )}
        </>
      )}
    </Page>
  );
}
