/**
 * Wallet: the account in one place. Account value on the indigo hero; cash available to trade,
 * margin in open positions and the result on them, then the breakdown
 * (closed results, fees, funding, starting balance), all from GET /portfolio
 * via AccountProvider. Practice or real is said plainly: play money on paper;
 * with Phantom, the Phoenix account's USDC and the wallet address
 * (GET /venue/account), with a row to the venue screen for deposits.
 * Activity is the closed positions. The hide-numbers setting applies as on
 * You; margin health (risk) always shows. Each group of figures sits on its
 * own raised card.
 */
import type { ReactNode } from "react";
import { View } from "react-native";
import { router } from "expo-router";
import { api } from "../api/client";
import { usePolled } from "../api/hooks";
import { Icon } from "../brand/Icon";
import { HiddenValue, ListLabel, ListRow, Page } from "../components/controls";
import { ClosedRow, EmptyState } from "../components/Positions";
import { Badge, LiveBadge, T } from "../components/primitives";
import { ErrorState } from "../components/status";
import { Card, HeroField } from "../components/surface";
import { money, moneyParts, pctText, pnlText } from "../lib/format";
import { Arrive, RowsSkeleton, SettleText, Skeleton } from "../lib/motion";
import { useAccount } from "../session/AccountProvider";
import { useHidden, useSession } from "../session/SessionProvider";
import { t as s } from "../strings";
import { color as C, font, onHero, radius, space, text } from "../theme/tokens";

const short = (a: string) => (a.length > 10 ? `${a.slice(0, 4)}…${a.slice(-4)}` : a);

/** A label and its value on a sand hairline (as list rows on the page); the value may be the hidden state. */
function Fig({ label, children, first }: { label: string; children: ReactNode; first?: boolean }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space[4], minHeight: 48, paddingVertical: space[2], borderTopWidth: first ? 0 : 1, borderTopColor: C.sand }}>
      <T step="small" tone={C.inkSoft} style={{ flexShrink: 1 }}>
        {label}
      </T>
      {typeof children === "string" ? (
        <T step="body" weight="medium" figures numberOfLines={1}>
          {children}
        </T>
      ) : (
        children
      )}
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

  /** a balance: hidden with "Hide all money", or when the server left it out */
  const bal = (v: number | null | undefined, hide = hidden.balances): ReactNode =>
    hide || (v == null && serverHid) ? <HiddenValue compact /> : v == null ? s("wallet.notReported") : money(v);
  /** a result, in its colour: hidden with any hide setting */
  const result = (v: number | null | undefined): ReactNode =>
    hidden.pnl || (v == null && serverHid) ? (
      <HiddenValue compact />
    ) : v == null ? (
      s("wallet.notReported")
    ) : (
      <T step="body" weight="medium" tone={v >= 0 ? C.crest : C.trough} figures numberOfLines={1}>
        {pnlText(v)}
      </T>
    );

  const equity = a?.equity_usd ?? null;
  const parts = equity !== null ? moneyParts(equity) : null;
  const funding = a?.funding_paid_usd ?? null;
  const v = venue.data;

  return (
    <Page title={s("wallet.title")} testID="wallet" arrive={false}>
      {portfolio.loading && !pf ? (
        <View accessibilityLabel={s("pf.loading")} style={{ gap: space[4], marginTop: space[3] }}>
          <Skeleton width="100%" height={150} style={{ borderRadius: radius.lg }} />
          <RowsSkeleton rows={4} />
        </View>
      ) : !pf || !a ? (
        <ErrorState failure={portfolio.error} onRetry={refresh} />
      ) : (
        <>
          <Arrive>
            <HeroField testID="wallet-hero" style={{ marginTop: space[3], gap: space[2] }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
                <T step="small" tone={onHero.soft}>
                  {s("wallet.value")}
                </T>
                {live ? <LiveBadge onDark label={s("badge.live")} /> : <Badge label={s("badge.practice")} />}
              </View>
              {hidden.balances || (equity === null && serverHid) ? (
                <View style={{ height: 52, justifyContent: "center" }}>
                  <HiddenValue step="subtitle" onDark />
                </View>
              ) : parts ? (
                <SettleText
                  value={equity}
                  base={onHero.text}
                  up={C.crestSoft}
                  down={C.troughSoft}
                  testID="wallet-value"
                  accessibilityLabel={`${s("wallet.value")}: ${money(equity!)}`}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.6}
                  style={[text("title", { size: 44 }), { fontVariant: ["tabular-nums"] }]}
                >
                  {parts.whole}
                  <T style={{ fontSize: 24, lineHeight: text("title", { size: 44 }).lineHeight, fontFamily: font.medium, color: onHero.soft, fontVariant: ["tabular-nums"] }}>{parts.fraction}</T>
                </SettleText>
              ) : (
                <T step="subtitle" tone={onHero.soft}>
                  {s("wallet.notReported")}
                </T>
              )}
              <View style={{ flexDirection: "row", alignItems: "flex-start", gap: space[2], marginTop: space[2] }}>
                <Icon name={live ? "wallet" : "info"} size={16} color={onHero.soft} />
                <T step="small" tone={onHero.soft} style={{ flex: 1 }}>
                  <T step="small" weight="medium" tone={onHero.text}>
                    {live ? s("wallet.realTitle") : s("wallet.practiceTitle")}.{" "}
                  </T>
                  {live ? s("wallet.realLine") : s("wallet.practiceLine")}
                </T>
              </View>
            </HeroField>
          </Arrive>

          <Arrive index={1}>
            <Card style={{ marginTop: space[5] }}>
              <Fig first label={s("wallet.cash")}>
                {bal(a.cash_balance_usd)}
              </Fig>
              <Fig label={s("wallet.margin")}>{bal(a.margin_used_usd)}</Fig>
              <Fig label={s("wallet.unrealized")}>{result(a.unrealized_pnl_usd)}</Fig>
              {/* risk is never hidden */}
              <Fig label={s("wallet.health")}>{s("wallet.healthValue", { pct: pctText(Math.max(0, Math.min(1, a.margin_health)), 0) })}</Fig>
            </Card>
          </Arrive>

          <Arrive index={2}>
            <ListLabel label={s("wallet.breakdown")} />
            <Card>
              <Fig first label={s("wallet.realized")}>
                {result(a.realized_pnl_usd)}
              </Fig>
              <Fig label={s("wallet.fees")}>{bal(a.fees_paid_usd)}</Fig>
              <Fig label={funding !== null && funding < 0 ? s("wallet.fundingGot") : s("wallet.fundingPaid")}>{bal(funding === null ? null : Math.abs(funding))}</Fig>
              <Fig label={s("wallet.start")}>{bal(a.starting_balance_usd)}</Fig>
            </Card>
          </Arrive>

          <Arrive index={3}>
          {phantom && (
            <>
              <ListLabel label={s("wallet.phoenix")} right={<LiveBadge label={s("badge.live")} />} />
              {venue.loading && !v ? (
                <RowsSkeleton rows={2} />
              ) : !v ? (
                <T step="small" tone={C.inkSoft} style={{ paddingVertical: space[3] }}>
                  {s("wallet.venueFailed")}
                </T>
              ) : (
                <Card>
                  {v.registered ? (
                    <>
                      <Fig first label={s("wallet.usdc")}>
                        {bal(v.account.equity_usd)}
                      </Fig>
                      <Fig label={s("wallet.free")}>{bal(v.account.free_collateral_usd)}</Fig>
                    </>
                  ) : (
                    <T step="small" tone={C.inkSoft} style={{ paddingVertical: space[3] }}>
                      {s("wallet.notRegistered")}
                    </T>
                  )}
                  <Fig label={s("wallet.address")}>
                    <T step="body" weight="medium" figures accessibilityLabel={v.wallet}>
                      {short(v.wallet || wallet?.address || "")}
                    </T>
                  </Fig>
                </Card>
              )}
              <Card style={{ marginTop: space[3] }}>
              <ListRow
                first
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
          {history.length === 0 ? (
            <T step="body" tone={C.inkSoft} style={{ paddingVertical: space[3] }}>
              {s("empty.history")}
            </T>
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
