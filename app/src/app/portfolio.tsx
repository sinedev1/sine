/**
 * The reframed portfolio (GET /portfolio `reframed`): one result for the whole
 * account first, then each position over its own plan's horizon, its move
 * against the market's usual range, and the distance to the closing line.
 * Risk is never hidden. Long-horizon positions are reported at portfolio level only.
 */
import { View } from "react-native";
import { router } from "expo-router";
import type { ReframedPosition } from "../api/types";
import { Icon } from "../brand/Icon";
import { MarketGlyph } from "../brand/MarketGlyph";
import { HiddenValue, Page, SectionTitle } from "../components/controls";
import { EmptyState, SideTag } from "../components/Positions";
import { T } from "../components/primitives";
import { ErrorState, Loading } from "../components/status";
import { pctFromPct, pnlText } from "../lib/format";
import { waveName } from "../lib/markets";
import { useAccount } from "../session/AccountProvider";
import { useSession } from "../session/SessionProvider";
import { t as s } from "../strings";
import { color as C, radius, space } from "../theme/tokens";

function Result({ usd, pct, big }: { usd: number | null; pct?: number | null; big?: boolean }) {
  if (usd === null)
    return (
      <T step="body" tone={C.inkSoft}>
        {s("pos.pnlUnknown")}
      </T>
    );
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

const LEVEL_TONE = { ok: C.ink, warn: C.trough, critical: C.trough, unknown: C.inkSoft } as const;

function Row({ r, leverage }: { r: ReframedPosition; leverage: number | null }) {
  const side = r.side === "long" ? "crest" : "trough";
  return (
    <View style={{ paddingVertical: space[5], borderTopWidth: 1, borderTopColor: C.stone, gap: space[3] }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space[3] }}>
        <MarketGlyph symbol={r.market} size={32} />
        <View style={{ flex: 1, gap: 2 }}>
          <T step="body" weight="medium">
            {waveName(r.market)}
          </T>
          {leverage !== null && <SideTag side={side} amplitude={leverage} />}
        </View>
        {r.hidden ? <HiddenValue /> : <Result usd={r.pnl_over_horizon.usd} pct={r.pnl_over_horizon.pct_of_collateral} />}
      </View>
      {!r.hidden && r.pnl_over_horizon.sentence && (
        <T step="small" figures>
          {r.pnl_over_horizon.sentence}
        </T>
      )}
      {r.horizon?.ends_at ? (
        <T step="small" tone={C.inkSoft} figures>
          {r.horizon.reached ? s("pf.horizonPassed") : s("pf.horizonLeft", { days: Math.max(1, Math.ceil((Date.parse(r.horizon.ends_at) - Date.now()) / 86_400_000)) })}
        </T>
      ) : (
        <T step="small" tone={C.inkSoft}>
          {s("pf.noHorizon")}
        </T>
      )}
      {r.move.sentence && (
        <T step="small" tone={C.inkSoft} figures>
          {r.move.sentence}
        </T>
      )}
      {/* risk is never hidden */}
      <T step="small" weight="medium" tone={LEVEL_TONE[r.liquidation.level]} figures>
        {r.liquidation.sentence}
      </T>
    </View>
  );
}

export default function PortfolioScreen() {
  const { userId } = useSession();
  const { portfolio, open } = useAccount();
  const rf = portfolio.data?.reframed ?? null;
  const lev = (id: string) => open.find((p) => p.id === id)?.leverage ?? null;
  const active = rf?.positions.filter((p) => p.group === "active") ?? [];
  const longTerm = rf?.positions.filter((p) => p.group === "long_term") ?? [];

  return (
    <Page title={s("nav.portfolio")} line={s("pf.line")} testID="portfolio">
      {!userId ? (
        <EmptyState line={s("pos.signedOut")} action={s("acct.signIn")} onAction={() => router.push("/welcome")} />
      ) : portfolio.loading && !rf ? (
        <Loading line={s("pf.loading")} />
      ) : !rf ? (
        <ErrorState failure={portfolio.error} onRetry={portfolio.refresh} />
      ) : (
        <>
          <View style={{ marginTop: space[5], padding: space[5], borderRadius: radius.lg, backgroundColor: C.sand, gap: space[2] }}>
            <T step="small" tone={C.inkSoft}>
              {s("pf.overall")}
            </T>
            {rf.portfolio.hidden ? <HiddenValue step="subtitle" /> : <Result usd={rf.portfolio.total_pnl_usd} pct={rf.portfolio.total_pnl_pct} big />}
            <T step="small" figures>
              {rf.portfolio.sentence}
            </T>
          </View>

          {rf.risk.positions_near_liquidation.length > 0 && (
            <View style={{ marginTop: space[4], gap: space[1] }} accessibilityLiveRegion="polite">
              {rf.risk.positions_near_liquidation.map((x) => (
                <T key={x.position_id} step="small" weight="medium" tone={C.trough} figures>
                  {s("pf.nearLine", { market: waveName(x.market), pct: x.distance_pct !== null ? pctFromPct(x.distance_pct, 1) : "?" })}
                </T>
              ))}
            </View>
          )}

          <SectionTitle title={s("pf.active")} line={s("pf.activeLine")} />
          {active.length === 0 ? <EmptyState line={s("empty.positions")} /> : active.map((r) => <Row key={r.position_id} r={r} leverage={lev(r.position_id)} />)}

          {rf.long_term.count > 0 && (
            <>
              <SectionTitle title={s("pf.longTerm")} line={rf.long_term.note} />
              <View style={{ paddingVertical: space[4], borderTopWidth: 1, borderTopColor: C.stone }}>
                {rf.long_term.hidden ? <HiddenValue /> : <Result usd={rf.long_term.open_pnl_usd} pct={rf.long_term.open_pnl_pct_of_margin} />}
              </View>
              {longTerm.map((r) => (
                <Row key={r.position_id} r={{ ...r, hidden: true }} leverage={lev(r.position_id)} />
              ))}
            </>
          )}
        </>
      )}
    </Page>
  );
}
