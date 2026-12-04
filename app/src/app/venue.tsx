/**
 * Live trading on Phoenix: a guided page for a new wallet. 1. Register a
 * Phoenix trader account. 2. Deposit a few USDC. Both use the backend's
 * unsigned builds (POST /venue/register/build, /venue/deposit/build); the
 * confirm dialog shows what the transaction does before Phantom is opened.
 * Registration goes to Phoenix (submit_to), which adds its signature and
 * sends it; the deposit is sent by the app. Progress is read with
 * GET /venue/tx/:signature. Nothing is sent without the tap on confirm.
 */
import { useCallback, useEffect, useState } from "react";
import { View } from "react-native";
import { router } from "expo-router";
import { api } from "../api/client";
import type { VenueAccount, VenueTx } from "../api/types";
import { Page, SectionTitle, SettingRow, TextField } from "../components/controls";
import { ConfirmDialog, useToast } from "../components/overlays";
import { Button, T } from "../components/primitives";
import { Loading } from "../components/status";
import { money, parseAmount } from "../lib/format";
import { useAccount } from "../session/AccountProvider";
import { useSession } from "../session/SessionProvider";
import { t as s } from "../strings";
import { color as C, space } from "../theme/tokens";
import { tradeMessage } from "../trading/messages";

type Step = "register" | "deposit";
type Flow = { step: Step; tx: VenueTx | null; error: string | null; busy: string | null };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MAX_DEPOSIT = 25;

export default function VenueScreen() {
  const { wallet, kind, status } = useSession();
  const account = useAccount();
  const toast = useToast();
  const [venue, setVenue] = useState<VenueAccount | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [amount, setAmount] = useState("5");
  const [flow, setFlow] = useState<Flow | null>(null);

  const load = useCallback(() => {
    setLoadError(null);
    api
      .venueAccount()
      .then(setVenue)
      .catch((e) => setLoadError(tradeMessage(e)));
  }, []);
  useEffect(() => {
    if (status === "signedIn") load();
  }, [status, load]);

  const start = (step: Step) => {
    const amt = parseAmount(amount);
    if (step === "deposit" && !(amt > 0 && amt <= MAX_DEPOSIT)) {
      toast({ text: s("venue.amountRange", { max: money(MAX_DEPOSIT) }), icon: "info", tone: "plain" });
      return;
    }
    setFlow({ step, tx: null, error: null, busy: null });
    (step === "register" ? api.buildRegister() : api.buildDeposit(amt))
      .then((tx) => setFlow((f) => (f ? { ...f, tx } : f)))
      .catch((e) => setFlow((f) => (f ? { ...f, error: tradeMessage(e) } : f)));
  };

  const confirm = async () => {
    const f = flow;
    if (!f?.tx || !wallet?.signTransaction) return;
    try {
      setFlow((x) => (x ? { ...x, busy: s("stage.signing"), error: null } : x));
      const signed = await wallet.signTransaction(f.tx.transaction.transaction);
      setFlow((x) => (x ? { ...x, busy: s("stage.sending") } : x));
      const chain = await import("../wallet/chain");
      const sig = f.tx.submit_to ? await chain.submitRegistration(f.tx.submit_to, signed, wallet.address) : await chain.sendSignedTransaction(signed);
      setFlow((x) => (x ? { ...x, busy: s("stage.settling") } : x));
      let st = await api.venueTx(sig);
      for (let i = 0; i < 45 && (st.status === "not_found" || st.status === "processed"); i++) {
        await sleep(2000);
        st = await api.venueTx(sig);
      }
      if (st.status === "failed") throw new Error(s("trade.err.failedOnChain"));
      if (st.status !== "confirmed" && st.status !== "finalized") throw new Error(s("trade.err.stillPending"));
      setFlow(null);
      toast({ text: f.step === "register" ? s("venue.registered") : s("venue.deposited"), icon: "check", tone: "plain" });
      load();
      account.refresh();
    } catch (e) {
      setFlow((x) => (x ? { ...x, busy: null, error: tradeMessage(e) } : x));
    }
  };

  if (status !== "signedIn" || kind !== "phantom") {
    return (
      <Page title={s("nav.venue")} line={s("venue.needsPhantom")}>
        <View style={{ marginTop: space[5] }}>
          <Button tone="hero" label={s("welcome.phantom")} onPress={() => router.push("/welcome")} />
        </View>
      </Page>
    );
  }

  return (
    <Page title={s("nav.venue")} line={s("venue.line")} testID="venue">
      {!venue && !loadError && <Loading line={s("venue.loading")} />}
      {loadError && (
        <View style={{ marginTop: space[5], gap: space[3] }}>
          <T step="body">{loadError}</T>
          <Button tone="quiet" label={s("app.retry")} onPress={load} />
        </View>
      )}
      {venue && (
        <>
          {!venue.building_enabled && (
            <T step="small" weight="medium" style={{ marginTop: space[4] }}>
              {s("venue.buildingOff")}
            </T>
          )}
          <SectionTitle title={s("venue.step1")} line={s("venue.step1Line")} />
          <SettingRow
            label={venue.registered ? s("venue.isRegistered") : s("venue.notRegistered")}
            control={
              venue.registered ? undefined : (
                <Button tone="hero" label={s("venue.register")} disabled={!venue.building_enabled} onPress={() => venue.building_enabled && start("register")} />
              )
            }
          />
          <SectionTitle title={s("venue.step2")} line={s("venue.step2Line", { max: money(MAX_DEPOSIT) })} />
          <SettingRow
            label={s("venue.free")}
            line={`${money(venue.account.free_collateral_usd)} · ${s("venue.equity")} ${money(venue.account.equity_usd)}`}
            below={
              venue.registered ? (
                <View style={{ gap: space[3] }}>
                  <TextField prefix="$" value={amount} onChangeText={(v) => setAmount(v.replace(/[^0-9.]/g, ""))} inputMode="decimal" keyboardType="decimal-pad" accessibilityLabel={s("venue.amount")} />
                  <Button tone="hero" label={s("venue.deposit")} disabled={!venue.building_enabled} onPress={() => venue.building_enabled && start("deposit")} />
                </View>
              ) : (
                <T step="small" tone={C.inkSoft}>
                  {s("venue.registerFirst")}
                </T>
              )
            }
          />
          <T step="small" tone={C.inkSoft} style={{ marginTop: space[5] }}>
            {s("venue.foot")}
          </T>
        </>
      )}

      {flow && (
        <ConfirmDialog
          visible
          tone="hero"
          icon="wallet"
          title={flow.step === "register" ? s("venue.registerTitle") : s("venue.depositTitle", { amount: money(parseAmount(amount) || 0) })}
          body={flow.tx ? flow.tx.transaction.description : s("confirm.waitingFigures")}
          note={s("confirm.liveNote")}
          confirmLabel={s("confirm.signInPhantom")}
          confirmDisabled={!flow.tx}
          busyLabel={flow.busy}
          error={flow.error}
          onCancel={() => setFlow(null)}
          onConfirm={confirm}
        />
      )}
    </Page>
  );
}
