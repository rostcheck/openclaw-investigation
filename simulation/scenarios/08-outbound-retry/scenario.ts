/**
 * Scenario 08: Outbound Delivery Retry
 *
 * The channel send fails twice before succeeding on the third attempt.
 * The delivery pipeline should retry with backoff and eventually deliver.
 *
 * Exercises:
 *   - DeliveryCapture failure injection
 *   - Retry counter increments
 *   - Final delivery succeeds after retries
 *   - message_sent hook fires only on success
 *
 * Real backoff schedule: 5s → 25s → 2m → 10m → permanent failure
 * Simulation uses compressed delays (5ms → 10ms → 20ms → 40ms)
 */

import { ownerDM } from "../../harness/msg-context.js";
import { ScenarioRunner } from "../../harness/run-scenario.js";
import type { Scenario } from "../../harness/run-scenario.js";

export const scenario: Scenario = {
  id: "08-outbound-retry",
  description: "Delivery fails twice then succeeds on third attempt (retry backoff)",

  async run(_runner) {
    // Use a fresh runner with 2 delivery failures configured
    const runner = new ScenarioRunner({ deliveryFailureCount: 2 });

    const ctx = ownerDM(runner.cfg, "Send me a report.");

    const result = await runner.processMessage(ctx, {
      reply: "Here is your report: all systems nominal.",
    });

    runner.assert(!result.blocked, "Message should not be blocked");

    const deliveries = runner.delivery.getDeliveries();
    runner.assert(deliveries.length === 1, "Should have exactly one delivery entry");

    const delivery = deliveries[0];
    runner.assert(
      delivery.status === "delivered",
      `Delivery should eventually succeed, got status='${delivery.status}'`,
    );
    runner.assert(
      delivery.retryCount === 2,
      `Should have retried exactly 2 times, got retryCount=${delivery.retryCount}`,
    );

    // message_sent hook should fire (only on success)
    const hooks = runner.buildResult("").hookInvocations.map((h) => h.hook);
    runner.assert(hooks.includes("message_sent"), "message_sent hook should fire after successful delivery");

    // Copy assertions to the outer runner for result reporting
    const innerResult = runner.buildResult(scenario.id);
    for (const err of innerResult.errors) {
      _runner.assert(false, err);
    }
    _runner.assert(innerResult.passed, "Inner runner assertions should all pass");
  },
};
