/**
 * Scenario 10: Web Search
 *
 * Owner asks the agent to search for something. The agent calls the web_search
 * tool and returns the results.
 */

import { ownerDM } from "../../harness/msg-context.js";
import type { Scenario } from "../../harness/run-scenario.js";

export const scenario: Scenario = {
  id: "10-web-search",
  description: "Owner asks agent to search → agent calls web_search tool → replies with results",

  async run(runner) {
    const ctx = ownerDM(runner.cfg, "Search for openclaw security");

    const result = await runner.processMessage(ctx);

    runner.assert(!result.blocked, "Owner DM should not be blocked");

    const toolEvents = runner.buildResult("").events.filter((e) => e.stream === "tool");
    runner.assert(toolEvents.length === 2, "Should have tool start + end events");

    const toolStart = toolEvents[0];
    runner.assert(
      "name" in toolStart.data && (toolStart.data as { name: string }).name === "web_search",
      "Agent should call the web_search tool",
    );

    const delivered = runner.delivery.getDelivered();
    runner.assert(delivered.length === 1, "Should deliver one reply");
    const text = delivered[0].payload.text ?? "";
    runner.assert(text.includes("port 18789"), "Reply should include search result content");
  },
};
