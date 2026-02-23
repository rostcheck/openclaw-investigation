/**
 * Pi Agent stub — simulates the embedded Pi Agent without calling real LLM APIs.
 *
 * The real agent (runEmbeddedPiAgent) calls the LLM, executes tools, and emits
 * AgentEventStream events. This stub:
 *   1. Accepts a scripted response plan (text reply, tool calls, or both)
 *   2. Emits the correct event sequence
 *   3. Enforces lane serialization (one run per session at a time)
 */

import { randomUUID } from "node:crypto";
import type { AgentEvent, MsgContext, ReplyPayload } from "./types.js";

export interface ToolCallSpec {
  name: string;
  input: Record<string, unknown>;
  /** Simulated result returned by the tool */
  result: string;
}

export interface AgentRunSpec {
  /** Tool calls to simulate before the final text reply */
  toolCalls?: ToolCallSpec[];
  /** Final text reply from the agent */
  reply: string;
  /** Simulated token usage */
  tokens?: { input: number; output: number; context: number };
}

export interface AgentRunResult {
  runId: string;
  events: AgentEvent[];
  payloads: ReplyPayload[];
  tokens: { input: number; output: number; context: number };
}

/** Per-session lane: ensures only one run at a time per session. */
const activeLanes = new Map<string, Promise<void>>();

export async function runAgentStub(
  ctx: MsgContext,
  spec: AgentRunSpec,
  onEvent: (event: AgentEvent) => void,
): Promise<AgentRunResult> {
  const sessionKey = ctx.SessionKey;
  const runId = randomUUID();

  // Serialize on the session lane (mirrors the real command queue behavior)
  const previous = activeLanes.get(sessionKey) ?? Promise.resolve();
  let resolveLane!: () => void;
  const current = new Promise<void>((res) => {
    resolveLane = res;
  });
  activeLanes.set(sessionKey, current);

  await previous; // wait for any prior run on this session

  const events: AgentEvent[] = [];
  let seq = 0;

  function emit(event: Omit<AgentEvent, "runId" | "seq" | "ts" | "sessionKey">): void {
    const full: AgentEvent = {
      runId,
      seq: seq++,
      ts: Date.now(),
      sessionKey,
      ...event,
    };
    events.push(full);
    onEvent(full);
  }

  // lifecycle: start
  emit({ stream: "lifecycle", data: { phase: "start" } });

  // Simulate tool calls
  for (const tool of spec.toolCalls ?? []) {
    emit({ stream: "tool", data: { phase: "start", name: tool.name, input: tool.input } });
    // Simulate tool execution time
    await new Promise((r) => setTimeout(r, 5));
    emit({ stream: "tool", data: { phase: "end", name: tool.name, result: tool.result } });
  }

  // Stream the reply in chunks (simulate streaming)
  const words = spec.reply.split(" ");
  for (let i = 0; i < words.length; i++) {
    const delta = (i === 0 ? "" : " ") + words[i];
    emit({ stream: "assistant", data: { delta, final: i === words.length - 1 } });
    await new Promise((r) => setTimeout(r, 2));
  }

  // lifecycle: end
  emit({ stream: "lifecycle", data: { phase: "end" } });

  resolveLane();

  return {
    runId,
    events,
    payloads: [{ type: "text", text: spec.reply }],
    tokens: spec.tokens ?? { input: 500, output: 100, context: 600 },
  };
}
