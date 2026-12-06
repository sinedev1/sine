/**
 * Where each condition of the trader's plan stands, inside the plan row of
 * the position details (under "Your plan" and the trader's own words): one
 * row per recorded condition, an icon and the condition, and its status in
 * words ("Condition met", "No longer met", "Mixed", "19 hours remaining",
 * "Not checked automatically"). No score and no overall verdict: the trader
 * reads the conditions and decides.
 *
 * Data: `plan` from GET /positions/:id/changes (api/positionChanges); the
 * backend decides each status. Nothing renders when it is empty or missing.
 */
import { View } from "react-native";
import { Icon, type IconName } from "../brand/Icon";
import type { PlanCondition, PlanConditionStatus } from "../api/positionChanges";
import { t as s, type StringKey } from "../strings";
import { color as C, space } from "../theme/tokens";
import { T } from "./primitives";

const ICON: Record<PlanConditionStatus, IconName> = {
  met: "check-circle",
  not_met: "close",
  mixed: "minus",
  pending: "history",
  manual: "eye-off",
};

const WORDS: Record<PlanConditionStatus, StringKey> = {
  met: "plan.met",
  not_met: "plan.notMet",
  mixed: "plan.mixed",
  pending: "plan.pending",
  manual: "plan.manual",
};

/** The status in words: the backend's own (it knows the time left), else the plain word for the status. */
export const conditionWords = (c: PlanCondition): string => c.detail || s(WORDS[c.status]);

export function PlanStatus({ plan }: { plan: PlanCondition[] | null | undefined }) {
  if (!plan || plan.length === 0) return null;
  return (
    <View testID="plan-status" style={{ gap: space[2], marginTop: space[1] }}>
      {plan.map((c, i) => {
        const words = conditionWords(c);
        const strong = c.status === "met" || c.status === "not_met";
        return (
          <View key={`${i}:${c.label}`} accessible accessibilityLabel={`${c.label}: ${words}`} style={{ flexDirection: "row", alignItems: "flex-start", gap: space[2] }}>
            <View style={{ paddingTop: 2 }}>
              <Icon name={ICON[c.status]} size={16} color={strong ? C.ink : C.inkSoft} />
            </View>
            <View style={{ flex: 1, gap: 2 }}>
              <T step="small" figures>
                {c.label}
              </T>
              <T step="label" weight={strong ? "medium" : "regular"} tone={strong ? C.ink : C.inkSoft} figures>
                {words}
              </T>
            </View>
          </View>
        );
      })}
    </View>
  );
}
