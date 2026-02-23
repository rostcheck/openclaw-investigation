/**
 * Scenario 01: Owner DM → Simple Text Reply
 *
 * The baseline path. Owner sends a plain text message; agent replies with text.
 * No tools, no media, no directives.
 *
 * Exercises:
 *   - DM pairing check (owner is in allowlist → allowed)
 *   - Session creation (first message → isNew=true)
 *   - Agent run with text-only response
 *   - Outbound delivery (no failures)
 *   - Hook firing order: message_received → session_start → before_model_resolve
 *     → before_prompt_build → agent_end → message_sending → message_sent
 */

import { ownerDM } from "../../harness/msg-context.js";
import type { Scenario } from "../../harness/run-scenario.js";

export const scenario: Scenario = {
  id: "01-dm-simple-reply",
  description: "Owner DM → simple text reply (baseline path)",

  async run(runner) {
    const ctx = ownerDM(runner.cfg, "What time is it?");

    const result = await runner.processMessage(ctx, {
      reply: "It's 12:03 PM CST.",
      tokens: { input: 450, output: 20, context: 470 },
    });

    // Should not be blocked
    runner.assert(!result.blocked, "Owner DM should not be blocked");

    // Should have delivered exactly one message
    const delivered = runner.delivery.getDelivered();
    runner.assert(delivered.length === 1, `Expected 1 delivery, got ${delivered.length}`);
    runner.assert(
      delivered[0].payload.text === "It's 12:03 PM CST.",
      "Delivered text should match agent reply",
    );

    // Session should exist and have token counts
    const session = runner.sessions.get(ctx.SessionKey);
    runner.assert(session !== undefined, "Session should be created");
    runner.assert((session?.inputTokens ?? 0) > 0, "Session should have input tokens");

    // Hook firing order check
    const hooks = runner.buildResult("").hookInvocations.map((h) => h.hook);
    runner.assert(hooks.includes("message_received"), "message_received hook should fire");
    runner.assert(hooks.includes("session_start"), "session_start hook should fire (new session)");
    runner.assert(hooks.includes("message_sent"), "message_sent hook should fire");
  },
};
