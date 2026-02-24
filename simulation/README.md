# OpenClaw Simulation

This directory contains a white-box simulator for OpenClaw's core message-processing pipeline.
The goal is to trace real flows through the system without running actual LLM APIs or messaging
platform connections — enabling vulnerability analysis, behavioral testing, and deployment planning.

---

## What This Simulates

The simulator models the **inbound message → agent run → outbound delivery** pipeline:

```
Inbound message (synthetic)
        │
        ▼
Channel normalization  →  MsgContext struct
        │
        ▼
DM pairing check  →  block / allow
        │
        ▼
getReplyFromConfig()
  ├─ resolveAgentRoute()       (session key + agent ID)
  ├─ applyMediaUnderstanding() (stubbed)
  ├─ applyLinkUnderstanding()  (stubbed)
  ├─ initSessionState()        (load/create session)
  ├─ resolveReplyDirectives()  (parse /commands, directives)
  └─ runPreparedReply()        (Pi Agent stub → tool calls → reply)
        │
        ▼
AgentEventStream  (in-process pub/sub, simulated)
        │
        ▼
Outbound delivery pipeline
  ├─ normalizeReplyPayloads()
  ├─ enqueueDelivery()         (disk write, simulated)
  ├─ plugin hooks: message_sending
  ├─ channel send              (captured, not actually sent)
  └─ ackDelivery()
        │
        ▼
Captured output (assertions)
```

---

## Directory Layout

```
simulation/
├── README.md                  ← this file
├── FLOWS.md                   ← annotated walkthrough of each flow
├── WORKSPACE_MODEL.md         ← how workspace files affect agent behavior
├── PLUGIN_HOOKS.md            ← hook firing order and mutation points
├── scenarios/
│   ├── 01-dm-simple-reply/    ← owner DM → text reply
│   ├── 02-dm-tool-call/       ← owner DM → tool use → reply
│   ├── 03-group-chat-mention/ ← group message → activation → reply
│   ├── 04-dm-pairing-block/   ← unknown sender → blocked
│   ├── 05-session-reset/      ← /new command → session reset
│   ├── 06-cron-heartbeat/     ← scheduled heartbeat run
│   ├── 07-command-queue-race/ ← two messages arrive simultaneously
│   ├── 08-outbound-retry/     ← delivery failure → retry backoff
│   ├── 09-weather-query/      ← owner asks for weather → tool call → forecast
│   ├── 10-web-search/         ← owner asks to search → tool call → results
│   └── 11-save-note/          ← owner asks to save a note → write_file → confirm
└── harness/
    ├── types.ts               ← shared types for the simulator
    ├── msg-context.ts         ← MsgContext factory helpers
    ├── session-store.ts       ← in-memory session store stub
    ├── tools.ts               ← tool registry (weather, web_search, write_file)
    ├── agent-stub.ts          ← Pi Agent stub with scripted + rule-based modes
    ├── delivery-capture.ts    ← captures outbound payloads
    └── run-scenario.ts        ← scenario runner entry point
```

---

## Scenarios

### Structural (pipeline mechanics)

| # | Scenario | Key Flow | What It Tests |
|---|----------|----------|---------------|
| 01 | DM simple reply | Owner DMs bot → text response | Baseline inbound→outbound path |
| 02 | DM tool call | Owner asks question requiring tool use | Tool call loop, result injection |
| 03 | Group chat mention | Bot mentioned in group → reply | Group session key, activation check |
| 04 | DM pairing block | Unknown sender DMs bot | dmPolicy enforcement, pairing allowlist |
| 05 | Session reset | Owner sends `/new` | Session reset, new sessionId minted |
| 06 | Cron heartbeat | Scheduled heartbeat fires | Cron lane, heartbeat model override |
| 07 | Command queue race | Two messages arrive <100ms apart | Lane serialization, collect mode |
| 08 | Outbound retry | Channel send fails transiently | Delivery queue, backoff schedule |

### Functional (user-story / rule-based agent)

Scenarios 09–11 pass no script — the agent stub decides what to do via a rule engine,
mirroring LLM decision-making deterministically. Assertions are on user-visible outcomes.

| # | Scenario | User message | Tool called | What It Tests |
|---|----------|-------------|-------------|---------------|
| 09 | Weather query | "What's the weather in Austin?" | `weather` | Tool selection, fixture data, reply formatting |
| 10 | Web search | "Search for openclaw security" | `web_search` | Search tool, result surfacing |
| 11 | Save note | "Note: buy groceries on Friday" | `write_file` | File write, workspace-relative path check |

---

## Running

```bash
# From this directory
npx tsx harness/run-scenario.ts scenarios/01-dm-simple-reply
npx tsx harness/run-scenario.ts --all
```

Each scenario prints a structured trace of every pipeline stage and asserts expected outcomes.
