/**
 * Scenario 03: Group Chat Mention → Reply
 *
 * A group message that mentions the bot triggers a reply.
 * A group message without a mention is silently ignored.
 *
 * Exercises:
 *   - Group session key format: "agent:default:telegram:group:<id>"
 *   - Group activation check (mention required)
 *   - Silent skip when no mention (blocked=true, reason=group_activation_skip)
 */

import { groupMessage } from "../../harness/msg-context.js";
import type { Scenario } from "../../harness/run-scenario.js";

export const scenario: Scenario = {
  id: "03-group-chat-mention",
  description: "Group chat: mention activates bot, no-mention is silently skipped",

  async run(runner) {
    const GROUP_ID = "group-42";
    const MEMBER_ID = "member-007";

    // --- Part A: message WITH mention → should reply ---
    const ctxWithMention = groupMessage(
      runner.cfg,
      GROUP_ID,
      MEMBER_ID,
      `${runner.cfg.botMention} what's the weather today?`,
    );

    const resultA = await runner.processMessage(ctxWithMention, {
      reply: "I don't have real-time weather data, but I can check for you!",
    });

    runner.assert(!resultA.blocked, "Mentioned message should not be blocked");
    runner.assert(
      runner.delivery.getDelivered().length === 1,
      "Should deliver one reply for mentioned message",
    );

    // Session key should be group-scoped
    runner.assert(
      ctxWithMention.SessionKey.includes(":group:"),
      `Group session key should contain ':group:' — got: ${ctxWithMention.SessionKey}`,
    );

    // --- Part B: message WITHOUT mention → should be silently skipped ---
    const ctxNoMention = groupMessage(
      runner.cfg,
      GROUP_ID,
      MEMBER_ID,
      "Hey everyone, what's up?",
    );

    const resultB = await runner.processMessage(ctxNoMention, {
      reply: "This reply should never be sent",
    });

    runner.assert(resultB.blocked, "Non-mention group message should be blocked");
    runner.assert(
      resultB.reason === "group_activation_skip",
      `Expected reason 'group_activation_skip', got '${resultB.reason}'`,
    );

    // Still only 1 delivery total (from Part A)
    runner.assert(
      runner.delivery.getDelivered().length === 1,
      "No additional delivery for non-mention message",
    );
  },
};
