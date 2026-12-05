/**
 * Why a note fired: the rule it checked, what it saw, the market and the
 * position at that moment, who wrote the words and where the figures came
 * from. Everything is read from the message's evidence (the trigger snapshot
 * stored with it); a field that is not there is left out.
 */
import { useState } from "react";
import { View } from "react-native";
import { alertEvidence, type EvidenceRow } from "../../api/cards";
import type { AgentMessage } from "../../api/types";
import { t as s } from "../../strings";
import { color as C, space } from "../../theme/tokens";
import { ListLabel } from "../controls";
import { Sheet } from "../overlays";
import { LinkButton, T } from "../primitives";
import { Figure } from "../TradeDialogs";

const KIND_LABEL: Record<string, string> = {
  invalidation_hit: s("settings.t.invalidation"),
  liq_distance: s("settings.t.liq"),
  abnormal_move: s("settings.t.abnormal"),
  normal_move: s("settings.t.normal"),
  funding_extreme: s("settings.t.funding"),
  oi_shift: s("settings.t.oi"),
  horizon_reached: s("settings.t.horizon"),
  close_in_drawdown: s("settings.t.checkin"),
  overtrading: s("settings.t.overtrading"),
};

const WORDS: Record<string, string> = {
  liqRule: s("ev.liqRule"),
  liqSaw: s("ev.liqSaw"),
  moveRule: s("ev.moveRule"),
  moveSaw: s("ev.moveSaw"),
  move24h: s("ev.move24h"),
  usualDay: s("ev.usualDay"),
  fundingRule: s("ev.fundingRule"),
  fundingSaw: s("ev.fundingSaw"),
  fundingRate: s("ev.fundingRate"),
  perHour: s("ev.perHour"),
  perHours: s("ev.perHours"),
  hours: s("ev.hours"),
  oiRule: s("ev.oiRule"),
  oiSaw: s("ev.oiSaw"),
  planRule: s("ev.planRule"),
  planSaw: s("ev.planSaw"),
  yourWords: s("ev.yourWords"),
  horizonRule: s("ev.horizonRule"),
  price: s("ev.price"),
  entry: s("ev.entry"),
  liquidation: s("ev.liquidation"),
  position: s("ev.position"),
  long: s("ticket.sideLong"),
  short: s("ticket.sideShort"),
};

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : null);

function Rows({ rows }: { rows: EvidenceRow[] }) {
  return (
    <View>
      {rows.map((r) => (
        <Figure key={r.label} label={r.label} value={r.value} />
      ))}
    </View>
  );
}

export function AlertDetailSheet({ m: open, onClose, onOpenMarket }: { m: AgentMessage | null; onClose: () => void; onOpenMarket?: (market: string) => void }) {
  // the last note stays in the sheet while it slides away
  const [last, setLast] = useState(open);
  if (open && open !== last) setLast(open);
  const m = open ?? last;
  const ev = m ? alertEvidence(m, KIND_LABEL, WORDS) : null;
  const firedAt = when(ev?.firedAt ?? m?.created_at ?? null);
  return (
    <Sheet visible={!!open} title={s("ev.title")} onClose={onClose} testID="alert-detail">
      {m && (
        <View style={{ paddingBottom: space[3], gap: space[2] }}>
          <T step="body" weight="medium">
            {m.title}
          </T>
          <T step="small" tone={C.inkSoft} figures>
            {m.body}
          </T>
          {!ev ? (
            <T step="small" tone={C.inkSoft} style={{ marginTop: space[3] }}>
              {s("ev.none")}
            </T>
          ) : (
            <>
              <ListLabel label={s("ev.rule")} />
              <Rows rows={[{ label: s("ev.checked"), value: ev.kind }, ...(firedAt ? [{ label: s("ev.firedAt"), value: firedAt }] : []), ...ev.condition]} />
              {ev.atTheTime.length > 0 && (
                <>
                  <ListLabel label={ev.market ? s("ev.atTheTimeMarket", { market: ev.market }) : s("ev.atTheTime")} />
                  <Rows rows={ev.atTheTime} />
                </>
              )}
              <T step="small" tone={C.inkSoft} style={{ marginTop: space[3] }}>
                {[ev.writtenBy === "llm" ? s("ev.byModel") : ev.writtenBy === "template" ? s("ev.byTemplate") : null, s("ev.source")].filter(Boolean).join(" ")}
              </T>
            </>
          )}
          {ev?.market && onOpenMarket && (
            <View style={{ marginTop: space[2] }}>
              <LinkButton label={s("chat.alertOpen")} onPress={() => onOpenMarket(ev.market!)} />
            </View>
          )}
        </View>
      )}
    </Sheet>
  );
}
