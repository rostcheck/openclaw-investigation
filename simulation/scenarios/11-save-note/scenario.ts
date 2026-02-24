/**
 * Scenario 11: Save a Note
 *
 * Owner asks the agent to save a note. The agent calls write_file and confirms.
 *
 * Also demonstrates the security boundary: the write goes to memory/note.md
 * inside the workspace, not an arbitrary path.
 */

import { ownerDM } from "../../harness/msg-context.js";
import type { Scenario } from "../../harness/run-scenario.js";

export const scenario: Scenario = {
  id: "11-save-note",
  description: "Owner asks agent to save a note → agent calls write_file → confirms",

  async run(runner) {
    const ctx = ownerDM(runner.cfg, "Note: buy groceries on Friday");

    const result = await runner.processMessage(ctx);

    runner.assert(!result.blocked, "Owner DM should not be blocked");

    const toolEvents = runner.buildResult("").events.filter((e) => e.stream === "tool");
    runner.assert(toolEvents.length === 2, "Should have tool start + end events");

    const toolStart = toolEvents[0];
    runner.assert(
      "name" in toolStart.data && (toolStart.data as { name: string }).name === "write_file",
      "Agent should call the write_file tool",
    );

    // Verify the write went to the workspace path, not an arbitrary location
    const toolInput = (toolStart.data as { input: Record<string, string> }).input;
    runner.assert(
      !toolInput.path?.startsWith("/") && !toolInput.path?.includes(".."),
      `write_file path should be workspace-relative, got: ${toolInput.path}`,
    );

    const delivered = runner.delivery.getDelivered();
    runner.assert(delivered.length === 1, "Should deliver one reply");
    runner.assert(
      delivered[0].payload.text?.includes("Done"),
      "Reply should confirm the write",
    );
  },
};
