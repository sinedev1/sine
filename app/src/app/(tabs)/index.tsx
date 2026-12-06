/**
 * Markets, the home tab: the account value on the pastel hero (a tap opens
 * the wallet; Deposit is its own button on its own row), your open positions
 * as one card of position rows, then every perpetual market GET /markets
 * returns, one row each, with a search field and Top / Movers / Funding
 * filters. The filter decides the row's second figure: the 24h change (Top,
 * Movers) or the hourly funding rate and who pays (Funding). A row opens that
 * market's screen. Under the hero, "From your agent" (components/AgentBrief)
 * shows the one item that matters most, or one calm line when nothing
 * changed; on a visit after time away, the daily brief
 * (components/DailyBrief) takes its place (Home carries one agent card at
 * most). The balance and the rows arrive one after another on first
 * load (never again on a poll); a filter change cross-fades the list; prices
 * settle teal or red when they move; pull down to refresh. The CoinGecko
 * attribution closes the list.
 */
import { useCallback, useMemo, useState } from "react";
import { Linking, Platform, Pressable, TextInput, View } from "react-native";
import { router } from "expo-router";
import { useMarkets } from "../../api/hooks";
import { AgentBrief, useOverview } from "../../components/AgentBrief";
import { DailyBrief, useDailyBrief } from "../../components/DailyBrief";
import type { MarketSummary } from "../../api/types";
import { Icon } from "../../brand/Icon";
import { Lockup } from "../../brand/Logo";
import { TokenIcon } from "../../brand/TokenIcon";
import { HiddenValue, ListRow, Segmented, TabPage } from "../../components/controls";
import { OpenPositionsCard, OpenPositionsHeader } from "../../components/Positions";
import { Badge, Chevron, LinkButton, LiveBadge, Pill, QuietTag, T } from "../../components/primitives";
import { HeroField } from "../../components/surface";
import { ErrorState, StaleNote } from "../../components/status";
import { Arrive, CrossFade, RowsSkeleton, SettleText } from "../../lib/motion";
import { money, moneyParts, priceText } from "../../lib/format";
import { direction, fitBalanceSize, fundingRateText, fundingSlot, signedPct, sortMarkets, usdcText, type FundingSlot, type Sort } from "../../lib/homeView";
import { isPracticeOnly, marketImage } from "../../lib/markets";
import { useAccount } from "../../session/AccountProvider";
import { useHidden, useSession } from "../../session/SessionProvider";
import { t as s } from "../../strings";
import { color as C, font, onHero, radius, space, text } from "../../theme/tokens";

const openMarket = (symbol: string) => router.push({ pathname: "/market/[symbol]", params: { symbol } });

/** The cents are set at this share of the dollars (the audit: at least 65%), on the same baseline. */
const CENTS = 0.7;

function Balance() {
  const { status, kind } = useSession();
  const { portfolio, simulated } = useAccount();
  const hidden = useHidden();
  const [figureW, setFigureW] = useState(0);
  const equity = portfolio.data?.account.equity_usd ?? null;
  const available = portfolio.data?.account.available_to_trade_usd ?? null;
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
  // the figure has the whole width of the card: it shrinks only when six or more digits would not fit
  const size = parts ? fitBalanceSize(parts.whole, parts.fraction, figureW, 40, 26, CENTS) : 40;
  const figure = text("money", { size });
  // deposits exist only on the live venue; on a practice backend there is nowhere to deposit
  const canDeposit = kind === "phantom" && live;
  const availableLine = !balanceHidden && available !== null ? s("home.available", { amount: usdcText(available) }) : null;
  return (
    <HeroField testID="balance-wallet" onPress={() => router.push("/wallet")} accessibilityHint={s("home.openWallet")} style={{ marginTop: space[3] }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space[2], minHeight: 24 }}>
        <T step="small" tone={onHero.soft}>
          {s("home.balance")}
        </T>
        {live ? <LiveBadge label={s("badge.live")} /> : <Badge label={s("badge.practice")} />}
        <View style={{ flex: 1 }} />
        <Chevron tone={onHero.soft} />
      </View>
      <View onLayout={(e) => setFigureW(Math.floor(e.nativeEvent.layout.width))} style={{ marginTop: space[3], minHeight: 48, justifyContent: "flex-end" }}>
        {balanceHidden ? (
          <View style={{ height: 48, justifyContent: "center" }}>
            <HiddenValue step="subtitle" />
          </View>
        ) : parts ? (
          <SettleText
            value={equity}
            base={onHero.text}
            up={C.crest}
            down={C.trough}
            testID="balance"
            accessibilityLabel={`${s("home.balance")}: ${money(equity!)}`}
            numberOfLines={1}
            style={figure}
          >
            {parts.whole}
            {/* nested, so the cents share the dollars' baseline */}
            <T style={{ fontSize: Math.round(size * CENTS), lineHeight: figure.lineHeight, fontFamily: font.medium, color: onHero.soft, fontVariant: ["tabular-nums"] }}>{parts.fraction}</T>
          </SettleText>
        ) : (
          <View style={{ height: 48 }} />
        )}
      </View>
      {(availableLine || canDeposit) && (
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space[3], marginTop: space[2], minHeight: 40 }}>
          <T testID="balance-available" step="small" tone={onHero.soft} figures style={{ flexShrink: 1 }}>
            {availableLine ?? ""}
          </T>
          {canDeposit && <Pill variant="light" icon="plus" label={s("home.deposit")} onPress={() => router.push("/venue")} />}
        </View>
      )}
    </HeroField>
  );
}

/** A section heading on Markets: a little more air above (it starts a block) than below (it belongs to what follows). */
function SectionHead({ label }: { label: string }) {
  return (
    <View style={{ paddingTop: space[5], paddingBottom: space[3] }}>
      <T step="section" accessibilityRole="header">
        {label}
      </T>
    </View>
  );
}

const SORTS: { id: Sort; label: Parameters<typeof s>[0]; caption: Parameters<typeof s>[0]; column: Parameters<typeof s>[0] }[] = [
  { id: "top", label: "home.sortTop", caption: "home.captionTop", column: "home.col24h" },
  { id: "movers", label: "home.sortMovers", caption: "home.captionMovers", column: "home.col24h" },
  { id: "funding", label: "home.sortFunding", caption: "home.captionFunding", column: "home.colFunding" },
];

/** Where a row's divider starts: under the text, past the 40pt logo and the 12pt gap. */
const LOGO = 40;
const TEXT_INSET = LOGO + space[3];

const payerText = (f: FundingSlot | null) => (f === null ? s("home.fundingUnknown") : f.payer === "longs" ? s("home.longsPay") : f.payer === "shorts" ? s("home.shortsPay") : s("home.noFunding"));

/** The coin's logo in an identical circle on every row: clipped to the circle, with one hairline ring drawn over it so light and dark artwork share an edge. */
function Logo({ m }: { m: MarketSummary }) {
  return (
    <View style={{ width: LOGO, height: LOGO, borderRadius: radius.round, backgroundColor: C.shell, overflow: "hidden", alignItems: "center", justifyContent: "center" }}>
      <TokenIcon symbol={m.symbol} size={LOGO} image={marketImage(m)} />
      <View pointerEvents="none" style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, borderRadius: radius.round, borderWidth: 1, borderColor: C.hairline }} />
    </View>
  );
}

function MarketRow({ m, first, sort, open }: { m: MarketSummary; first?: boolean; sort: Sort; open: boolean }) {
  const chg = m.change_24h_pct;
  const practice = isPracticeOnly(m);
  const funding = sort === "funding";
  const f = funding ? fundingSlot(m) : null;
  const spoken = [
    m.symbol,
    m.name,
    practice ? s("market.practiceOnly") : null,
    open ? s("home.openSpoken") : null,
    m.price_usd === null ? "price not available" : priceText(m.symbol, m.price_usd),
    funding
      ? f
        ? s("home.fundingSpoken", { rate: fundingRateText(f), who: payerText(f) })
        : payerText(f)
      : chg !== null
        ? s("home.change24Spoken", { pct: signedPct(chg) })
        : null,
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <ListRow
      first={first}
      dense
      dividerInset={TEXT_INSET}
      testID={`market-${m.symbol}`}
      onPress={() => openMarket(m.symbol)}
      accessibilityLabel={spoken}
      lead={<Logo m={m} />}
      // the ticker leads and never cuts off; a small marker when the trader holds a position here
      title={
        <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
          <T step="body" weight="semibold">
            {m.symbol}
          </T>
          {open && <OpenMarker />}
        </View>
      }
      sub={
        // the name (or, under Funding, who pays) is quieter; the practice tag wraps under it when both do not fit
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: space[2], rowGap: space[1], minWidth: 0 }}>
          <T step="small" tone={C.inkSoft} numberOfLines={1} style={{ flexShrink: 1 }}>
            {funding ? payerText(f) : m.name}
          </T>
          {/* a plain tag: the row is already a button (no button in a button), and the legend under the list explains it */}
          {practice && <QuietTag label={s("market.practiceOnly")} />}
        </View>
      }
      right={
        <View style={{ alignItems: "flex-end", gap: space[1], flexShrink: 0, paddingLeft: space[2] }}>
          <SettleText value={m.price_usd} numberOfLines={1} style={text("body", { weight: "medium" })}>
            {m.price_usd === null ? "–" : priceText(m.symbol, m.price_usd)}
          </SettleText>
          {funding ? f && <Chip label={fundingRateText(f)} tone={C.ink} fill={C.sand} /> : chg !== null && <ChangeChip pct={chg} />}
        </View>
      }
    />
  );
}

/** "Open": a small indigo dot and word beside the ticker of a market the trader has a position in. */
function OpenMarker() {
  return (
    <View accessible={false} style={{ flexDirection: "row", alignItems: "center", gap: 4, height: 20, paddingHorizontal: 6, borderRadius: radius.round, backgroundColor: C.mist }}>
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: C.hero }} />
      <T step="label" weight="medium" tone={C.hero}>
        {s("home.openMarker")}
      </T>
    </View>
  );
}

/** A small figure on a tinted pill, tabular. */
function Chip({ label, tone, fill }: { label: string; tone: string; fill: string }) {
  return (
    <View style={{ height: 22, paddingHorizontal: space[2], borderRadius: radius.round, backgroundColor: fill, justifyContent: "center" }}>
      <T step="label" weight="semibold" tone={tone} figures numberOfLines={1}>
        {label}
      </T>
    </View>
  );
}

/** The 24h change: one convention, sign and figure ("+0.55%", "−0.29%") on crestSoft or troughSoft; no change on sand. */
function ChangeChip({ pct }: { pct: number }) {
  const d = direction(pct);
  return <Chip label={signedPct(pct)} tone={d > 0 ? C.crest : d < 0 ? C.trough : C.inkSoft} fill={d > 0 ? C.crestSoft : d < 0 ? C.troughSoft : C.sand} />;
}

/** Under the filters: what the list is and how it is ordered on the left, what the second figure is on the right (over its column). */
function ListCaption({ sort }: { sort: Sort }) {
  const o = SORTS.find((x) => x.id === sort) ?? SORTS[0];
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space[3] }}>
      <T step="meta" tone={C.inkSoft} numberOfLines={1} style={{ flexShrink: 1 }}>
        {s(o.caption)}
      </T>
      <T step="meta" tone={C.inkSoft}>
        {s(o.column)}
      </T>
    </View>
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
  const daily = useDailyBrief();
  const held = useMemo(() => new Set(account.open.map((p) => p.market.toUpperCase())), [account.open]);
  const failed = markets.error && !markets.data;
  const anyPractice = (all ?? []).some((m) => isPracticeOnly(m));
  const refreshMarkets = markets.refresh;
  const refreshAccount = account.refresh;
  const overview = useOverview();
  const refreshOverview = overview.refresh;
  const refresh = useCallback(() => Promise.all([refreshMarkets(), refreshAccount(), refreshOverview()]), [refreshMarkets, refreshAccount, refreshOverview]);

  return (
    <TabPage testID="markets" top={markets.data && markets.error ? <StaleNote /> : null} onRefresh={refresh}>
      <Arrive>
        <Balance />
      </Arrive>
      {/* the agent's one most important item, or one calm line; nothing without positions or anything to say */}
      {/* after time away, the daily brief takes its place for this visit */}
      {daily.brief ? (
        <DailyBrief brief={daily.brief} onDismiss={daily.dismiss} />
      ) : (
        <AgentBrief overview={overview.data} hasPositions={account.open.length > 0} />
      )}
      {account.open.length > 0 && (
        <>
          <Arrive index={1}>
            <OpenPositionsHeader count={account.open.length} />
          </Arrive>
          <Arrive index={2}>
            <OpenPositionsCard positions={account.open} hidePnl={hidden.pnl} warnPct={warnPct} onOpen={(p) => openMarket(p.market)} />
          </Arrive>
        </>
      )}
      <Arrive index={account.open.length > 0 ? 3 : 1}>
        <SectionHead label={s("home.waves")} />
      </Arrive>
      {markets.loading && !markets.data ? (
        <RowsSkeleton rows={6} />
      ) : failed ? (
        <ErrorState failure={markets.error} onRetry={markets.refresh} />
      ) : (
        <>
          <Arrive index={2} style={{ gap: space[3], paddingBottom: space[2] }}>
            <SearchField value={query} onChange={setQuery} />
            <Segmented<Sort> label={s("home.sortLabel")} value={sort} onChange={setSort} options={SORTS.map((o) => ({ value: o.id, label: s(o.label) }))} />
            <ListCaption sort={sort} />
          </Arrive>
          {list.length === 0 && query.trim() !== "" ? (
            <Arrive small>
              <T step="body" tone={C.inkSoft} style={{ paddingVertical: space[5] }}>
                {s("home.noMatch", { q: query.trim() })}
              </T>
            </Arrive>
          ) : (
            <CrossFade swapKey={sort}>
              {list.map((m, i) => (
                // while searching, rows that come back arrive at once rather than in turn
                <Arrive key={m.symbol} index={query ? 0 : i + 3}>
                  <MarketRow m={m} first={i === 0} sort={sort} open={held.has(m.symbol.toUpperCase())} />
                </Arrive>
              ))}
            </CrossFade>
          )}
        </>
      )}
      {markets.data && (
        <View testID="markets-attribution" style={{ alignItems: "center", gap: space[1], marginTop: space[5], paddingTop: space[4], borderTopWidth: 1, borderTopColor: C.hairline }}>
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
