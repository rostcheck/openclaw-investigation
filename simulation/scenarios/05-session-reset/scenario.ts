/**
 * Scenario 05: Session Reset via /new
 *
 * Owner sends "/new" to start a fresh conversation.
 * The session ID should change; the session key stays the same.
 *
 * Exercises:
 *   - /new command detection in detectReset()
 *   - New sessionId minted (old one discarded)
 *   - before_reset hook fires
 *   - session_start hook fires with reason=reset
 *   - Agent runs with empty transcript (isNew=true)
 */

import { ownerDM } from "../../harness/msg-context.js";
import type { Scenario } from "../../harness/run-scenario.js";

export const scenario: Scenario = {
  id: "05-session-reset",
  description: "/new command resets session and mints a new sessionId",

  async run(runner) {
    const ctx = ownerDM(runner.cfg, "Hello!");

    // First message — establishes a session
    await runner.processMessage(ctx, { reply: "Hi there!" });

    const sessionBefore = runner.sessions.get(ctx.SessionKey);
    runner.assert(sessionBefore !== undefined, "Session should exist after first message");
    const idBefore = sessionBefore?.sessionId;

    // Second message — /new reset
    const resetCtx = ownerDM(runner.cfg, "/new");
    await runner.processMessage(resetCtx, { reply: "Starting fresh! How can I help?" });

    const sessionAfter = runner.sessions.get(ctx.SessionKey);
    runner.assert(sessionAfter !== undefined, "Session should still exist after reset");
    const idAfter = sessionAfter?.sessionId;

    runner.assert(
      idBefore !== idAfter,
      `Session ID should change after /new (before=${idBefore}, after=${idAfter})`,
    );

    // before_reset hook should have fired
    const hooks = runner.buildResult("").hookInvocations.map((h) => h.hook);
    runner.assert(hooks.includes("before_reset"), "before_reset hook should fire on /new");

    // Two deliveries total (one per message)
    runner.assert(
      runner.delivery.getDelivered().length === 2,
      "Should have 2 deliveries (initial + reset greeting)",
    );
  },
};
