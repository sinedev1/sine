/**
 * Wallet: the account in one place, all from GET /portfolio via AccountProvider.
 *
 * - The hero: account value (equity) and whether the account is live or
 *   practice. Only the label and the figure sit on the waves; the venue line
 *   ("Trades on Phoenix") sits under the hero.
 * - The money: available to trade, margin in use, unrealized P&L, each with a
 *   one-tap explanation, and the identity they satisfy when it is exact to the cent.
 * - Risk: maintenance margin used, from `margin_health` (1 − maintenance margin /
 *   the collateral backing it, for the part of the account closest to
 *   liquidation; Phoenix margin account or practice position). Lower is safer;
 *   100% is where liquidation starts (Phoenix riskTier "liquidatable" once
 *   effective collateral < maintenance margin). Its tone comes from the venue's
 *   own risk tier, never from thresholds of ours. Never hidden.
 * - Results and costs: realized P&L, fees, funding and the starting balance on
 *   practice. Phoenix does not report them to sine (no fills are read back), so
 *   a live account gets one note that says so instead of four empty rows.
 * - Phoenix (a Phantom wallet on the live venue): the wallet address and the
 *   deposit row (GET /venue/account).
 * - Trading history: closed positions (practice only; live history is not read).
 * The hide-numbers setting applies as on You.
 */
import type { ReactNode } from "react";
import { View } from "react-native";
import { router } from "expo-router";
import { api } from "../api/client";
import { usePolled } from "../api/hooks";
import { Icon } from "../brand/Icon";
import { EmptyNote, FigureLabel } from "../components/AccountControls";
import { HiddenValue, ListLabel, ListRow, Page } from "../components/controls";
import { ClosedRow, EmptyState } from "../components/Positions";
import { Badge, LiveBadge, T } from "../components/primitives";
import { ErrorState } from "../components/status";
import { Card, HeroField } from "../components/surface";
import { maintenanceUsed, riskTierLevel, walletIdentity } from "../lib/accountView";
import { money, moneyParts, pctText, pnlText } from "../lib/format";
import { Arrive, RowsSkeleton, SettleText, Skeleton } from "../lib/motion";
import { useAccount } from "../session/AccountProvider";
import { useHidden, useSession } from "../session/SessionProvider";
import { t as s, type StringKey } from "../strings";
import { color as C, font, onHero, radius, space, text } from "../theme/tokens";

const short = (a: string) => (a.length > 10 ? `${a.slice(0, 4)}…${a.slice(-4)}` : a);

/** A label (with its explanation) and its value on a sand hairline; the value may be the hidden state. */
function Fig({ label, tip, children, first, line }: { label: string; tip: string; children: ReactNode; first?: boolean; line?: ReactNode }) {
  return (
    <View style={{ minHeight: 48, paddingVertical: space[2], justifyContent: "center", borderTopWidth: first ? 0 : 1, borderTopColor: C.sand }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space[4] }}>
        <FigureLabel label={label} tip={tip} />
        {typeof children === "string" ? (
          <T step="body" weight="medium" figures numberOfLines={1}>
            {children}
          </T>
        ) : (
          children
        )}
      </View>
      {line}
    </View>
  );
}

export default function WalletScreen() {
  const { status, userId, kind, wallet } = useSession();
  const { portfolio, history, simulated, refresh } = useAccount();
  const hidden = useHidden();
  // the Phoenix section only for a Phantom wallet on the live venue (a practice backend has no Phoenix account to show)
  const phantom = status === "signedIn" && kind === "phantom" && simulated === false;
  const venue = usePolled(phantom && userId ? `venue:${userId}` : null, api.venueAccount, 60_000);

  if (status !== "signedIn") {
    return (
      <Page title={s("wallet.title")} testID="wallet">
        <EmptyState line={s("pos.signedOut")} action={s("acct.signIn")} onAction={() => router.push("/welcome")} />
      </Page>
    );
  }

  const pf = portfolio.data;
  const a = pf?.account ?? null;
  const live = simulated === false;
  const serverHid = !!pf?.hidden;
  const tip = (k: "equity" | "cash" | "margin" | "health") => s(`wallet.tip.${k}${live ? "Live" : "Practice"}` as StringKey);

  /** a balance: hidden with "Hide all money", or when the server left it out */
  const bal = (v: number | null | undefined, hide = hidden.balances): ReactNode =>
    hide || v == null ? <HiddenValue compact /> : money(v);
  /** a result, in its colour: hidden with any hide setting */
  const result = (v: number | null | undefined): ReactNode =>
    hidden.pnl || v == null ? (
      <HiddenValue compact />
    ) : (
      <T step="body" weight="medium" tone={v > 0 ? C.crest : v < 0 ? C.trough : C.ink} figures numberOfLines={1}>
        {pnlText(v)}
      </T>
    );

  const equity = a?.equity_usd ?? null;
  const parts = equity !== null ? moneyParts(equity) : null;
  const funding = a?.funding_paid_usd ?? null;
  const used = maintenanceUsed(a?.margin_health);
  const level = riskTierLevel(a?.risk_tier);
  const identity = a && !hidden.balances && !hidden.pnl ? walletIdentity({ available: a.cash_balance_usd, margin: a.margin_used_usd, unrealized: a.unrealized_pnl_usd, equity }) : null;
  // Phoenix reports none of these to sine; practice always has them (null there only when hidden)
  const noHistory = live && a != null && a.realized_pnl_usd == null && a.fees_paid_usd == null && a.funding_paid_usd == null && a.starting_balance_usd == null;
  const v = venue.data;

  return (
    <Page title={s("wallet.title")} testID="wallet" arrive={false}>
      {portfolio.loading && !pf ? (
        <View accessibilityLabel={s("pf.loading")} style={{ gap: space[4], marginTop: space[3] }}>
          <Skeleton width="100%" height={130} style={{ borderRadius: radius.lg }} />
          <RowsSkeleton rows={4} />
        </View>
      ) : !pf || !a ? (
        <ErrorState failure={portfolio.error} onRetry={refresh} />
      ) : (
        <>
          <Arrive>
            <HeroField testID="wallet-hero" style={{ marginTop: space[3], gap: space[2] }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
                <FigureLabel label={s("wallet.equity")} tip={tip("equity")} tone={onHero.soft} />
                {live ? <LiveBadge label={s("badge.live")} /> : <Badge label={s("badge.practice")} />}
              </View>
              {hidden.balances || (equity === null && serverHid) ? (
                <View style={{ height: 52, justifyContent: "center" }}>
                  <HiddenValue step="subtitle" />
                </View>
              ) : parts ? (
                <SettleText
                  value={equity}
                  base={onHero.text}
                  up={C.crest}
                  down={C.trough}
                  testID="wallet-value"
                  accessibilityLabel={`${s("wallet.equity")}: ${money(equity!)}`}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.6}
                  style={[text("title", { size: 44 }), { fontVariant: ["tabular-nums"] }]}
                >
                  {parts.whole}
                  <T style={{ fontSize: 24, lineHeight: text("title", { size: 44 }).lineHeight, fontFamily: font.medium, color: onHero.soft, fontVariant: ["tabular-nums"] }}>{parts.fraction}</T>
                </SettleText>
              ) : (
                <View style={{ height: 52, justifyContent: "center" }}>
                  <HiddenValue step="subtitle" />
                </View>
              )}
            </HeroField>
            {/* the venue, off the waves */}
            <View style={{ flexDirection: "row", alignItems: "center", gap: space[2], marginTop: space[3], paddingHorizontal: space[1] }}>
              <Icon name={live ? "wallet" : "info"} size={16} color={C.inkSoft} />
              <T step="small" tone={C.inkSoft} style={{ flex: 1 }}>
                {live ? s("wallet.realLine") : s("wallet.practiceLine")}
              </T>
            </View>
          </Arrive>

          <Arrive index={1}>
            <Card style={{ marginTop: space[5] }}>
              <Fig first label={s("wallet.cash")} tip={tip("cash")}>
                {bal(a.cash_balance_usd)}
              </Fig>
              <Fig label={s("wallet.margin")} tip={tip("margin")}>
                {bal(a.margin_used_usd)}
              </Fig>
              <Fig label={s("wallet.unrealized")} tip={s("wallet.tip.unrealized")}>
                {result(a.unrealized_pnl_usd)}
              </Fig>
            </Card>
            {identity && (
              <T step="label" tone={C.inkSoft} figures style={{ marginTop: space[2], paddingHorizontal: space[1] }}>
                {s(identity === "exact" ? "wallet.sumExact" : "wallet.sumWithPnl")}
              </T>
            )}

            {/* risk is never hidden */}
            {used !== null && (
              <Card style={{ marginTop: space[4] }} testID="wallet-risk">
                <Fig
                  first
                  label={s("wallet.health")}
                  tip={tip("health")}
                  line={
                    <T step="small" tone={level === "ok" ? C.inkSoft : C.trough} weight={level === "ok" ? "regular" : "medium"} style={{ marginTop: 2 }}>
                      {pf.open_positions === 0 ? s("wallet.healthNone") : s("wallet.healthLine")}
                    </T>
                  }
                >
                  <T step="body" weight={level === "critical" ? "semibold" : "medium"} tone={level === "ok" ? C.ink : C.trough} figures>
                    {pctText(used, 0)}
                  </T>
                </Fig>
              </Card>
            )}
          </Arrive>

          <Arrive index={2}>
            <ListLabel label={s("wallet.breakdown")} />
            {noHistory ? (
              <EmptyNote icon="info" title={s("wallet.historyMissing")} testID="wallet-no-history" />
            ) : (
              <Card>
                <Fig first label={s("wallet.realized")} tip={s("wallet.tip.realized")}>
                  {result(a.realized_pnl_usd)}
                </Fig>
                <Fig label={s("wallet.fees")} tip={s("wallet.tip.fees")}>
                  {bal(a.fees_paid_usd)}
                </Fig>
                <Fig label={funding !== null && funding < 0 ? s("wallet.fundingGot") : s("wallet.fundingPaid")} tip={s("wallet.tip.funding")}>
                  {bal(funding === null ? null : Math.abs(funding))}
                </Fig>
                <Fig label={s("wallet.start")} tip={s("wallet.tip.start")}>
                  {bal(a.starting_balance_usd)}
                </Fig>
              </Card>
            )}
          </Arrive>

          <Arrive index={3}>
            {phantom && (
              <>
                <ListLabel label={s("wallet.phoenix")} />
                <Card>
                  {venue.loading && !v ? (
                    <RowsSkeleton rows={1} />
                  ) : !v ? (
                    <T step="small" tone={C.inkSoft} style={{ paddingVertical: space[3] }}>
                      {s("wallet.venueFailed")}
                    </T>
                  ) : !v.registered ? (
                    <T step="small" tone={C.inkSoft} style={{ paddingVertical: space[3] }}>
                      {s("wallet.notRegistered")}
                    </T>
                  ) : null}
                  <View style={{ minHeight: 48, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space[4], borderTopWidth: v && v.registered ? 0 : 1, borderTopColor: C.sand }}>
                    <T step="small" tone={C.inkSoft}>
                      {s("wallet.address")}
                    </T>
                    <T step="body" weight="medium" figures accessibilityLabel={v?.wallet || wallet?.address || ""}>
                      {short(v?.wallet || wallet?.address || "")}
                    </T>
                  </View>
                  <ListRow
                    testID="wallet-venue"
                    onPress={() => router.push("/venue")}
                    lead={
                      <View style={{ width: 40, height: 40, borderRadius: radius.round, backgroundColor: C.sand, alignItems: "center", justifyContent: "center" }}>
                        <Icon name="plus" size={22} color={C.hero} />
                      </View>
                    }
                    title={v && !v.registered ? s("wallet.venueRowSetUp") : s("wallet.venueRow")}
                    sub={s("wallet.venueRowLine")}
                    right={<Icon name="chevron-right" size={20} color={C.inkSoft} />}
                  />
                </Card>
              </>
            )}

            <ListLabel label={s("wallet.activity")} />
            {live ? (
              <EmptyNote icon="history" title={s("you.historyLiveEmpty")} line={s("wallet.historyLiveEmpty")} />
            ) : history.length === 0 ? (
              <EmptyNote icon="history" title={s("you.historyEmpty")} line={s("you.historyEmptyLine")} />
            ) : (
              <Card testID="activity-card">
                {history.slice(0, 30).map((p, i) => (
                  <Arrive key={p.id} small index={i}>
                    <ClosedRow p={p} first={i === 0} hidePnl={hidden.pnl} />
                  </Arrive>
                ))}
              </Card>
            )}
          </Arrive>
        </>
      )}
    </Page>
  );
}
