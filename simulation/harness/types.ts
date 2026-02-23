/**
 * Shared types for the OpenClaw simulator harness.
 * Mirrors the real OpenClaw types closely enough for white-box simulation.
 */

// ---------------------------------------------------------------------------
// Inbound message context (mirrors src/auto-reply/templating.ts MsgContext)
// ---------------------------------------------------------------------------

export type ChatType = "direct" | "group" | "channel" | "thread";
export type CommandSource = "user" | "cron" | "native" | "webhook";

export interface MsgContext {
  /** Resolved session key, e.g. "agent:default:main" */
  SessionKey: string;
  /** Messaging channel, e.g. "telegram", "slack", "discord" */
  Provider: string;
  /** Raw message body */
  Body: string;
  /** Sender platform ID */
  SenderId: string;
  /** True if sender is the gateway owner */
  SenderIsOwner: boolean;
  /** True if message is from a group/channel */
  IsGroup: boolean;
  ChatType: ChatType;
  CommandSource: CommandSource;
  /** True if this is a scheduled heartbeat run */
  IsHeartbeat?: boolean;
  /** Optional media attachments */
  Media?: MediaAttachment[];
  /** Optional URLs found in body */
  Links?: string[];
}

export interface MediaAttachment {
  type: "image" | "audio" | "video" | "document";
  mimeType: string;
  /** Base64 or file path (simulation uses file path) */
  data: string;
}

// ---------------------------------------------------------------------------
// Session state
// ---------------------------------------------------------------------------

export interface SessionEntry {
  sessionId: string;
  sessionKey: string;
  agentId: string;
  createdAt: string;
  updatedAt: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  contextTokens: number;
  origin?: SessionOrigin;
}

export interface SessionOrigin {
  label?: string;
  provider?: string;
  from?: string;
  to?: string;
}

export type SessionStore = Map<string, SessionEntry>;

// ---------------------------------------------------------------------------
// Agent events (mirrors src/infra/agent-events.ts)
// ---------------------------------------------------------------------------

export type AgentEventStream = "lifecycle" | "assistant" | "tool";

export interface AgentEvent {
  runId: string;
  seq: number;
  stream: AgentEventStream;
  ts: number;
  sessionKey: string;
  data: LifecycleEventData | AssistantEventData | ToolEventData;
}

export interface LifecycleEventData {
  phase: "start" | "end" | "error";
  error?: string;
}

export interface AssistantEventData {
  delta: string;
  /** True if this is the final chunk */
  final?: boolean;
}

export interface ToolEventData {
  phase: "start" | "update" | "end";
  name: string;
  input?: Record<string, unknown>;
  result?: string;
  error?: string;
}

// ---------------------------------------------------------------------------
// Outbound delivery
// ---------------------------------------------------------------------------

export type ReplyPayloadType = "text" | "image" | "audio" | "buttons" | "poll";

export interface ReplyPayload {
  type: ReplyPayloadType;
  text?: string;
  mediaUrl?: string;
  buttons?: Array<{ label: string; value: string }>;
}

export interface DeliveryEntry {
  id: string;
  sessionKey: string;
  provider: string;
  payload: ReplyPayload;
  enqueuedAt: string;
  retryCount: number;
  status: "pending" | "delivered" | "failed";
}

// ---------------------------------------------------------------------------
// Scenario definition
// ---------------------------------------------------------------------------

export interface ScenarioResult {
  scenarioId: string;
  passed: boolean;
  events: AgentEvent[];
  deliveries: DeliveryEntry[];
  hookInvocations: HookInvocation[];
  errors: string[];
  durationMs: number;
}

export interface HookInvocation {
  hook: string;
  ts: number;
  inputSummary: string;
  outputSummary: string;
}

// ---------------------------------------------------------------------------
// Simulator config
// ---------------------------------------------------------------------------

export interface SimConfig {
  /** Agent ID to use for all runs */
  agentId: string;
  /** Owner sender ID (used for pairing checks) */
  ownerSenderId: string;
  /** DM policy: "pairing" | "open" */
  dmPolicy: "pairing" | "open";
  /** Pairing allowlist (sender IDs) */
  pairingAllowlist: string[];
  /** Group activation mode */
  groupActivation: "mention" | "always" | "never";
  /** Bot mention string (e.g. "@simbot") */
  botMention: string;
  /** Workspace directory for bootstrap files */
  workspaceDir: string;
  /** Whether to simulate delivery failures */
  simulateDeliveryFailure?: boolean;
  /** Number of delivery failures before success */
  deliveryFailureCount?: number;
}
