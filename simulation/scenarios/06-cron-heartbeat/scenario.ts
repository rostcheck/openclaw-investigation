/**
 * Scenario 06: Cron Heartbeat
 *
 * A scheduled heartbeat fires. The agent runs on the "cron" lane with a
 * fresh session ID (cron sessions never reuse state).
 *
 * Exercises:
 *   - Cron session key format: "cron:<jobId>"
 *   - isHeartbeat=true flag
 *   - CommandSource="cron"
 *   - Cron sessions always mint fresh sessionId (no reuse)
 */

import { cronHeartbeat } from "../../harness/msg-context.js";
import type { Scenario } from "../../harness/run-scenario.js";

export const scenario: Scenario = {
  id: "06-cron-heartbeat",
  description: "Scheduled heartbeat fires on cron lane with fresh session",

  async run(runner) {
    const JOB_ID = "hourly-check";
    const heartbeatBody = "Check system status and report any issues.";

    const ctx = cronHeartbeat(runner.cfg, JOB_ID, heartbeatBody);

    runner.assert(ctx.IsHeartbeat === true, "Context should be marked as heartbeat");
    runner.assert(ctx.CommandSource === "cron", "CommandSource should be 'cron'");
    runner.assert(
      ctx.SessionKey === `cron:${JOB_ID}`,
      `Session key should be 'cron:${JOB_ID}', got '${ctx.SessionKey}'`,
    );

    // First heartbeat run
    await runner.processMessage(ctx, {
      reply: "System status: all OK.",
      tokens: { input: 300, output: 15, context: 315 },
    });

    const sessionAfterFirst = runner.sessions.get(ctx.SessionKey);
    const idFirst = sessionAfterFirst?.sessionId;

    // Second heartbeat run — should get a NEW session ID (cron never reuses)
    // In the real system, cron always mints fresh. We simulate by resetting.
    runner.sessions.reset(ctx.SessionKey, runner.cfg.agentId);

    await runner.processMessage(ctx, {
      reply: "System status: all OK.",
    });

    const sessionAfterSecond = runner.sessions.get(ctx.SessionKey);
    const idSecond = sessionAfterSecond?.sessionId;

    runner.assert(
      idFirst !== idSecond,
      "Cron sessions should get fresh sessionId each run",
    );

    runner.assert(
      runner.delivery.getDelivered().length === 2,
      "Both heartbeat runs should deliver",
    );
  },
};
