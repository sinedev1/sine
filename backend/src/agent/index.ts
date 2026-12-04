/**
 * agent: trigger evaluation (plain code, no LLM) and, from milestone 3, LLM-written messages
 * that run only when a trigger fires or the user asks.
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
  | 'overtrading'
  // Added by sine: a paper position was liquidated. Not in the brief's table; high severity.
  | 'liquidated';

export const TRIGGER_KINDS: TriggerKind[] = [
  'invalidation_hit',
  'liq_distance',
  'funding_extreme',
  'oi_shift',
  'horizon_reached',
  'abnormal_move',
  'normal_move',
  'close_in_drawdown',
  'overtrading',
  'liquidated',
];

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
  liquidated: 'high',
};

/** Severity stored in triggers.severity (log_only and inline kinds are stored as low / medium). */
export function storedSeverity(kind: TriggerKind): Severity {
  const s = TRIGGER_SEVERITY[kind];
  if (s === 'log_only') return 'low';
  if (s === 'inline') return 'medium';
  return s;
}

export interface FiredTrigger {
  id: string;
  kind: TriggerKind;
  userId: string;
  positionId: string | null;
  severity: Severity;
  firedAt: string;
  notify: boolean;
  /** Why it did or did not notify: high_severity, notify, notify_level, quiet_hours, log_only, inline_checkin. */
  notifyReason: string;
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

/** Tools the LLM gets (milestone 3). No trading tools: the agent cannot build or submit transactions. */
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
