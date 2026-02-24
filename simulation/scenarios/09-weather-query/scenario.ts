/**
 * Scenario 09: Weather Query
 *
 * Owner asks for the weather in a city. The agent (rule-based) decides to call
 * the weather tool, then formats a reply from the result.
 *
 * This is a functional scenario — no script is provided. The agent stub
 * decides what to do based on the message content.
 */

import { ownerDM } from "../../harness/msg-context.js";
import type { Scenario } from "../../harness/run-scenario.js";

export const scenario: Scenario = {
  id: "09-weather-query",
  description: "Owner asks for weather → agent calls weather tool → replies with forecast",

  async run(runner) {
    const ctx = ownerDM(runner.cfg, "What's the weather in Austin?");

    // No spec — agent decides via rule engine
    const result = await runner.processMessage(ctx);

    runner.assert(!result.blocked, "Owner DM should not be blocked");

    // Agent should have called the weather tool
    const toolEvents = runner.buildResult("").events.filter((e) => e.stream === "tool");
    runner.assert(toolEvents.length === 2, "Should have tool start + end events");

    const toolStart = toolEvents[0];
    runner.assert(
      "name" in toolStart.data && (toolStart.data as { name: string }).name === "weather",
      "Agent should call the weather tool",
    );

    // Reply should contain weather data for Austin
    const delivered = runner.delivery.getDelivered();
    runner.assert(delivered.length === 1, "Should deliver one reply");
    const text = delivered[0].payload.text ?? "";
    runner.assert(text.includes("Austin"), "Reply should mention Austin");
    runner.assert(text.includes("°"), "Reply should include a temperature");
  },
};
