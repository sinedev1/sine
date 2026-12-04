/**
 * Markets, the home tab: the account value large at the top, your open
 * positions as short rows, then every market as one row each. A row opens
 * that market's screen. Rows rise in one after another; prices flash teal or
 * red when they move; pull down to refresh.
 */
import { useCallback } from "react";
import { View } from "react-native";
import { router } from "expo-router";
import { useMarkets } from "../../api/hooks";
import type { MarketSummary } from "../../api/types";
import { Icon } from "../../brand/Icon";
import { Lockup } from "../../brand/Logo";
import { TokenIcon } from "../../brand/TokenIcon";
import { HiddenValue, ListLabel, ListRow, TabPage } from "../../components/controls";
import { OpenRow } from "../../components/Positions";
import { Badge, LiveBadge, Pill, T } from "../../components/primitives";
import { ErrorState, StaleNote } from "../../components/status";
import { Enter, FlashText, RowsSkeleton } from "../../lib/motion";
import { money, pctFromPct, priceParts, priceText } from "../../lib/format";
import { useAccount } from "../../session/AccountProvider";
import { useHidden, useSession } from "../../session/SessionProvider";
import { t as s } from "../../strings";
import { color as C, font, num, space, text } from "../../theme/tokens";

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
  const parts = equity !== null ? priceParts("USD", equity) : null;
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between", gap: space[3], paddingTop: space[4], paddingBottom: space[2] }}>
      <View style={{ flexShrink: 1, gap: space[1] }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
          <T step="small" tone={C.inkSoft}>
            {s("home.balance")}
          </T>
          {live ? <LiveBadge label={s("badge.live")} /> : <Badge label={s("nav.mockBadge")} />}
        </View>
        {balanceHidden ? (
          <View style={{ height: 44, justifyContent: "center" }}>
            <HiddenValue step="subtitle" />
          </View>
        ) : parts ? (
          <FlashText value={equity} testID="balance" accessibilityLabel={`${s("home.balance")}: ${money(equity!)}`} numberOfLines={1} style={[text("title", { size: 40 }), { fontVariant: ["tabular-nums"] }]}>
            {parts.whole}
            <T style={{ fontSize: 22, lineHeight: text("title", { size: 40 }).lineHeight, fontFamily: font.medium, color: C.inkSoft, fontVariant: ["tabular-nums"] }}>{parts.fraction}</T>
          </FlashText>
        ) : (
          <View style={{ height: 44 }} />
        )}
      </View>
      {kind === "phantom" && <Pill icon="plus" label={s("home.deposit")} onPress={() => router.push("/venue")} />}
    </View>
  );
}

function MarketRow({ m, first }: { m: MarketSummary; first?: boolean }) {
  const chg = m.change_24h_pct;
  const up = (chg ?? 0) >= 0;
  return (
    <ListRow
      first={first}
      testID={`market-${m.symbol}`}
      onPress={() => openMarket(m.symbol)}
      accessibilityLabel={`${m.symbol}, ${m.price_usd === null ? "price not available" : priceText(m.symbol, m.price_usd)}${chg === null ? "" : `, ${up ? s("extra.rising") : s("extra.falling")} ${pctFromPct(Math.abs(chg))} today`}`}
      lead={<TokenIcon symbol={m.symbol} size={40} />}
      title={m.symbol}
      sub={m.move_24h_abnormal ? s("home.largeMove") : m.name}
      right={
        <View style={{ alignItems: "flex-end", gap: 2 }}>
          <FlashText value={m.price_usd} numberOfLines={1} style={[text("body", { weight: "medium" }), num]}>
            {m.price_usd === null ? "–" : priceText(m.symbol, m.price_usd)}
          </FlashText>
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

export default function MarketsTab() {
  const markets = useMarkets();
  const account = useAccount();
  const hidden = useHidden();
  const list = markets.data?.markets ?? [];
  const failed = markets.error && !markets.data;
  const refreshMarkets = markets.refresh;
  const refreshAccount = account.refresh;
  const refresh = useCallback(() => Promise.all([refreshMarkets(), refreshAccount()]), [refreshMarkets, refreshAccount]);

  return (
    <TabPage testID="markets" top={markets.data && markets.error ? <StaleNote /> : null} onRefresh={refresh}>
      <Balance />
      {account.open.length > 0 && (
        <>
          <ListLabel label={s("pos.title")} />
          {account.open.map((p, i) => (
            <Enter key={p.id} index={i}>
              <OpenRow p={p} first={i === 0} hidePnl={hidden.pnl} onPress={() => openMarket(p.market)} />
            </Enter>
          ))}
        </>
      )}
      <ListLabel label={s("home.waves")} />
      {markets.loading && !markets.data ? (
        <RowsSkeleton rows={3} />
      ) : failed ? (
        <ErrorState failure={markets.error} onRetry={markets.refresh} />
      ) : (
        list.map((m, i) => (
          <Enter key={m.symbol} index={i + account.open.length}>
            <MarketRow m={m} first={i === 0} />
          </Enter>
        ))
      )}
    </TabPage>
  );
}
