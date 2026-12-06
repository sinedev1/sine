/**
 * A closed trade (GET /positions/:id/debrief), opened from a closed position
 * row or from the close sheet's "See the debrief".
 *
 * - The result, large: the net result, marked "Estimate" when the backend
 *   could not read it exactly, "Result not available" when it could not read
 *   it at all; under it the parts the backend has (before fees and funding,
 *   fees, funding) and how long it was held.
 * - With a plan: the plan in the trader's words, and what happened against it
 *   (the backend's sentence). The process facts as plain rows with a check or
 *   a dash, never a score or a verdict. The reason given at close, if any.
 * - The position's story as a timeline (PositionStory).
 * - One link that opens the Agent tab with a question about this trade (the
 *   position goes with it, through prepareQuestion).
 *
 * Every figure is the backend's; nothing is computed here. Hiding P&L hides
 * the result and its parts (tap the dots to show them) and the details of a
 * reduce or the close in the story. A debrief that is not there (the endpoint
 * not deployed, or no record) reads as one calm line.
 */
import { useState } from "react";
import { View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { Icon } from "../../brand/Icon";
import { prepareQuestion } from "../../api/chat";
import type { Debrief } from "../../api/debrief";
import { CLOSE_REASONS, givenReason, saveCloseReason, useReplay } from "../../api/replay";
import { useDebrief, useRevealParam } from "../../components/DebriefStory";
import { HiddenValue, ListLabel, Page } from "../../components/controls";
import { EmptyState, Pnl } from "../../components/Positions";
import { PositionStory } from "../../components/PositionStory";
import { LinkButton, Pill, QuietTag, T } from "../../components/primitives";
import { ErrorState, Loading } from "../../components/status";
import { Card } from "../../components/surface";
import { TradeReplay } from "../../components/TradeReplay";
import { signedMoney } from "../../lib/homeView";
import { Arrive } from "../../lib/motion";
import { useHidden } from "../../session/SessionProvider";
import { t as s } from "../../strings";
import { color as C, space } from "../../theme/tokens";

const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });

export default function TradeScreen() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const positionId = typeof id === "string" && id ? id : null;
  const debrief = useDebrief(positionId);
  const hiddenPnl = useHidden().pnl;
  const replay = useReplay(positionId, useRevealParam());
  const d = debrief.data;

  if (!d) {
    return (
      <Page title="" testID="trade">
        {debrief.phase === "loading" ? (
          <Loading />
        ) : debrief.phase === "failed" ? (
          <ErrorState failure={null} onRetry={debrief.retry} />
        ) : (
          <EmptyState line={s("debrief.missing")} />
        )}
      </Page>
    );
  }

  const hidden = hiddenPnl || d.hidden;
  const sideWord = d.side === "long" ? s("ticket.sideLong") : s("ticket.sideShort");
  const closedAt = [...d.events].reverse().find((e) => e.kind === "closed")?.at ?? null;
  const line =
    d.leverage === null
      ? sideWord
      : closedAt
        ? s("debrief.lineClosed", { side: sideWord, leverage: d.leverage, date: day(closedAt) })
        : s("debrief.line", { side: sideWord, leverage: d.leverage });

  const ask = () => {
    const q = s("debrief.askQ", { market: d.market });
    if (positionId) prepareQuestion(q, d.market, { position_id: positionId });
    router.navigate({ pathname: "/agent", params: { market: d.market, ask: String(Date.now()), q } });
  };

  return (
    <Page title={s("debrief.title", { market: d.market })} line={line} testID="trade" arrive={false}>
      <Arrive index={0}>
        <ResultCard d={d} hidden={hidden} />
      </Arrive>
      <Arrive index={1}>
        <PlanCard d={d} positionId={closedAt ? positionId : null} />
      </Arrive>
      {replay && (
        <Arrive index={2}>
          {/* funding is already a row of the result card */}
          <TradeReplay replay={d.funding_usd !== null ? { ...replay, facts: replay.facts.filter((f) => f.label.trim().toLowerCase() !== s("debrief.funding").toLowerCase()) } : replay} hidePnl={hidden} />
        </Arrive>
      )}
      {d.events.length > 0 && (
        <Arrive index={replay ? 3 : 2}>
          <ListLabel label={s("debrief.story")} />
          <Card testID="trade-story">
            <View style={{ paddingVertical: space[3] }}>
              <PositionStory events={d.events} hideResults={hidden} />
            </View>
          </Card>
        </Arrive>
      )}
      <Arrive index={replay ? 4 : 3}>
        <View style={{ marginTop: space[5], flexDirection: "row", alignItems: "center", gap: space[2] }}>
          <Icon name="agent" size={16} color={C.hero} />
          <LinkButton label={s("debrief.ask")} onPress={ask} />
        </View>
      </Arrive>
    </Page>
  );
}

/** A label and its figure on a sand hairline, as the market screen's position details. */
function Row({ label, value, first }: { label: string; value: string | null; first?: boolean }) {
  return (
    <View
      accessible
      accessibilityLabel={`${label}: ${value ?? s("hide.hiddenLabel")}`}
      style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space[4], minHeight: 44, paddingVertical: space[2], borderTopWidth: first ? 0 : 1, borderTopColor: C.sand }}
    >
      <T step="small" tone={C.inkSoft} style={{ flexShrink: 1 }}>
        {label}
      </T>
      {value === null ? (
        <HiddenValue step="small" compact />
      ) : (
        <T step="small" weight="medium" figures>
          {value}
        </T>
      )}
    </View>
  );
}

function ResultCard({ d, hidden }: { d: Debrief; hidden: boolean }) {
  const known = d.result_quality !== "unknown" && d.net_usd !== null;
  // money hidden by the trader: the row stays and its value is the dots (null)
  const usd = (v: number | null) => (hidden ? null : v === null ? undefined : signedMoney(v));
  const rows: { key: string; label: string; value: string | null }[] = [];
  const add = (key: string, label: string, value: string | null | undefined) => {
    if (value !== undefined) rows.push({ key, label, value });
  };
  if (d.gross_usd !== null) add("gross", s("debrief.gross"), usd(d.gross_usd));
  // fees are a cost: always shown as one, whichever sign they arrive with
  if (d.fees_usd !== null) add("fees", s("debrief.fees"), usd(-Math.abs(d.fees_usd)));
  // the backend gives funding as paid (+) or received (−); shown here as its effect on the result
  if (d.funding_usd !== null) add("funding", s("debrief.funding"), usd(d.funding_usd === 0 ? 0 : -d.funding_usd));
  if (d.held) add("held", s("debrief.held"), d.held);
  return (
    <Card testID="trade-result" style={{ marginTop: space[4] }}>
      <View style={{ paddingTop: space[3], paddingBottom: space[3], gap: space[2] }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
          <T step="small" tone={C.inkSoft}>
            {s("debrief.result")}
          </T>
          {known && d.result_quality === "estimate" && !hidden && <QuietTag label={s("debrief.estimate")} />}
        </View>
        {known ? (
          <View accessible={!hidden} accessibilityLabel={!hidden && d.net_usd !== null ? `${s("debrief.result")}: ${signedMoney(d.net_usd)}${d.result_quality === "estimate" ? `, ${s("debrief.estimateSpoken")}` : ""}` : undefined}>
            <Pnl value={d.net_usd} big hidden={hidden} />
          </View>
        ) : (
          <T step="bodyL" weight="medium" tone={C.inkSoft}>
            {s("debrief.unknown")}
          </T>
        )}
      </View>
      {rows.map((r) => (
        <Row key={r.key} label={r.label} value={r.value} />
      ))}
    </Card>
  );
}

/** Process facts about the plan's line or horizon (the same facts as the "What happened" sentence). */
const RESTATES_PLAN = /\byour (line|horizon)\b|\bwas reached\b/i;

/**
 * The plan and what happened against it, the process facts, the reason at
 * close; nothing when none of them is there. A closed trade with no reason
 * (positionId given) asks for one with one tap.
 */
function PlanCard({ d, positionId }: { d: Debrief; positionId: string | null }) {
  const reason = d.reason ?? (positionId ? givenReason(positionId) : null);
  // "What happened" already says how the close stood against the line and the horizon: those facts would repeat it
  const facts = d.plan && d.what_happened ? d.process.filter((f) => !RESTATES_PLAN.test(f.label)) : d.process;
  if (!d.plan && facts.length === 0 && !reason && !positionId) return null;
  return (
    <Card testID="trade-plan" style={{ marginTop: space[4] }}>
      {d.plan && (
        <View style={{ paddingVertical: space[3], gap: space[1] }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
            <Icon name="plan" size={16} color={C.hero} />
            <T step="small" weight="medium" tone={C.hero} accessibilityRole="header">
              {s("debrief.plan")}
            </T>
          </View>
          <T step="small" style={{ fontStyle: "italic" }}>
            “{d.plan.text}”
          </T>
          {d.plan.playbook && (
            <T step="label" weight="regular" tone={C.inkSoft}>
              {s("debrief.playbook", { name: d.plan.playbook })}
            </T>
          )}
        </View>
      )}
      {d.plan && d.what_happened && (
        <View style={{ paddingVertical: space[3], gap: space[1], borderTopWidth: 1, borderTopColor: C.sand }}>
          <T step="small" weight="medium" accessibilityRole="header">
            {s("debrief.happened")}
          </T>
          <T step="small" figures>
            {d.what_happened}
          </T>
        </View>
      )}
      {facts.map((f, i) => (
        <View
          key={`${f.label}-${i}`}
          testID="trade-fact"
          accessible
          accessibilityLabel={`${f.label}: ${f.kept === true ? s("debrief.kept") : f.kept === false ? s("debrief.notKept") : s("debrief.notKnown")}`}
          style={{ flexDirection: "row", alignItems: "center", gap: space[3], minHeight: 44, paddingVertical: space[2], borderTopWidth: d.plan || i > 0 ? 1 : 0, borderTopColor: C.sand }}
        >
          <Icon name={f.kept === true ? "check" : "minus"} size={16} color={f.kept === true ? C.ink : C.inkSoft} />
          <T step="small" tone={f.kept === true ? C.ink : C.inkSoft} style={{ flex: 1 }}>
            {f.label}
          </T>
        </View>
      ))}
      {reason ? (
        <View style={{ paddingVertical: space[3], gap: space[1], borderTopWidth: d.plan || facts.length > 0 ? 1 : 0, borderTopColor: C.sand }}>
          <T step="small" weight="medium" accessibilityRole="header">
            {s("debrief.reason")}
          </T>
          <T step="small">{reason}</T>
        </View>
      ) : positionId ? (
        <AskReason positionId={positionId} first={!d.plan && facts.length === 0} />
      ) : null}
    </Card>
  );
}

/** "What led you to close?" with one-tap reasons; the chosen one then reads as the reason. */
function AskReason({ positionId, first }: { positionId: string; first: boolean }) {
  const [chosen, setChosen] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const choose = (reason: string) => {
    if (saving) return;
    setSaving(true);
    setFailed(false);
    saveCloseReason(positionId, reason)
      .then(() => setChosen(reason))
      .catch(() => setFailed(true))
      .finally(() => setSaving(false));
  };
  return (
    <View testID="trade-reason" style={{ paddingVertical: space[3], gap: space[2], borderTopWidth: first ? 0 : 1, borderTopColor: C.sand }}>
      <T step="small" weight="medium" accessibilityRole="header">
        {chosen ? s("debrief.reason") : s("reason.ask")}
      </T>
      {chosen ? (
        <T step="small">{chosen}</T>
      ) : (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space[2] }}>
          {CLOSE_REASONS.map((k) => (
            <Pill key={k} variant="small" label={s(k)} onPress={() => choose(s(k))} />
          ))}
        </View>
      )}
      {failed && (
        <T step="small" tone={C.trough}>
          {s("reason.failed")}
        </T>
      )}
    </View>
  );
}
