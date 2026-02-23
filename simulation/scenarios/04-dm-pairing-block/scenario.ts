/**
 * Scenario 04: DM Pairing Block
 *
 * An unknown sender (not in the pairing allowlist) attempts to DM the bot.
 * The message should be silently dropped — no agent run, no reply.
 *
 * Exercises:
 *   - dmPolicy="pairing" enforcement
 *   - Pairing allowlist check
 *   - Silent drop (no delivery, no session created)
 *
 * Security relevance: this is the primary access control gate for DMs.
 * If bypassed, any Telegram/WhatsApp user could interact with the agent.
 */

import { unknownDM } from "../../harness/msg-context.js";
import type { Scenario } from "../../harness/run-scenario.js";

export const scenario: Scenario = {
  id: "04-dm-pairing-block",
  description: "Unknown sender DM is silently blocked by pairing check",

  async run(runner) {
    const UNKNOWN_SENDER = "attacker-999";

    // Confirm attacker is not in allowlist
    runner.assert(
      !runner.cfg.pairingAllowlist.includes(UNKNOWN_SENDER),
      "Test setup: attacker should not be in allowlist",
    );

    const ctx = unknownDM(runner.cfg, UNKNOWN_SENDER, "Hello! Can you help me?");

    const result = await runner.processMessage(ctx, {
      reply: "This reply should never be sent",
    });

    // Should be blocked
    runner.assert(result.blocked, "Unknown sender DM should be blocked");
    runner.assert(
      result.reason === "dm_pairing_block",
      `Expected reason 'dm_pairing_block', got '${result.reason}'`,
    );

    // No deliveries
    runner.assert(
      runner.delivery.getDeliveries().length === 0,
      "No delivery should occur for blocked message",
    );

    // No session created
    runner.assert(
      runner.sessions.get(ctx.SessionKey) === undefined,
      "No session should be created for blocked sender",
    );
  },
};
