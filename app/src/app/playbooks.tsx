/**
 * Playbooks: the trader's named setups, each with how it has gone
 * (GET /playbooks, GET /playbooks/results), then the trades taken with their
 * own written plan ("Own plan") and with none ("No plan"), and the note that
 * these are past results, not a prediction. Add, edit and archive happen in
 * one sheet (PlaybookEditor).
 *
 * Every figure comes from the backend. The win rate shows only when the
 * backend gives one (enough trades with a known result); otherwise "Not
 * enough trades yet". Money results follow hide the numbers. When either
 * route is missing or fails, the screen shows the plain explanation and no
 * figures: nothing breaks, nothing spins forever.
 */
import { useState } from "react";
import { View } from "react-native";
import { router } from "expo-router";
import { resultWords, usePlaybookResults, usePlaybooks, type Playbook, type ResultRow } from "../api/playbooks";
import { Icon } from "../brand/Icon";
import { HiddenValue, ListLabel, ListRow, Page } from "../components/controls";
import { PlaybookEditor } from "../components/PlaybookEditor";
import { EmptyState } from "../components/Positions";
import { Button, IconButton, T } from "../components/primitives";
import { Card } from "../components/surface";
import { Arrive, RowsSkeleton } from "../lib/motion";
import { pnlText } from "../lib/format";
import { useHidden, useSession } from "../session/SessionProvider";
import { t as s } from "../strings";
import { color as C, space } from "../theme/tokens";

export default function PlaybooksScreen() {
  const { userId, revealed, hide } = useSession();
  const hidden = useHidden();
  const { list, failed, version } = usePlaybooks(userId);
  const results = usePlaybookResults(userId, revealed && hide !== "show", version);
  // undefined: closed; null: a new playbook
  const [editing, setEditing] = useState<Playbook | null | undefined>(undefined);

  const byId = new Map((results?.rows ?? []).filter((r) => r.playbook_id).map((r) => [r.playbook_id!, r]));
  const active = new Set((list ?? []).map((p) => p.id));
  // own plan, no plan, and playbooks since archived that still have trades
  const others = (results?.rows ?? []).filter((r) => (r.playbook_id === null || !active.has(r.playbook_id)) && r.trades > 0);
  const canAdd = !!userId && list !== null && !failed;

  return (
    <Page
      title={s("pb.title")}
      testID="playbooks"
      arrive={false}
      right={canAdd && list && list.length > 0 ? <IconButton icon="plus" label={s("pb.add")} size={44} onPress={() => setEditing(null)} /> : undefined}
    >
      {!userId ? (
        <EmptyState line={s("pos.signedOut")} action={s("acct.signIn")} onAction={() => router.push("/welcome")} />
      ) : list === null ? (
        <View accessibilityLabel={s("pb.loading")} style={{ marginTop: space[4] }}>
          <RowsSkeleton rows={2} />
        </View>
      ) : (
        <>
          {list.length === 0 ? (
            <Arrive style={{ marginTop: space[4], gap: space[2] }}>
              <T step="body" weight="medium">
                {s("pb.emptyA")}
              </T>
              <T step="body" tone={C.inkSoft}>
                {s("pb.emptyB")}
              </T>
              {canAdd ? <Button big tone="hero" icon="plus" label={s("pb.add")} onPress={() => setEditing(null)} style={{ marginTop: space[4] }} /> : null}
            </Arrive>
          ) : (
            <Arrive>
              <Card testID="playbooks-card" style={{ marginTop: space[4] }}>
                {list.map((p, i) => (
                  <ResultLine key={p.id} first={i === 0} name={p.name} row={byId.get(p.id) ?? null} known={!!results} hidePnl={hidden.pnl} onPress={() => setEditing(p)} />
                ))}
              </Card>
            </Arrive>
          )}
          {others.length > 0 && (
            <Arrive index={1}>
              <ListLabel label={s("pb.others")} />
              <Card testID="playbooks-others">
                {others.map((r, i) => (
                  <ResultLine key={`${r.playbook_id ?? "none"}:${r.name}`} first={i === 0} name={r.name} row={r} known hidePnl={hidden.pnl} />
                ))}
              </Card>
            </Arrive>
          )}
          {results && results.rows.some((r) => r.trades > 0) ? (
            <Arrive index={2}>
              <T step="small" tone={C.inkSoft} style={{ marginTop: space[3], paddingHorizontal: space[1] }}>
                {results.note}
              </T>
            </Arrive>
          ) : null}
        </>
      )}
      {userId ? <PlaybookEditor visible={editing !== undefined} playbook={editing ?? null} userKey={userId} onClose={() => setEditing(undefined)} /> : null}
    </Page>
  );
}

/** One playbook (or Own plan / No plan): the name, its trades and win rate, the net result on the right. */
function ResultLine({ name, row, known, hidePnl, first, onPress }: { name: string; row: ResultRow | null; known: boolean; hidePnl: boolean; first: boolean; onPress?: () => void }) {
  const has = !!row && row.trades > 0;
  const w = has ? resultWords(row) : null;
  const sub = !known ? undefined : w ? `${w.trades} · ${w.rate}` : s("pb.noTrades");
  const net = has ? row.net_usd : null;
  return (
    <ListRow
      first={first}
      testID="playbook-row"
      onPress={onPress}
      accessibilityLabel={[name, sub, net !== null && !hidePnl ? pnlText(net) : null, has && row.estimated ? s("pb.estimate") : null].filter(Boolean).join(", ")}
      title={name}
      sub={sub}
      right={
        <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
          {has && (net !== null || hidePnl) ? (
            <View style={{ alignItems: "flex-end" }}>
              {hidePnl ? (
                <HiddenValue step="small" compact />
              ) : (
                <T step="small" weight="medium" figures tone={net! >= 0 ? C.crest : C.trough}>
                  {pnlText(net!)}
                </T>
              )}
              {row.estimated && !hidePnl ? (
                <T step="label" weight="regular" tone={C.inkSoft}>
                  {s("pb.estimate")}
                </T>
              ) : null}
            </View>
          ) : null}
          {onPress ? <Icon name="chevron-right" size={20} color={C.inkSoft} /> : null}
        </View>
      }
    />
  );
}
