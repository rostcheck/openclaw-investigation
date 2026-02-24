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
import { TOOLS, type ToolName } from "./tools.js";

export interface ToolCallSpec {
  name: string;
  input: Record<string, unknown>;
  /** Simulated result returned by the tool */
  result: string;
}

export interface AgentRunSpec {
  /** Tool calls to simulate before the final text reply (scripted mode) */
  toolCalls?: ToolCallSpec[];
  /** Final text reply from the agent (scripted mode) */
  reply?: string;
  /** Simulated token usage */
  tokens?: { input: number; output: number; context: number };
}

// ---------------------------------------------------------------------------
// Rule-based decision layer
// Decides which tool to call and how to format the reply based on message content.
// Mirrors what an LLM would decide, but deterministically.
// ---------------------------------------------------------------------------

interface Rule {
  match: RegExp;
  tool: ToolName;
  buildInput: (body: string) => Record<string, string>;
  buildReply: (result: string, body: string) => string;
}

const RULES: Rule[] = [
  {
    match: /weather\s+in\s+(.+)|what.s the weather\s+in\s+(.+)|weather\s+(?:for\s+)?(.+)/i,
    tool: "weather",
    buildInput: (body) => {
      const m = body.match(/weather\s+(?:in|for)?\s*([a-z\s,]+)/i);
      return { city: m?.[1]?.trim() ?? "unknown" };
    },
    buildReply: (result) => `Here's the current weather:\n${result}`,
  },
  {
    match: /search\s+(?:for\s+)?(.+)|look up\s+(.+)/i,
    tool: "web_search",
    buildInput: (body) => {
      const m = body.match(/(?:search(?:\s+for)?|look up)\s+(.+)/i);
      return { query: m?.[1]?.trim() ?? body };
    },
    buildReply: (result) => `Here's what I found:\n${result}`,
  },
  {
    match: /(?:save|write|note|remind me)[:\s]+(.+)/i,
    tool: "write_file",
    buildInput: (body) => {
      const m = body.match(/(?:save|write|note|remind me)[:\s]+(.+)/i);
      return { path: "memory/note.md", content: m?.[1]?.trim() ?? body };
    },
    buildReply: (result) => `Done — ${result}`,
  },
];

function resolveSpec(body: string): AgentRunSpec {
  for (const rule of RULES) {
    if (rule.match.test(body)) {
      const input = rule.buildInput(body);
      const result = TOOLS[rule.tool](input);
      return {
        toolCalls: [{ name: rule.tool, input, result }],
        reply: rule.buildReply(result, body),
      };
    }
  }
  // No tool needed — plain text reply
  return { reply: `I received your message: "${body}". How can I help further?` };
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
  specOrUndefined: AgentRunSpec | undefined,
  onEvent: (event: AgentEvent) => void,
): Promise<AgentRunResult> {
  const spec = specOrUndefined ?? resolveSpec(ctx.Body);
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
  const replyText = spec.reply ?? "";
  const words = replyText.split(" ");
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
    payloads: [{ type: "text", text: replyText }],
    tokens: spec.tokens ?? { input: 500, output: 100, context: 600 },
  };
}
