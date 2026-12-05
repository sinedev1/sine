/**
 * Markets, the home tab: the account value large at the top (a tap opens the
 * wallet), your open positions as short rows, then every market GET /markets
 * returns, one row each, with a search field and Top / Movers / Funding sort
 * pills. A row opens that market's screen. The balance and the rows arrive
 * one after another on first load (never again on a poll); a sort change
 * cross-fades the list; prices settle teal or red when they move; pull down
 * to refresh. The
 * CoinGecko attribution closes the list.
 */
import { useCallback, useMemo, useState } from "react";
import { Linking, Platform, Pressable, TextInput, View, type ViewStyle } from "react-native";
import { router } from "expo-router";
import { useMarkets } from "../../api/hooks";
import type { MarketSummary } from "../../api/types";
import { Icon } from "../../brand/Icon";
import { Lockup } from "../../brand/Logo";
import { TokenIcon } from "../../brand/TokenIcon";
import { HiddenValue, ListLabel, ListRow, Segmented, TabPage } from "../../components/controls";
import { OpenRow } from "../../components/Positions";
import { TipTag } from "../../components/overlays";
import { Badge, LinkButton, LiveBadge, Pill, ring, T } from "../../components/primitives";
import { ErrorState, StaleNote } from "../../components/status";
import { Arrive, CrossFade, PressableScale, RowsSkeleton, SettleText } from "../../lib/motion";
import { money, moneyParts, pctFromPct, priceText } from "../../lib/format";
import { isPracticeOnly, marketFacts, marketImage, n } from "../../lib/markets";
import { useAccount } from "../../session/AccountProvider";
import { useHidden, useSession } from "../../session/SessionProvider";
import { t as s } from "../../strings";
import { color as C, font, num, radius, space, text } from "../../theme/tokens";

const openMarket = (symbol: string) => router.push({ pathname: "/market/[symbol]", params: { symbol } });

function Balance() {
  const { status, kind } = useSession();
  const { portfolio, simulated } = useAccount();
  const hidden = useHidden();
  const equity = portfolio.data?.account.equity_usd ?? null;
  const balanceHidden = hidden.balances || (!!portfolio.data?.hidden && equity === null);
  const live = simulated === false;

  if (status !== "signedIn") {
    return (
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingTop: space[4], paddingBottom: space[2] }}>
        <Lockup height={28} />
        <Pill label={s("acct.signIn")} onPress={() => router.push("/welcome")} />
      </View>
    );
  }
  const parts = equity !== null ? moneyParts(equity) : null;
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between", gap: space[3], paddingTop: space[4], paddingBottom: space[2] }}>
      <PressableScale
        testID="balance-wallet"
        dim
        scaleTo={0.98}
        onPress={() => router.push("/wallet")}
        accessibilityRole="button"
        accessibilityHint={s("home.openWallet")}
        style={(st) => [{ flexShrink: 1, gap: space[1] } as ViewStyle, ring(st.focused)]}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
          <T step="small" tone={C.inkSoft}>
            {s("home.balance")}
          </T>
          {live ? <LiveBadge label={s("badge.live")} /> : <Badge label={s("badge.practice")} />}
          <Icon name="chevron-right" size={16} color={C.inkSoft} />
        </View>
        {balanceHidden ? (
          <View style={{ height: 44, justifyContent: "center" }}>
            <HiddenValue step="subtitle" />
          </View>
        ) : parts ? (
          <SettleText value={equity} testID="balance" accessibilityLabel={`${s("home.balance")}: ${money(equity!)}`} numberOfLines={1} style={[text("title", { size: 40 }), { fontVariant: ["tabular-nums"] }]}>
            {parts.whole}
            <T style={{ fontSize: 22, lineHeight: text("title", { size: 40 }).lineHeight, fontFamily: font.medium, color: C.inkSoft, fontVariant: ["tabular-nums"] }}>{parts.fraction}</T>
          </SettleText>
        ) : (
          <View style={{ height: 44 }} />
        )}
      </PressableScale>
      {/* deposits exist only on the live venue; on a practice backend there is nowhere to deposit */}
      {kind === "phantom" && live && <Pill icon="plus" label={s("home.deposit")} onPress={() => router.push("/venue")} />}
    </View>
  );
}

type Sort = "top" | "movers" | "funding";
const SORTS: { id: Sort; label: Parameters<typeof s>[0] }[] = [
  { id: "top", label: "home.sortTop" },
  { id: "movers", label: "home.sortMovers" },
  { id: "funding", label: "home.sortFunding" },
];

/** Biggest first by a figure; markets without it keep their order at the end. */
function byAbs(list: MarketSummary[], pick: (m: MarketSummary) => number | null): MarketSummary[] {
  return list
    .map((m, i) => ({ m, i, v: pick(m) }))
    .sort((a, b) => (a.v === null ? (b.v === null ? a.i - b.i : 1) : b.v === null ? -1 : Math.abs(b.v) - Math.abs(a.v) || a.i - b.i))
    .map((x) => x.m);
}

function sortMarkets(list: MarketSummary[], sort: Sort): MarketSummary[] {
  if (sort === "movers") return byAbs(list, (m) => n(m.change_24h_pct));
  if (sort === "funding") return byAbs(list, (m) => n(m.funding_rate_pct));
  // Top: market cap rank when the backend sends it, else the order it sends
  const rank = (m: MarketSummary) => n(marketFacts(m).market_cap_rank);
  return list
    .map((m, i) => ({ m, i, r: rank(m) }))
    .sort((a, b) => (a.r !== null && b.r !== null ? a.r - b.r || a.i - b.i : a.i - b.i))
    .map((x) => x.m);
}

const fundingLine = (rate: number | null) =>
  rate === null ? `${s("app.pull")}: ${s("app.pullUnknown")}` : rate === 0 ? s("market.pullFlat") : s(rate > 0 ? "market.pullCrest" : "market.pullTrough", { rate: pctFromPct(Math.abs(rate), 3) });

function MarketRow({ m, first, sort }: { m: MarketSummary; first?: boolean; sort: Sort }) {
  const chg = m.change_24h_pct;
  const up = (chg ?? 0) >= 0;
  const practice = isPracticeOnly(m);
  return (
    <ListRow
      first={first}
      testID={`market-${m.symbol}`}
      onPress={() => openMarket(m.symbol)}
      accessibilityLabel={`${m.symbol}, ${m.name}${practice ? `, ${s("market.practiceOnly")}` : ""}, ${m.price_usd === null ? "price not available" : priceText(m.symbol, m.price_usd)}${chg === null ? "" : `, ${up ? s("extra.rising") : s("extra.falling")} ${pctFromPct(Math.abs(chg))} today`}`}
      lead={<TokenIcon symbol={m.symbol} size={40} image={marketImage(m)} />}
      title={
        <View style={{ flexDirection: "row", alignItems: "center", gap: space[2], minWidth: 0 }}>
          <T step="body" weight="medium" numberOfLines={1} style={{ flexShrink: 1 }}>
            {m.symbol}
          </T>
          {practice && <TipTag label={s("market.practiceOnly")} text={s("market.practiceOnlyTip")} />}
        </View>
      }
      sub={sort === "funding" ? fundingLine(m.funding_rate_pct) : m.name}
      right={
        <View style={{ alignItems: "flex-end", gap: 2, flexShrink: 0 }}>
          <SettleText value={m.price_usd} numberOfLines={1} style={[text("body", { weight: "medium" }), num]}>
            {m.price_usd === null ? "–" : priceText(m.symbol, m.price_usd)}
          </SettleText>
          {chg !== null && (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
              <Icon name={up ? "arrow-up" : "arrow-down"} size={14} color={up ? C.crest : C.trough} />
              <T step="small" weight="medium" tone={up ? C.crest : C.trough} figures>
                {pctFromPct(Math.abs(chg))}
              </T>
            </View>
          )}
        </View>
      }
    />
  );
}

/** The search well: a magnifier, the field, and a clear button once something is typed. */
function SearchField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [focused, setFocused] = useState(false);
  return (
    <View
      style={[
        { height: 44, flexDirection: "row", alignItems: "center", gap: space[2], paddingLeft: space[3], paddingRight: space[1], borderRadius: radius.round, backgroundColor: C.shell },
        Platform.OS === "web" && focused ? ({ outlineStyle: "solid", outlineWidth: 3, outlineColor: C.hero, outlineOffset: 2 } as object) : null,
      ]}
    >
      <Icon name="search" size={18} color={C.inkSoft} />
      <TextInput
        testID="market-search"
        value={value}
        onChangeText={onChange}
        placeholder={s("home.search")}
        placeholderTextColor={C.inkSoft}
        accessibilityLabel={s("home.search")}
        autoCapitalize="characters"
        autoCorrect={false}
        clearButtonMode="never"
        returnKeyType="search"
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={[text("body"), { flex: 1, minWidth: 0, paddingVertical: 0, fontFamily: font.regular }, Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null]}
      />
      {value !== "" && (
        <Pressable onPress={() => onChange("")} accessibilityRole="button" accessibilityLabel={s("home.searchClear")} hitSlop={8} style={{ width: 36, height: 36, alignItems: "center", justifyContent: "center" }}>
          <Icon name="close" size={16} color={C.inkSoft} />
        </Pressable>
      )}
    </View>
  );
}

export default function MarketsTab() {
  const markets = useMarkets();
  const account = useAccount();
  const hidden = useHidden();
  const warnPct = useSession().settings?.triggers.liq_distance.warn_pct;
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>("top");
  const all = markets.data?.markets;
  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    const found = (all ?? []).filter((m) => q === "" || m.symbol.toLowerCase().includes(q) || m.name.toLowerCase().includes(q));
    return sortMarkets(found, sort);
  }, [all, query, sort]);
  const failed = markets.error && !markets.data;
  const anyPractice = (all ?? []).some((m) => isPracticeOnly(m));
  const refreshMarkets = markets.refresh;
  const refreshAccount = account.refresh;
  const refresh = useCallback(() => Promise.all([refreshMarkets(), refreshAccount()]), [refreshMarkets, refreshAccount]);

  return (
    <TabPage testID="markets" top={markets.data && markets.error ? <StaleNote /> : null} onRefresh={refresh}>
      <Arrive>
        <Balance />
      </Arrive>
      {account.open.length > 0 && (
        <>
          <Arrive index={1}>
            <ListLabel label={s("pos.title")} />
          </Arrive>
          {account.open.map((p, i) => (
            <Arrive key={p.id} index={i + 2}>
              <OpenRow p={p} first={i === 0} hidePnl={hidden.pnl} warnPct={warnPct} onPress={() => openMarket(p.market)} />
            </Arrive>
          ))}
        </>
      )}
      <Arrive index={1 + (account.open.length > 0 ? account.open.length + 1 : 0)}>
        <ListLabel label={s("home.waves")} />
      </Arrive>
      {markets.loading && !markets.data ? (
        <RowsSkeleton rows={6} />
      ) : failed ? (
        <ErrorState failure={markets.error} onRetry={markets.refresh} />
      ) : (
        <>
          <Arrive index={2} style={{ gap: space[3], paddingTop: space[2], paddingBottom: space[2] }}>
            <SearchField value={query} onChange={setQuery} />
            <Segmented<Sort> label={s("home.sortLabel")} value={sort} onChange={setSort} options={SORTS.map((o) => ({ value: o.id, label: s(o.label) }))} />
          </Arrive>
          {list.length === 0 && query.trim() !== "" ? (
            <Arrive small>
              <T step="body" tone={C.inkSoft} style={{ paddingVertical: space[4] }}>
                {s("home.noMatch", { q: query.trim() })}
              </T>
            </Arrive>
          ) : (
            <CrossFade swapKey={sort}>
              {list.map((m, i) => (
                // while searching, rows that come back arrive at once rather than in turn
                <Arrive key={m.symbol} index={query ? 0 : i + 3}>
                  <MarketRow m={m} first={i === 0} sort={sort} />
                </Arrive>
              ))}
            </CrossFade>
          )}
        </>
      )}
      {markets.data && (
        <View testID="markets-attribution" style={{ alignItems: "center", gap: space[1], marginTop: space[5], paddingTop: space[3], borderTopWidth: 1, borderTopColor: C.sand }}>
          {anyPractice && (
            <T testID="practice-legend" step="small" tone={C.inkSoft} style={{ textAlign: "center", paddingBottom: space[2] }}>
              {s("market.practiceLegend")}
            </T>
          )}
          <LinkButton
            label={markets.data.source.attribution || s("app.attribution")}
            accessibilityRole="link"
            onPress={() => void Linking.openURL(markets.data?.source.attribution_url || "https://www.coingecko.com")}
          />
          {markets.data.source.mode === "offline" && (
            <T step="small" tone={C.inkSoft}>
              {s("app.recorded")}
            </T>
          )}
        </View>
      )}
    </TabPage>
  );
}
