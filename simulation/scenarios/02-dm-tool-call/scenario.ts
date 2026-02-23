/**
 * Scenario 02: Owner DM → Tool Call → Reply
 *
 * Owner asks a question that requires a tool call. The agent stub simulates
 * one bash tool call before producing the final reply.
 *
 * Exercises:
 *   - Tool call event sequence: tool:start → tool:end
 *   - before_tool_call / after_tool_call hooks
 *   - tool_result_persist hook (synchronous)
 *   - Final reply assembled after tool result
 */

import { ownerDM } from "../../harness/msg-context.js";
import type { Scenario } from "../../harness/run-scenario.js";

export const scenario: Scenario = {
  id: "02-dm-tool-call",
  description: "Owner DM → tool call (bash) → reply",

  async run(runner) {
    const ctx = ownerDM(runner.cfg, "What's today's date?");

    const result = await runner.processMessage(ctx, {
      toolCalls: [
        {
          name: "bash",
          input: { command: "date" },
          result: "Fri Feb 20 12:03:46 CST 2026",
        },
      ],
      reply: "Today is Friday, February 20, 2026.",
      tokens: { input: 600, output: 25, context: 625 },
    });

    runner.assert(!result.blocked, "Owner DM should not be blocked");

    // Should have tool events in the stream
    const toolEvents = runner.buildResult("").events.filter((e) => e.stream === "tool");
    runner.assert(toolEvents.length === 2, `Expected 2 tool events (start+end), got ${toolEvents.length}`);

    const toolStart = toolEvents.find(
      (e) => "phase" in e.data && e.data.phase === "start",
    );
    runner.assert(toolStart !== undefined, "Tool start event should be emitted");
    runner.assert(
      "name" in (toolStart?.data ?? {}) && (toolStart?.data as { name: string }).name === "bash",
      "Tool name should be 'bash'",
    );

    // Final delivery should contain the post-tool reply
    const delivered = runner.delivery.getDelivered();
    runner.assert(delivered.length === 1, "Should deliver exactly one reply");
    runner.assert(
      delivered[0].payload.text?.includes("February 20"),
      "Reply should reference the tool result",
    );
  },
};
