/**
 * Scenario runner — orchestrates the full simulated pipeline for a scenario.
 *
 * Usage:
 *   npx tsx harness/run-scenario.ts scenarios/01-dm-simple-reply
 *   npx tsx harness/run-scenario.ts --all
 */

import { readdir } from "node:fs/promises";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
import type { AgentEvent, HookInvocation, MsgContext, ScenarioResult, SimConfig } from "./types.js";
import { InMemorySessionStore } from "./session-store.js";
import { DeliveryCapture } from "./delivery-capture.js";
import { runAgentStub } from "./agent-stub.js";

// ---------------------------------------------------------------------------
// Default simulator config
// ---------------------------------------------------------------------------

export const defaultSimConfig: SimConfig = {
  agentId: "default",
  ownerSenderId: "owner-001",
  dmPolicy: "pairing",
  pairingAllowlist: ["owner-001"],
  groupActivation: "mention",
  botMention: "@simbot",
  workspaceDir: resolve(__dirname, "../workspace"),
};

// ---------------------------------------------------------------------------
// Pipeline stages
// ---------------------------------------------------------------------------

/** Stage 1: DM pairing check. Returns true if message should proceed. */
function checkDMPairing(ctx: MsgContext, cfg: SimConfig): boolean {
  if (ctx.IsGroup) return true;
  if (ctx.CommandSource === "cron" || ctx.CommandSource === "native") return true;
  if (cfg.dmPolicy === "open") return true;
  return cfg.pairingAllowlist.includes(ctx.SenderId);
}

/** Stage 2: Group activation check. Returns true if bot should respond. */
function checkGroupActivation(ctx: MsgContext, cfg: SimConfig): boolean {
  if (!ctx.IsGroup) return true; // DMs always activate
  switch (cfg.groupActivation) {
    case "always":
      return true;
    case "never":
      return false;
    case "mention":
      return ctx.Body.includes(cfg.botMention);
  }
}

/** Stage 3: Detect session reset command. */
function detectReset(body: string): { reset: boolean; remainder: string } {
  const trimmed = body.trim();
  if (trimmed === "/new" || trimmed === "/reset") {
    return { reset: true, remainder: "" };
  }
  if (trimmed.startsWith("/new ") || trimmed.startsWith("/reset ")) {
    return { reset: true, remainder: trimmed.slice(trimmed.indexOf(" ") + 1) };
  }
  return { reset: false, remainder: trimmed };
}

// ---------------------------------------------------------------------------
// Scenario interface
// ---------------------------------------------------------------------------

export interface Scenario {
  id: string;
  description: string;
  run(runner: ScenarioRunner): Promise<void>;
}

// ---------------------------------------------------------------------------
// ScenarioRunner — the test harness API exposed to each scenario
// ---------------------------------------------------------------------------

export class ScenarioRunner {
  readonly cfg: SimConfig;
  readonly sessions: InMemorySessionStore;
  readonly delivery: DeliveryCapture;
  private events: AgentEvent[] = [];
  private hookInvocations: HookInvocation[] = [];
  private errors: string[] = [];
  private startTime = Date.now();

  constructor(cfg: Partial<SimConfig> = {}) {
    this.cfg = { ...defaultSimConfig, ...cfg };
    this.sessions = new InMemorySessionStore();
    this.delivery = new DeliveryCapture(cfg.deliveryFailureCount ?? 0);
  }

  /** Run the full pipeline for a single inbound message. */
  async processMessage(
    ctx: MsgContext,
    agentSpec?: Parameters<typeof runAgentStub>[1],
  ): Promise<{ blocked: boolean; reason?: string }> {
    this.recordHook("message_received", JSON.stringify({ body: ctx.Body, sender: ctx.SenderId }));

    // Stage 1: DM pairing check
    if (!checkDMPairing(ctx, this.cfg)) {
      return { blocked: true, reason: "dm_pairing_block" };
    }

    // Stage 2: Group activation check
    if (!checkGroupActivation(ctx, this.cfg)) {
      return { blocked: true, reason: "group_activation_skip" };
    }

    // Stage 3: Session state
    const { reset, remainder } = detectReset(ctx.Body);
    let sessionEntry;
    let isNew: boolean;

    if (reset) {
      this.recordHook("before_reset", `sessionKey=${ctx.SessionKey}`);
      sessionEntry = this.sessions.reset(ctx.SessionKey, this.cfg.agentId);
      isNew = true;
      this.recordHook("session_start", `sessionKey=${ctx.SessionKey} reason=reset`);
    } else {
      const result = this.sessions.getOrCreate(ctx.SessionKey, this.cfg.agentId);
      sessionEntry = result.entry;
      isNew = result.isNew;
      if (isNew) {
        this.recordHook("session_start", `sessionKey=${ctx.SessionKey} reason=new`);
      }
    }

    const effectiveCtx = remainder ? { ...ctx, Body: remainder } : ctx;

    // Stage 4: Agent run
    this.recordHook("before_model_resolve", `sessionKey=${ctx.SessionKey}`);
    this.recordHook("before_prompt_build", `sessionKey=${ctx.SessionKey} isNew=${isNew}`);

    const result = await runAgentStub(effectiveCtx, agentSpec, (event) => {
      this.events.push(event);
    });

    this.sessions.updateTokens(ctx.SessionKey, result.tokens);
    this.recordHook("agent_end", `runId=${result.runId} tokens=${JSON.stringify(result.tokens)}`);

    // Stage 5: Outbound delivery
    for (const payload of result.payloads) {
      this.recordHook("message_sending", `type=${payload.type}`);
      const delivery = await this.delivery.deliver(ctx.SessionKey, ctx.Provider, payload);
      if (delivery.status === "delivered") {
        this.recordHook("message_sent", `id=${delivery.id} retries=${delivery.retryCount}`);
      } else {
        this.errors.push(`Delivery failed after ${delivery.retryCount} retries`);
      }
    }

    return { blocked: false };
  }

  private recordHook(hook: string, inputSummary: string, outputSummary = ""): void {
    this.hookInvocations.push({ hook, ts: Date.now(), inputSummary, outputSummary });
  }

  assert(condition: boolean, message: string): void {
    if (!condition) {
      this.errors.push(`ASSERTION FAILED: ${message}`);
    }
  }

  buildResult(scenarioId: string): ScenarioResult {
    return {
      scenarioId,
      passed: this.errors.length === 0,
      events: this.events,
      deliveries: this.delivery.getDeliveries(),
      hookInvocations: this.hookInvocations,
      errors: this.errors,
      durationMs: Date.now() - this.startTime,
    };
  }
}

// ---------------------------------------------------------------------------
// CLI entry point
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    options: { all: { type: "boolean", default: false } },
    allowPositionals: true,
  });

  const scenariosRoot = resolve(__dirname, "../scenarios");

  let scenarioDirs: string[];
  if (values.all) {
    const entries = await readdir(scenariosRoot, { withFileTypes: true });
    scenarioDirs = entries
      .filter((e) => e.isDirectory())
      .map((e) => join(scenariosRoot, e.name))
      .sort();
  } else if (positionals.length > 0) {
    scenarioDirs = [resolve(positionals[0])];
  } else {
    console.error("Usage: run-scenario.ts <scenario-dir> | --all");
    process.exit(1);
  }

  let passed = 0;
  let failed = 0;

  for (const dir of scenarioDirs) {
    const scenarioFile = join(dir, "scenario.ts");
    const mod = await import(scenarioFile) as { scenario: Scenario };
    const { scenario } = mod;

    const runner = new ScenarioRunner();
    try {
      await scenario.run(runner);
    } catch (err) {
      runner.assert(false, `Uncaught error: ${err}`);
    }

    const result = runner.buildResult(scenario.id);
    const status = result.passed ? "✓ PASS" : "✗ FAIL";
    console.log(`${status}  [${scenario.id}] ${scenario.description}  (${result.durationMs}ms)`);

    if (!result.passed) {
      for (const err of result.errors) {
        console.log(`       ${err}`);
      }
      failed++;
    } else {
      passed++;
    }

    if (process.env.VERBOSE) {
      console.log("  Events:", result.events.map((e) => `${e.stream}:${JSON.stringify(e.data)}`));
      console.log("  Hooks:", result.hookInvocations.map((h) => h.hook));
    }
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
