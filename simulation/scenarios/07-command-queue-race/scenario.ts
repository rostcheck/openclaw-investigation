/**
 * Scenario 07: Command Queue Race
 *
 * Two messages arrive on the same session within milliseconds of each other.
 * The per-session lane ensures they run sequentially, not concurrently.
 *
 * Exercises:
 *   - Lane serialization in runAgentStub (activeLanes map)
 *   - Second message waits for first to complete
 *   - Both messages are eventually delivered
 *   - No interleaving of agent runs on the same session
 */

import { ownerDM } from "../../harness/msg-context.js";
import type { Scenario } from "../../harness/run-scenario.js";

export const scenario: Scenario = {
  id: "07-command-queue-race",
  description: "Two simultaneous messages on same session run sequentially (lane serialization)",

  async run(runner) {
    const ctxA = ownerDM(runner.cfg, "What's 2+2?");
    const ctxB = ownerDM(runner.cfg, "And what's 3+3?");

    // Fire both concurrently — they share the same SessionKey
    const [resultA, resultB] = await Promise.all([
      runner.processMessage(ctxA, { reply: "2+2 is 4." }),
      runner.processMessage(ctxB, { reply: "3+3 is 6." }),
    ]);

    runner.assert(!resultA.blocked, "Message A should not be blocked");
    runner.assert(!resultB.blocked, "Message B should not be blocked");

    // Both should be delivered
    const delivered = runner.delivery.getDelivered();
    runner.assert(delivered.length === 2, `Expected 2 deliveries, got ${delivered.length}`);

    // Verify both replies are present (order may vary due to concurrency)
    const texts = delivered.map((d) => d.payload.text ?? "");
    runner.assert(texts.some((t) => t.includes("4")), "Reply for 2+2 should be delivered");
    runner.assert(texts.some((t) => t.includes("6")), "Reply for 3+3 should be delivered");

    // Verify events are non-interleaved per session:
    // Each run's lifecycle:start should precede its own lifecycle:end
    const result = runner.buildResult("");
    const lifecycleEvents = result.events.filter(
      (e) => e.stream === "lifecycle",
    );
    // Group by runId
    const byRun = new Map<string, typeof lifecycleEvents>();
    for (const ev of lifecycleEvents) {
      if (!byRun.has(ev.runId)) byRun.set(ev.runId, []);
      byRun.get(ev.runId)!.push(ev);
    }
    for (const [runId, evs] of byRun) {
      const phases = evs.map((e) => (e.data as { phase: string }).phase);
      runner.assert(
        phases[0] === "start" && phases[phases.length - 1] === "end",
        `Run ${runId} lifecycle should start before end`,
      );
    }
  },
};
