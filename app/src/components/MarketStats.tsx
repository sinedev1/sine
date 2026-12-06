/**
 * The market screen's Stats: funding first (rate, who pays whom, the cost of
 * a day on $100 when the period is known, the range across venues, where it
 * sits in its last 30 days, and what your position has paid), then a two
 * column grid of figures, and the largest perp venues (the 24 hour move in
 * context sits under the price on the market screen). Every figure that is missing is left out, never shown as 0.
 *
 * Fields read: MarketDetail `funding`, `open_interest`, `price.volume_24h_usd`,
 * `volatility` (typical_daily_move_pct, realized[30d].annualized_pct), `venue` (Phoenix: funding_rate_pct,
 * funding_interval_hours, max_leverage, taker_fee_pct), `venues`; the list
 * item (MarketSummary) as a fallback before the detail loads; and `facts`
 * (market cap, rank, 24h high/low, all-time high, supply, FDV) once the
 * backend sends it.
 */
import { memo, type ReactNode } from "react";
import { View } from "react-native";
import type { MarketDetail, MarketSummary, Position } from "../api/types";
import { compactNum, compactUsd, money, pctFromPct, priceText } from "../lib/format";
import { marketFacts, n } from "../lib/markets";
import { t as s } from "../strings";
import { color as C, space } from "../theme/tokens";
import { HiddenValue, ListLabel } from "./controls";
import { Card, Surface } from "./surface";
import { T } from "./primitives";

type Cell = { key: string; label: string; value: string; sub?: string | null; subTone?: string };

function Grid({ cells }: { cells: Cell[] }) {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
      {cells.map((c, i) => (
        <View
          key={c.key}
          accessible
          accessibilityLabel={`${c.label}: ${c.value}${c.sub ? `, ${c.sub}` : ""}`}
          style={{ width: "50%", paddingVertical: space[3], paddingRight: i % 2 === 0 ? space[3] : 0, paddingLeft: i % 2 === 1 ? space[3] : 0, borderTopWidth: i < 2 ? 0 : 1, borderTopColor: C.sand, gap: 2 }}
        >
          <T step="small" tone={C.inkSoft} numberOfLines={1}>
            {c.label}
          </T>
          <T step="body" weight="medium" figures numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
            {c.value}
          </T>
          {c.sub ? (
            <T step="small" tone={c.subTone ?? C.inkSoft} figures numberOfLines={1}>
              {c.sub}
            </T>
          ) : null}
        </View>
      ))}
    </View>
  );
}

const rateText = (pct: number) => pctFromPct(Math.abs(pct), 4);

/** "$0.24", or three decimals under a dime so a small cost does not read as $0.00 */
const smallMoney = (v: number) => (v >= 0.1 ? money(v) : `$${v.toFixed(3)}`);

function Funding({ d, summary, position, positionHidden }: { d: MarketDetail | null; summary: MarketSummary | null; position: Position | null; positionHidden: boolean }) {
  const f = d?.funding ?? null;
  const venue = d?.venue ?? summary?.venue ?? null;
  const avg = n(f?.rate_pct) ?? n(summary?.funding_rate_pct);
  const vRate = n(venue?.funding_rate_pct);
  const hours = n(venue?.funding_interval_hours);
  // Lead with the venue the trader trades on when it reports a rate; the cross-venue average is context.
  const onVenue = venue !== null && vRate !== null && hours !== null && hours > 0;
  const rate = onVenue ? vRate : (avg ?? vRate);
  const signed = (v: number) => (v < 0 ? "-" : "") + rateText(v);
  const lines: string[] = [];

  if (onVenue) {
    // the cost of a day: only when the venue says how often it pays
    const perDay = (Math.abs(vRate) / 100) * 100 * (24 / hours);
    if (perDay > 0) lines.push(s(vRate > 0 ? "market.fundingPerDayLongs" : "market.fundingPerDayShorts", { amount: smallMoney(perDay) }));
  }
  const vCount = f?.cross_venue.venues ?? 0;
  const lo = n(f?.cross_venue.min_pct);
  const hi = n(f?.cross_venue.max_pct);
  if (avg !== null && vCount > 1) {
    lines.push(
      lo !== null && hi !== null && lo !== hi
        ? s("market.fundingAcross", { n: vCount, avg: signed(avg), min: signed(lo), max: signed(hi) })
        : s("market.fundingAvg", { n: vCount, avg: signed(avg) }),
    );
  }
  const pctile = n(f?.percentile_30d.value);
  const covered = Math.round(f?.percentile_30d.coverage_days ?? 0);
  if (pctile !== null && covered >= 7) lines.push(s("market.fundingPctile", { p: Math.round(pctile), days: covered }));

  const paid = position ? n(position.funding_paid_usd) : null;
  let yours: ReactNode = null;
  if (position && paid !== null && !positionHidden) {
    yours = (
      <T step="small" weight="medium" figures>
        {paid >= 0 ? s("market.fundingYoursPaid", { amount: money(paid) }) : s("market.fundingYoursGot", { amount: money(-paid) })}
      </T>
    );
  } else if (position && (positionHidden || position.hidden)) {
    yours = (
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space[3] }}>
        <T step="small" weight="medium">
          {s("market.fundingYoursHidden")}
        </T>
        <HiddenValue step="small" compact />
      </View>
    );
  }

  return (
    <Surface testID="funding-card" style={{ padding: space[4], gap: space[1] }}>
      <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: space[3] }}>
        <T step="small" tone={C.inkSoft}>
          {onVenue ? s("market.fundingVenue", { period: hours === 1 ? s("market.fundingHour") : s("market.fundingHours", { h: hours }) }) : s("market.funding")}
        </T>
        <T step="bodyL" weight="medium" figures>
          {rate === null ? s("app.pullUnknown") : `${rate < 0 ? "-" : ""}${rateText(rate)}`}
        </T>
      </View>
      {rate !== null && (
        <T step="body" weight="medium">
          {rate > 0 ? s("market.fundingLongsPay") : rate < 0 ? s("market.fundingShortsPay") : s("market.fundingNobody")}
        </T>
      )}
      {lines.map((l) => (
        <T key={l} step="small" tone={C.inkSoft} figures>
          {l}
        </T>
      ))}
      {yours && <View style={{ marginTop: space[2], paddingTop: space[2], borderTopWidth: 1, borderTopColor: C.sand }}>{yours}</View>}
    </Surface>
  );
}

export const MarketStats = memo(function MarketStats({
  symbol,
  d,
  summary,
  position,
  positionHidden,
}: {
  symbol: string;
  d: MarketDetail | null;
  summary: MarketSummary | null;
  position: Position | null;
  positionHidden: boolean;
}) {
  const facts = marketFacts(d ?? summary);
  const cells: Cell[] = [];
  const add = (key: string, label: string, v: number | null, fmt: (v: number) => string, sub?: string | null, subTone?: string) => {
    if (v !== null) cells.push({ key, label, value: fmt(v), sub, subTone });
  };

  const oi = n(d?.open_interest?.usd) ?? n(summary?.open_interest_usd);
  const oi24 = n(d?.open_interest?.change_24h_pct) ?? n(summary?.open_interest_change_24h_pct);
  add("oi", s("market.oi"), oi, compactUsd, oi24 !== null ? s("market.oi24h", { dir: oi24 >= 0 ? s("extra.rising") : s("extra.falling"), pct: pctFromPct(Math.abs(oi24), 1) }) : null);
  add("vol", s("market.vol24h"), n(d?.price.volume_24h_usd) ?? n(facts.volume_24h_usd), compactUsd);
  add("hi", s("market.high24h"), n(facts.high_24h_usd), (v) => priceText(symbol, v));
  add("lo", s("market.low24h"), n(facts.low_24h_usd), (v) => priceText(symbol, v));
  add("typ", s("market.typical"), n(d?.volatility.typical_daily_move_pct) ?? n(summary?.typical_daily_move_pct), (v) => pctFromPct(v, 1), s("market.typicalSub"));
  const vol30 = n(d?.volatility.realized.find((r) => r.window_days === 30)?.annualized_pct) ?? n(summary?.volatility_30d_annualized_pct);
  add("rv", s("market.volatility"), vol30, (v) => s("market.volatilityValue", { pct: pctFromPct(v, 0) }));
  const rank = n(facts.market_cap_rank);
  add("cap", s("market.cap"), n(facts.market_cap_usd), compactUsd, rank !== null ? s("market.rank", { rank: Math.round(rank) }) : null);
  add("fdv", s("market.fdv"), n(facts.fully_diluted_valuation_usd), compactUsd);
  const athChg = n(facts.ath_change_pct);
  add("ath", s("market.ath"), n(facts.ath_usd), (v) => priceText(symbol, v), athChg !== null ? s(athChg <= 0 ? "market.athBelow" : "market.athAbove", { pct: pctFromPct(Math.abs(athChg), 1) }) : null);
  add("sup", s("market.supply"), n(facts.circulating_supply), (v) => `${compactNum(v)} ${symbol}`);
  const venue = d?.venue ?? summary?.venue ?? null;
  add("lev", s("market.maxLev"), n(venue?.max_leverage), (v) => `${v}×`);
  add("fee", s("market.fee"), n(venue?.taker_fee_pct), (v) => pctFromPct(v, 3));

  const venues = (d?.venues ?? []).filter((v) => n(v.volume_24h_usd) !== null || n(v.funding_rate_pct) !== null).slice(0, 5);

  return (
    <View testID="market-stats">
      <ListLabel label={s("market.stats")} />
      <Funding d={d} summary={summary} position={position} positionHidden={positionHidden} />
      {cells.length > 0 && (
        <Card style={{ marginTop: space[3] }}>
          <Grid cells={cells} />
        </Card>
      )}
      {venues.length > 0 && (
        <>
          <ListLabel label={s("market.venues")} />
          <Card>
          {venues.map((v, i) => {
            const vol = n(v.volume_24h_usd);
            const fr = n(v.funding_rate_pct);
            const line =
              vol !== null && fr !== null
                ? s("market.venueLine", { vol: compactUsd(vol), rate: `${fr < 0 ? "-" : ""}${rateText(fr)}` })
                : vol !== null
                  ? s("market.venueVolume", { vol: compactUsd(vol) })
                  : `${s("market.funding")} ${fr! < 0 ? "-" : ""}${rateText(fr!)}`;
            return (
              <View
                key={`${v.exchange_id}-${v.symbol}`}
                accessible
                accessibilityLabel={`${v.exchange}: ${line}`}
                style={{ minHeight: 48, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space[3], borderTopWidth: i === 0 ? 0 : 1, borderTopColor: C.sand }}
              >
                <T step="body" numberOfLines={1} style={{ flexShrink: 1 }}>
                  {v.exchange}
                </T>
                <T step="small" tone={C.inkSoft} figures numberOfLines={1}>
                  {line}
                </T>
              </View>
            );
          })}
          </Card>
        </>
      )}
    </View>
  );
});
