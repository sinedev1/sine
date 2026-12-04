/**
 * agent: trigger evaluation (plain code) and LLM-written messages (only when a trigger fires
 * or the user asks). Milestone 1 defines the types only; implementation starts in milestone 2.
 *
 * Hard rules: the agent never blocks, delays or modifies a trade, never places or closes a
 * position, and gives information, not advice. Every message stores the evidence it used.
 */

export type TriggerKind =
  | 'invalidation_hit'
  | 'liq_distance'
  | 'funding_extreme'
  | 'oi_shift'
  | 'horizon_reached'
  | 'abnormal_move'
  | 'normal_move'
  | 'close_in_drawdown'
  | 'overtrading';

export type Severity = 'low' | 'medium' | 'high';

/** Default severity per trigger. High always notifies, even in quiet hours or check-less mode. */
export const TRIGGER_SEVERITY: Record<TriggerKind, Severity | 'log_only' | 'inline'> = {
  invalidation_hit: 'high',
  liq_distance: 'high',
  funding_extreme: 'medium',
  oi_shift: 'medium',
  horizon_reached: 'medium',
  abnormal_move: 'medium',
  normal_move: 'log_only',
  close_in_drawdown: 'inline',
  overtrading: 'low',
};

export interface FiredTrigger {
  kind: TriggerKind;
  userId: string;
  positionId: string | null;
  severity: Severity;
  firedAt: string;
  /** The data at the moment the trigger fired. Stored in triggers.data_snapshot. */
  dataSnapshot: Record<string, unknown>;
}

export interface AgentMessage {
  id: string;
  userId: string;
  positionId: string | null;
  kind: string;
  body: string;
  /** Data points the message relied on. Stored in agent_messages.evidence. */
  evidence: Record<string, unknown>;
}

/** Tools the LLM gets. No trading tools: the agent cannot build or submit transactions. */
export const AGENT_TOOLS = [
  'get_price',
  'get_history_stats',
  'get_funding_and_oi',
  'get_news',
  'get_position',
  'get_thesis',
  'get_user_memory',
  'write_user_memory',
] as const;
