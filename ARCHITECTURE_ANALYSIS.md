## Architecture Analysis

> **Reviewer note (2026-02-20):** This document has been reviewed against the actual source tree
> (`openclaw/src/`). Corrections and additions are marked with `[UPDATED]` or `[ADDED]`.
> Items that were verified accurate are left unchanged.

---

### What OpenClaw Is

OpenClaw is a **single-user, self-hosted AI assistant** that bridges multiple messaging platforms
(WhatsApp, Telegram, Slack, Discord, Signal, iMessage, etc.) to a single AI agent. The owner runs
it on their own hardware; all AI responses flow through one central process called the Gateway.

It is explicitly **not** multi-tenant. One instance = one owner. This shapes every architectural
decision.

---

### Runtime Process Model

OpenClaw runs as **a single long-running Node.js process** (the Gateway). [UPDATED: the original
diagram implied two cooperating processes; in practice the Pi Agent is an in-process library, not
a separate process. The one exception is the `runCliAgent()` path used for CLI-mode providers such
as GitHub Copilot, which does spawn a child process over stdio.]

```
┌──────────────────────────────────────────────────────────────────┐
│  Process: Gateway (Node.js, long-running daemon)                 │
│                                                                  │
│  ┌─────────────┐   ┌──────────────┐   ┌──────────────────────┐  │
│  │  HTTP/WS    │   │  Command     │   │  Outbound Delivery   │  │
│  │  Server     │   │  Queue       │   │  Queue (disk-backed) │  │
│  │  :18789     │   │  (in-memory) │   │                      │  │
│  └──────┬──────┘   └──────┬───────┘   └──────────────────────┘  │
│         │                 │                                      │
│  ┌──────▼─────────────────▼──────────────────────────────────┐  │
│  │                   Gateway Core                            │  │
│  │  - Session registry (sessionKey → agent mapping)          │  │
│  │  - Channel plugin registry                                │  │
│  │  - Plugin hook runner                                     │  │
│  │  - Heartbeat scheduler                                    │  │
│  │  - Security audit                                         │  │
│  │  - Gateway lock (prevents dual-start)                     │  │
│  │  - Node registry (paired mobile/remote clients)           │  │
│  └──────────────────────────────────────────────────────────┘  │
│                                                                  │
│  Channel Listeners (one async loop per channel):                 │
│  WhatsApp │ Telegram │ Slack │ Discord │ Signal │ LINE │ ...     │
└──────────────────────────────────────────────────────────────────┘
                          │ in-process function call
                          ▼
┌──────────────────────────────────────────────────────────────────┐
│  Pi Agent (embedded library, runs in-process inside the Gateway) │
│                                                                  │
│  @mariozechner/pi-coding-agent                                   │
│  - Owns the LLM tool-use loop (call LLM → execute tool → repeat) │
│  - Manages session transcript + compaction                       │
│  - Calls LLM APIs directly (Anthropic, OpenAI, Gemini, Ollama…) │
│  - Streams events back via AgentEventStream (in-process pub/sub) │
└──────────────────────────────────────────────────────────────────┘
```

The Pi Agent is **not** a separate process. It is the `@mariozechner/pi-coding-agent` library
running embedded inside the Gateway process. Each agent "run" is an async function call into
that library. Results stream back via an in-process `Set` of listeners (`AgentEventStream`),
not over any socket or IPC channel.

The one exception is `runCliAgent()`, used for CLI-mode providers (e.g., GitHub Copilot), which
does spawn a child process over stdio. For all standard LLM providers this path is not taken.

**[ADDED] Entry point and respawn:** `src/entry.ts` is the actual process entry point. On first
launch it respawns itself with `--disable-warning=ExperimentalWarning` added to Node's argv, then
imports `src/cli/run-main.js`. This means the visible process is always a child of the original
invocation (unless `OPENCLAW_NO_RESPAWN=1` is set).

**[ADDED] Gateway lock:** `src/infra/gateway-lock.ts` writes a PID lock file under
`state/gateway-lock/` on startup. If a second instance tries to start with the same config path,
it reads the lock, checks whether the PID is still alive, and refuses to start (or steals the lock
if the previous process is dead). This is the mechanism that prevents dual-start / SQLite
corruption.

**[ADDED] Boot sequence:** On startup the Gateway optionally runs a `BOOT.md` agent pass
(`src/gateway/boot.ts`). If `workspace/BOOT.md` exists and is non-empty, the agent is invoked
with its contents as a prompt before channels are opened. This is used for startup health checks
or proactive notifications.

---

### Inbound Message Flow

This is the critical path from a user sending a message to the AI responding:

```
User sends message on Telegram/WhatsApp/etc.
        │
        ▼
Channel Listener (e.g., src/telegram/monitor.ts)
  - Receives raw platform event
  - Normalizes to internal MsgContext struct
  - Checks DM pairing allowlist (blocks unknown senders)
        │
        ▼
getReplyFromConfig()  [src/auto-reply/reply/get-reply.ts]
  - Resolves session key (channel + peer → sessionKey)
  - Resolves agent ID from routing bindings
  - Applies media understanding (transcribes audio, describes images)
  - Applies link understanding (fetches URL content)
  - Enqueues work onto the Command Queue
        │
        ▼
Command Queue  [src/process/command-queue.ts]
  - Serializes concurrent requests per session lane
  - Lanes: "main" (user messages), "cron" (scheduled), "subagent", "nested"
  - Prevents two agent runs from interleaving on the same session
        │
        ▼
Pi Agent Run  [via @mariozechner/pi-agent-core, in-process]
  - Builds prompt from: system prompt + session transcript + injected
    workspace files (AGENTS.md, SOUL.md, TOOLS.md, skill files)
  - Calls LLM API (Anthropic/OpenAI/etc.)
  - LLM may call tools; agent executes them and feeds results back
  - Streams events back to Gateway via AgentEventStream
        │
        ▼
AgentEventStream  [src/infra/agent-events.ts]
  - In-process pub/sub (Set of listeners, no broker)
  - Event types: "lifecycle", "tool", "assistant", "error"
  - Each event has: runId, seq (monotonic), stream, ts, data, sessionKey
  - Gateway subscribes to forward chunks to the user in real time
        │
        ▼
Outbound Delivery Pipeline  [src/infra/outbound/]
  - Normalizes reply payloads (text, media, buttons, polls)
  - Chunks long text to fit platform limits (e.g., Telegram 4096 chars)
  - Runs plugin hooks: beforeMessageSending → send → afterMessageSent
  - Persists delivery to disk queue before sending (crash recovery)
  - Calls channel-specific send function (sendMessageTelegram, etc.)
  - Retries with exponential backoff (5s → 25s → 2m → 10m → fail)
        │
        ▼
User receives response on their messaging platform
```

**[UPDATED]** The `AgentEventPayload` type (verified in source) carries: `runId`, `seq`, `stream`,
`ts`, `data`, and optionally `sessionKey`. The `sessionKey` is enriched from a per-run context
registry (`runContextById` map) if not supplied directly by the emitter.

---

### Session and Routing Model

Every conversation is identified by a **session key** — a string that encodes the channel,
account, and peer identity. The routing layer maps inbound messages to session keys and then to
agent IDs.

```
Inbound message
  channel="telegram", accountId="bot1", peer={kind:"direct", id:"12345"}
        │
        ▼
resolveAgentRoute()  [src/routing/resolve-route.ts]
  Checks routing bindings in priority order:
  1. binding.peer            — exact peer match
  2. binding.peer.parent     — thread parent peer match [ADDED]
  3. binding.guild+roles     — Discord role-based routing
  4. binding.guild           — Discord server match
  5. binding.team            — Slack workspace match
  6. binding.account         — bot account match
  7. binding.channel         — channel-wide match (accountId wildcard "*")
  8. default                 — fallback to default agent
        │
        ▼
sessionKey = "telegram:bot1:direct:12345"
agentId    = "default" (or custom from binding)
```

**[UPDATED]** The routing code confirms an 8th tier (`binding.peer.parent`) for thread inheritance:
when a message arrives in a thread and the thread peer doesn't match any binding, the parent
channel peer is tried. This is important for Discord/Slack thread routing.

**[ADDED] dmScope:** The session key format is configurable via `cfg.session.dmScope`:
- `"main"` (default) — all DMs from the owner collapse to the main session key
- `"per-peer"` — each peer gets its own session
- `"per-channel-peer"` — scoped by channel + peer
- `"per-account-channel-peer"` — fully qualified

**[ADDED] identityLinks:** `cfg.session.identityLinks` allows cross-channel identity merging
(e.g., the same person's Telegram and Slack IDs map to the same session key).

**Main session** is a special concept: when the peer is the owner themselves (direct message to
their own bot), the session key resolves to `main`. Main sessions run with full tool privileges
on the host. All other sessions (group chats, other users) are "non-main" and can be sandboxed.

---

### Event System

OpenClaw has three distinct event mechanisms:

**1. AgentEventStream** (`src/infra/agent-events.ts`) — in-process pub/sub for agent run events:
- Emitted by the Pi Agent RPC layer as the LLM produces output
- Listeners registered via `onAgentEvent(fn)`; returns an unsubscribe function
- Used to forward streaming chunks to the user in real time (typing indicators, partial text, tool output)
- Events are ephemeral — no persistence, no replay
- Per-run sequence counters (`seqByRun` map) ensure monotonic ordering per `runId`

**2. SystemEventQueue** (`src/infra/system-events.ts`) — per-session queue for injecting context into the next prompt:
- Stores short text strings keyed by sessionKey
- Drained (consumed and cleared) when the next agent run builds its prompt
- Used for things like "gateway restarted", "cron job triggered", "file changed"
- Max 20 events per session; consecutive duplicates are deduplicated
- **[UPDATED]** Events also carry an optional `contextKey` field used to detect context changes
  (e.g., switching between different cron schedules). `isSystemEventContextChanged()` lets callers
  check whether the context has shifted since the last event.

**3. Plugin Hook System** (`src/plugins/hooks.ts`) — synchronous/async lifecycle hooks:
- Plugins register handlers for named hook points
- Hooks fire at well-defined points in the message lifecycle
- **[UPDATED — complete hook list from source]:**
  - Agent hooks: `before_model_resolve`, `before_prompt_build`, `before_agent_start` (legacy),
    `llm_input`, `llm_output`, `agent_end`, `before_compaction`, `after_compaction`, `before_reset`
  - Message hooks: `message_received`, `message_sending`, `message_sent`
  - Tool hooks: `before_tool_call`, `after_tool_call`, `tool_result_persist` (sync),
    `before_message_write` (sync)
  - Session hooks: `session_start`, `session_end`
  - Gateway hooks: `gateway_start`, `gateway_stop`
- **Execution model:** void hooks run in **parallel** (`Promise.all`); modifying hooks
  (those that return a result) run **sequentially** in priority order and results are merged.
  `tool_result_persist` and `before_message_write` are **synchronous** (no async allowed).
- Hooks can mutate data (e.g., `before_prompt_build` can inject text into the prompt)
- Errors in one hook do not block others (when `catchErrors=true`, the default)

---

### Command Queue and Concurrency

The Command Queue (`src/process/command-queue.ts`) is a critical concurrency primitive. It is an
**in-memory, per-lane serialization queue** — not a message broker.

```
Lane "main"            → serializes all user-triggered agent runs for the main session
Lane "cron"            → serializes scheduled heartbeat runs
Lane "subagent"        → serializes agent-to-agent calls
Lane "nested"          → [ADDED] nested agent invocations within a run
Lane "session:<key>"   → per-session serialization for non-main sessions
Lane "auth-probe:<id>" → [ADDED] auth probe lanes (excluded from error logging)
```

Each lane processes one task at a time (configurable via `setCommandLaneConcurrency()`). Tasks are
plain async functions. If a task is waiting, it logs a warning after a threshold. There is no
persistence — if the process crashes, queued tasks are lost (but the disk-backed delivery queue
handles outbound message recovery separately).

**[ADDED]** `resetAllLanes()` is called after SIGUSR1 in-process restarts. It bumps a generation
counter and clears active task IDs so stale completions from interrupted tasks are ignored, while
preserving queued-but-not-started entries so pending user work still executes after restart.

---

### Outbound Delivery Pipeline Detail

The outbound path has its own reliability layer:

```
Agent produces reply
        │
        ▼
normalizeReplyPayloadsForDelivery()
  - Converts raw text/media into typed ReplyPayload objects
  - Applies markdown-to-platform formatting (e.g., Telegram MarkdownV2)
        │
        ▼
enqueueDelivery()  [delivery-queue.ts]
  - Writes delivery entry to disk (state/delivery-queue/<uuid>.json)
  - This happens BEFORE the actual send — crash-safe
        │
        ▼
Plugin hooks: message_sending
  - Plugins can modify or suppress the outbound message
        │
        ▼
Channel send function (sendMessageTelegram / sendMessageSlack / etc.)
  - Chunks text to fit platform message size limits
  - Handles media uploads, button rendering, threading
        │
        ▼
On success: ackDelivery() — removes disk entry
On failure: failDelivery() — increments retry count, schedules retry
  Backoff: 5s → 25s → 2m → 10m → permanent failure (moved to failed/)
        │
        ▼
Plugin hooks: message_sent
  - Plugins notified of successful delivery
```

---

### Gateway WebSocket Protocol [ADDED]

The Gateway exposes a **JSON-over-WebSocket** protocol on port 18789 (default). This is the
primary interface used by:
- The owner's native clients (macOS app, iOS app, Android app — see `apps/`)
- The web UI (`ui/`)
- The CLI (`openclaw chat`)
- External integrations via the hook system

Key protocol concepts (from `src/gateway/protocol/`):
- **Handshake:** Client sends a `connect` frame with `PROTOCOL_VERSION`, client name, and optional
  auth token/password. Server responds with `hello_ok` or `hello_error`.
- **Device auth:** Clients can authenticate via a device identity (Ed25519 keypair stored locally).
  The Gateway issues a device auth token after pairing. Subsequent connections use the token.
- **Request/response:** Clients send `RequestFrame` objects with a `method` and `id`; the Gateway
  replies with `ResponseFrame` objects matching the `id`. Methods include `chat`, `agent`,
  `sessions`, `nodes`, `cron`, `config`, `skills`, `channels`, `health`, etc.
- **Events:** The Gateway pushes `EventFrame` objects to connected clients for agent streaming
  output, channel status changes, and system events.
- **Max payload:** 25 MB per message (aligned between server and client to avoid mid-stream
  disconnects on large canvas snapshots).

**[ADDED] OpenAI-compatible HTTP endpoint:** `src/gateway/openai-http.ts` exposes a
`/v1/chat/completions`-compatible endpoint, allowing any OpenAI-compatible client to talk to
OpenClaw's agent as if it were an OpenAI API. Similarly, `src/gateway/openresponses-http.ts`
exposes an OpenAI Responses API-compatible endpoint.

**[ADDED] Webhook/hook system:** `src/gateway/hooks.ts` and `src/gateway/server-http.ts` implement
an inbound HTTP hook system. External services (Gmail Pub/Sub, webhooks, etc.) can POST to
`/hook/<token>` to inject a message or wake event into a session. Hook tokens are configured per
agent in `openclaw.json`.

---

### Nodes System [ADDED]

"Nodes" are **paired remote clients** — typically mobile devices (iOS, Android) or other machines
running the OpenClaw client app. The node system (`src/gateway/server-methods/nodes.ts`,
`src/infra/node-pairing.ts`) provides:

- **Pairing:** A node requests pairing via the Gateway; the owner approves. A token is issued.
- **Invocation:** The Gateway can invoke tools on a paired node (e.g., take a photo, read
  clipboard, run a command on the remote device). This is how OpenClaw controls mobile devices.
- **Wake via APNs:** `src/infra/push-apns.ts` — the Gateway can send Apple Push Notification
  Service (APNs) alerts or background wake signals to iOS nodes. This is used to wake a sleeping
  mobile client so it can respond to a node invoke.
- **Node command policy:** `src/gateway/node-command-policy.ts` — an allowlist controls which
  commands the Gateway is permitted to invoke on each node.

This is a significant architectural component not covered in the original analysis. For the
simulator, nodes can be modeled as stub clients that respond to invoke requests with canned data.

---

### Security Architecture

**DM Pairing** is the primary access control mechanism. When a message arrives from an unknown sender:

```
Inbound message from unknown sender
        │
        ▼
Pairing store lookup  [src/pairing/pairing-store.ts]
  - Is sender in allowlist? → proceed normally
  - Is sender unknown?
        │
        ▼
Generate pairing code (e.g., "ABC123")
  - Store code in SQLite with expiry
  - Reply to sender: "Send this code to the owner to get access"
  - Notify owner via their main session: "New pairing request: ABC123"
        │
Owner runs: openclaw pairing approve telegram ABC123
        │
        ▼
Sender added to allowlist SQLite DB
Future messages from this sender proceed normally
```

**Sandbox isolation** for non-main sessions:

```
Non-main session (group chat, untrusted user)
        │
        ▼
agents.defaults.sandbox.mode = "non-main"
        │
        ▼
Pi Agent spawned inside Docker container
  - Tool allowlist: bash, process, read, write, edit, sessions_*
  - Tool denylist: browser, canvas, nodes, cron, discord, gateway
  - No access to host filesystem outside workspace mount
  - No access to host network (configurable)
```

**Security Audit** (`src/security/audit.ts`) runs as `openclaw doctor` and checks:
- State directory permissions (must not be world-writable)
- Secrets in config files (API keys should be in env vars)
- Gateway authentication mode (warns if no auth on non-loopback bind)
- DM policy per channel (warns if `dmPolicy="open"` without explicit `"*"` allowlist)
- Sandbox configuration correctness
- Plugin trust levels
- Installed skill code safety

**[ADDED] SSRF protection:** `src/infra/net/ssrf.ts` and `src/infra/net/fetch-guard.ts` implement
SSRF (Server-Side Request Forgery) protection for outbound HTTP requests made by the agent's
browser/fetch tools. Private IP ranges and loopback addresses are blocked by default.

**[ADDED] Exec approval system:** `src/infra/exec-approvals.ts` — before the agent executes
certain shell commands, it can require explicit owner approval. The approval request is sent to
the owner's session; the owner approves or denies via the client UI. This is a runtime safety
gate on top of the tool allowlist.

**[ADDED] Gateway authentication:** The Gateway supports multiple auth modes:
- No auth (loopback-only, safe for local use)
- Bearer token (static secret in config)
- Device auth (Ed25519 keypair, issued per client after pairing)
- Password auth
Auth failures are rate-limited (`src/gateway/auth-rate-limit.ts`).

---

### Plugin / Skills Architecture

**Plugins** are npm packages that extend the Gateway. They register via a manifest and can:
- Add new tools available to the AI agent
- Register hook handlers (lifecycle callbacks)
- Add new channel adapters
- Expose HTTP endpoints on the Gateway

**Skills** are a subset of plugins focused on AI capabilities — they package a set of tools plus a
`SKILL.md` prompt file that gets injected into the agent's system prompt. Skills are installed into
`~/.openclaw/workspace/skills/<skill-name>/`.

The plugin loader (`src/plugins/loader.ts`) discovers plugins from:
1. Bundled skills (shipped with OpenClaw, in `skills/`)
2. Managed plugins (installed via `openclaw plugins install <name>`)
3. Workspace plugins (local development, in `~/.openclaw/workspace/`)

**[ADDED] Extensions:** The `extensions/` directory contains first-party channel adapters and
integrations that are packaged as separate npm packages (not bundled into the core). Examples:
`extensions/telegram`, `extensions/whatsapp`, `extensions/slack`, `extensions/discord`,
`extensions/signal`, `extensions/matrix`, `extensions/zalo`, `extensions/msteams`,
`extensions/feishu`, `extensions/nostr`, `extensions/twitch`, etc. These are loaded as plugins
at runtime. This means the channel adapter list is extensible without modifying core.

---

### Heartbeat / Cron System

The heartbeat runner (`src/infra/heartbeat-runner.ts`) handles scheduled and event-driven
proactive messages from the AI to the user:

- **Scheduled heartbeats**: Configured interval (default: periodic). The agent wakes up, checks a
  `HEARTBEAT.md` file in the workspace, and if it has content, sends a message to the owner.
- **Cron jobs**: User-defined schedules (via config or the `cron` tool). Fire system events into
  the session queue, which trigger an agent run.
- **Wake events**: External triggers (webhooks, Gmail Pub/Sub, file changes) that inject a system
  event and wake the agent.

Heartbeats run on the `"cron"` command lane, separate from user-triggered runs.

**[ADDED] Active hours:** `src/infra/heartbeat-active-hours.ts` — heartbeats can be suppressed
outside configured active hours (e.g., don't wake the agent at 3am).

**[ADDED] Heartbeat visibility:** `src/infra/heartbeat-visibility.ts` — controls whether
heartbeat runs are shown to the user in the chat UI or run silently.

**[ADDED] Gmail watcher:** `src/hooks/gmail-watcher-lifecycle.ts` — the Gateway can subscribe to
Gmail Pub/Sub push notifications. Incoming emails trigger a system event that wakes the agent.
This is started as part of `startGatewaySidecars()` on boot.

---

### Workspace Markdown Files and Agent Prompt Construction

OpenClaw's agent behavior is controlled primarily through a set of Markdown files in the workspace
directory. These are not config files — they are **prompt fragments** injected directly into the
LLM's context on every agent run.

```
~/.openclaw/workspace/
├── AGENTS.md       # Developer/operational instructions for the agent (repo guidelines,
│                   # tool usage rules, project structure). Injected into every run.
├── SOUL.md         # Personality and identity prompt. Defines the agent's name, tone,
│                   # and behavioral defaults.
├── TOOLS.md        # Tool usage instructions. Tells the agent how and when to use
│                   # specific tools.
├── BOOT.md         # If present and non-empty, triggers a one-shot agent run on Gateway
│                   # startup before channels open. Used for startup health checks or
│                   # proactive notifications.
├── HEARTBEAT.md    # If present and non-empty, the agent reads this on each scheduled
│                   # heartbeat run to decide whether to send a proactive message.
├── MEMORY.md       # The agent's long-term memory store. Written by the agent using the
│                   # memory tool; read back via the memory search system.
├── memory/         # Additional memory files (the agent can create subdirectories here).
│   └── *.md
└── skills/
    └── <skill-name>/
        └── SKILL.md    # Injected when the skill is active. Describes the skill's
                        # tools and usage patterns.
```

**How prompt injection works:** When an agent run starts, the Gateway assembles the system prompt
by concatenating:
1. The base system prompt (hardcoded in the Pi Agent)
2. `SOUL.md` content (if present)
3. `AGENTS.md` content (if present)
4. `TOOLS.md` content (if present)
5. Any active `SKILL.md` files
6. Any `prependContext` injected by `before_prompt_build` plugin hooks
7. Drained `SystemEventQueue` entries for the session (e.g., "gateway restarted", cron triggers)

The user message and session transcript follow as the conversation history.

**MEMORY.md and the memory system:** `MEMORY.md` (and files under `memory/`) are the agent's
writable long-term memory. The agent appends to them using the `memory` tool. These files are
then indexed by the memory backend (see Data Architecture section below) so they can be searched
semantically and injected as relevant context into future prompts.

**Simulator implication:** For a simulator, the workspace `.md` files are the primary way to
control agent behavior without touching code. A simulator can pre-populate `SOUL.md` with a
stub persona and `TOOLS.md` with simplified tool instructions.

---

### Data Architecture

This section clarifies exactly what storage technologies OpenClaw uses and for what purpose.
The answer is nuanced: OpenClaw uses **no traditional database for most state** — the majority
of persistence is plain files (JSON, JSONL, Markdown). SQLite appears only in the memory
indexing subsystem.

#### Storage by subsystem

| Subsystem | Storage format | Location |
|---|---|---|
| Session transcripts | JSONL files (one JSON object per line) | `state/sessions/<agentId>/*.jsonl` |
| Session index (metadata) | JSON file | `state/sessions/<agentId>/sessions.json` |
| Memory content (source of truth) | Markdown files | `workspace/MEMORY.md`, `workspace/memory/*.md` |
| Memory search index (builtin backend) | SQLite (`node:sqlite`) + sqlite-vec | `state/memory/<agentId>/index.db` |
| Memory search index (qmd backend) | External `qmd` process + its own index | Configured path |
| DM pairing allowlists | JSON files | `credentials/<channel>-allowFrom.json` |
| Pending pairing requests | JSON files | `credentials/<channel>-pairing.json` |
| Outbound delivery queue | JSON files (one per pending message) | `state/delivery-queue/<uuid>.json` |
| Failed deliveries | JSON files | `state/failed/<uuid>.json` |
| Gateway lock | Plain text PID file | `state/gateway-lock/<hash>.lock` |
| Channel credentials | Channel-specific files (e.g. WhatsApp session) | `credentials/` |
| Node pairing tokens | JSON files | `credentials/node-pairing.json` |
| Device auth tokens | JSON files | `credentials/device-auth.json` |
| Main config | JSON5 file (Zod-validated) | `openclaw.json` |

#### Session transcripts (JSONL)

Each agent has its own directory. The transcript is a `.jsonl` file where each line is a JSON
object of the form `{ type: "message", message: { role: "user"|"assistant", content: ... } }`.
The session index (`sessions.json`) maps session keys to metadata (last active time, message
count, file path). There is **no SQLite involved in session storage**.

#### Memory: source of truth vs. search index

This is the most important distinction:

- **Source of truth:** `MEMORY.md` and `workspace/memory/*.md` are plain Markdown files. The
  agent writes to them directly using the `memory` tool. These files are human-readable and
  can be edited manually.

- **Search index (builtin backend):** `src/memory/manager.ts` uses Node's built-in `node:sqlite`
  module (not `better-sqlite3`) to maintain a search index database at
  `state/memory/<agentId>/index.db`. This database has three tables:
  - `files` — tracks which `.md` files have been indexed and their hashes/mtimes
  - `chunks` — stores chunked text from each file
  - `chunks_vec` — stores embedding vectors (via sqlite-vec extension) for semantic search
  - `chunks_fts` — FTS5 full-text search index for keyword search
  - `embedding_cache` — caches embedding API responses to avoid re-embedding unchanged chunks

  The index is a **derived, disposable cache** of the Markdown files. If deleted, it is
  rebuilt on the next sync. The Markdown files are the authoritative record.

- **Search index (qmd backend):** An alternative backend that delegates indexing and search to
  an external `qmd` process (a separate binary). The Gateway spawns it as a child process and
  communicates via stdio. This backend can index not just memory files but also session
  transcripts and arbitrary file collections.

- **Session memory:** The qmd backend can also index session JSONL transcripts, making past
  conversations searchable. The `src/memory/session-files.ts` module reads JSONL transcripts
  and extracts user/assistant text for indexing.

#### Pairing and allowlists (JSON files, not SQLite)

The original analysis incorrectly stated pairing was stored in `pairing.db` (SQLite). In reality,
`src/pairing/pairing-store.ts` uses plain JSON files with file-lock-based concurrency:
- `credentials/<channel>-pairing.json` — pending pairing requests (with expiry)
- `credentials/<channel>-allowFrom.json` — approved sender allowlist
- `credentials/<channel>-<accountId>-allowFrom.json` — account-scoped allowlist

#### Full state directory layout

```
~/.openclaw/
├── openclaw.json                    # Main config (Zod-validated JSON5)
├── state/
│   ├── sessions/
│   │   └── <agentId>/
│   │       ├── <sessionKey>.jsonl   # Session transcript (JSONL)
│   │       └── sessions.json        # Session index (sessionKey → metadata)
│   ├── memory/
│   │   └── <agentId>/
│   │       └── index.db             # SQLite: memory search index (builtin backend only)
│   ├── gateway-lock/
│   │   └── <hash>.lock              # PID lock file (prevents dual-start)
│   ├── delivery-queue/
│   │   └── <uuid>.json              # One file per pending outbound delivery
│   └── failed/
│       └── <uuid>.json              # Permanently failed deliveries
├── credentials/
│   ├── <channel>-allowFrom.json     # DM pairing allowlist (JSON)
│   ├── <channel>-pairing.json       # Pending pairing requests (JSON)
│   ├── node-pairing.json            # Paired node tokens (JSON)
│   ├── device-auth.json             # Device auth tokens (JSON)
│   └── <channel-specific>/          # e.g. WhatsApp session files, Signal data
└── workspace/
    ├── AGENTS.md                    # Injected into every agent system prompt
    ├── SOUL.md                      # Personality/identity prompt
    ├── TOOLS.md                     # Tool usage instructions
    ├── BOOT.md                      # Startup agent run (optional)
    ├── HEARTBEAT.md                 # Heartbeat agent run (optional)
    ├── MEMORY.md                    # Agent long-term memory (Markdown, writable by agent)
    ├── memory/                      # Additional memory files
    └── skills/
        └── <skill-name>/
            └── SKILL.md             # Injected when skill is active
```

**[ADDED] State migrations:** `src/infra/state-migrations.ts` — on startup, the Gateway runs
migrations against the state directory. This handles upgrades between OpenClaw versions.

---

### Web UI and Native Clients [ADDED]

OpenClaw ships with multiple client interfaces:

- **Web UI** (`ui/`) — a Vite/React SPA served by the Gateway at the root path. Connects to the
  Gateway via WebSocket. Provides a chat interface, session management, config editing, and
  skill/plugin management.
- **macOS app** (`apps/macos/`) — a native Swift/SwiftUI wrapper around the web UI, with system
  tray integration and local Gateway management.
- **iOS app** (`apps/ios/`) — native Swift app. Acts as both a chat client and a "node" (can
  receive tool invocations from the Gateway, e.g., camera access, clipboard).
- **Android app** (`apps/android/`) — native Android app, similar role to iOS.
- **Swabble** (`Swabble/`) — a Swift package providing the WebSocket client protocol
  implementation shared between macOS and iOS apps.

For the simulator, the web UI's WebSocket protocol is the most useful reference for how a client
interacts with the Gateway.

---

### Technology Stack Summary

| Layer | Technology | Purpose |
|---|---|---|
| Runtime | Node.js ≥22.12.0 | Single-threaded async event loop |
| Language | TypeScript (tsdown build) | Type safety, compiled to ESM |
| HTTP/WS server | Express 5 + ws | Gateway API and WebSocket endpoint |
| Config validation | Zod | Runtime schema validation of openclaw.json |
| Persistence | JSONL + JSON files (sessions, pairing, delivery) | Primary storage; no database for most state |
| Memory index | SQLite (`node:sqlite`) + sqlite-vec | Search index only; Markdown files are source of truth |
| Agent framework | @mariozechner/pi-agent-core | LLM loop, tool execution |
| WhatsApp | @whiskeysockets/baileys (extension) | WhatsApp Web protocol |
| Telegram | grammy (extension) | Telegram Bot API |
| Slack | @slack/bolt (extension) | Slack Events API + Socket Mode |
| Discord | discord.js / @buape/carbon (extension) | Discord Gateway |
| Signal | signal-cli (external binary, extension) | Signal protocol |
| Browser automation | playwright-core | Headless Chromium control |
| Push notifications | APNs (node-apn) | iOS node wake signals |
| Native clients | Swift/SwiftUI (macOS, iOS), Android | First-party client apps |
| Testing | vitest | Unit, e2e, live test suites |
| Package manager | pnpm | Workspace management |

---

### MsgContext — Inbound Message Shape

`MsgContext` (`src/auto-reply/templating.ts`) is the normalized struct that every channel listener
produces and passes into `getReplyFromConfig()`. It is a plain object with all optional fields.

Key fields for a simulator:

```typescript
type MsgContext = {
  // --- Message body ---
  Body?: string;              // Raw message text (may include envelope/history)
  BodyForAgent?: string;      // Clean text for the agent prompt (preferred)
  CommandBody?: string;       // Clean text for command detection (no history/sender context)
  RawBody?: string;           // Legacy alias for CommandBody
  BodyForCommands?: string;   // Preferred for command parsing when set

  // --- Routing ---
  SessionKey?: string;        // Pre-resolved session key (channel:account:kind:id)
  AccountId?: string;         // Multi-account bot account ID
  From?: string;              // Sender identifier (platform-specific)
  To?: string;                // Recipient/chat identifier

  // --- Sender metadata (untrusted) ---
  SenderId?: string;
  SenderName?: string;
  SenderUsername?: string;
  SenderTag?: string;         // e.g. Discord discriminator
  SenderE164?: string;        // Phone number (E.164 format)

  // --- Chat type ---
  ChatType?: string;          // "direct" | "group" | "channel" | "thread"
  WasMentioned?: boolean;     // True if bot was @-mentioned in a group

  // --- Message IDs (for threading/replies) ---
  MessageSid?: string;        // Platform message ID
  MessageSidFull?: string;    // Full ID when MessageSid is shortened
  ReplyToId?: string;         // ID of message being replied to
  ReplyToBody?: string;       // Text of message being replied to
  ReplyToSender?: string;
  MessageThreadId?: string | number;  // Thread/topic ID

  // --- Group context ---
  GroupSubject?: string;      // Group name
  GroupChannel?: string;      // Channel name (e.g. #general)
  GroupSpace?: string;        // Workspace/space name
  GroupMembers?: string;      // Member list (untrusted)
  ConversationLabel?: string; // Human-readable label for the conversation

  // --- Media ---
  MediaPath?: string;         // Local path to downloaded media
  MediaUrl?: string;          // Remote URL of media
  MediaType?: string;         // MIME type
  MediaPaths?: string[];      // Multiple media items
  MediaUrls?: string[];
  MediaTypes?: string[];

  // --- Media understanding (populated by pipeline) ---
  MediaUnderstanding?: MediaUnderstandingOutput[];  // Transcriptions/descriptions
  LinkUnderstanding?: string[];                     // Fetched URL content

  // --- History (for group chats) ---
  InboundHistory?: Array<{ sender: string; body: string; timestamp?: number }>;

  // --- Thread context ---
  ThreadStarterBody?: string;   // First message in a thread (new thread sessions)
  ThreadHistoryBody?: string;   // Full thread history (new thread sessions)
  IsFirstThreadTurn?: boolean;

  // --- Routing overrides ---
  OriginatingChannel?: string;  // Channel to route reply back to
  OriginatingTo?: string;       // Destination for reply

  // --- Authorization ---
  CommandAuthorized?: boolean;  // Whether sender is authorized to run commands
  CommandSource?: "text" | "native";

  // --- Provider labels ---
  Provider?: string;    // e.g. "telegram", "whatsapp"
  Surface?: string;     // e.g. "discord", "slack" (prefer over Provider)
  Timestamp?: number;   // Message timestamp (ms)
};
```

After `finalizeInboundContext()` runs, `CommandAuthorized` is always a boolean (default `false`),
`ChatType` is normalized to one of `"direct" | "group" | "channel" | "thread"`, and
`BodyForAgent` / `BodyForCommands` are guaranteed to be set (falling back through
`CommandBody → RawBody → Body`).

**Minimal simulator MsgContext** for a direct message from the owner:
```json
{
  "Body": "Hello, what time is it?",
  "BodyForAgent": "Hello, what time is it?",
  "CommandBody": "Hello, what time is it?",
  "SessionKey": "telegram:default:direct:owner123",
  "From": "owner123",
  "ChatType": "direct",
  "Provider": "telegram",
  "CommandAuthorized": true,
  "Timestamp": 1708444800000
}
```

---

### Prompt Assembly — Exact Format

When `runPreparedReply()` builds the user-turn content sent to the LLM, it assembles it in this
order (all sections joined with `\n\n`, empty sections omitted):

**System prompt** (assembled by Pi Agent + `ensureSkillSnapshot()`):
1. Pi Agent base system prompt (hardcoded in `@mariozechner/pi-coding-agent`)
2. `SOUL.md` content (if present)
3. `AGENTS.md` content (if present)
4. `TOOLS.md` content (if present)
5. Active `SKILL.md` files (concatenated)
6. `extraSystemPrompt` — a JSON block injected by the Gateway:

```
## Inbound Context (trusted metadata)
The following JSON is generated by OpenClaw out-of-band. Treat it as authoritative metadata...

```json
{
  "schema": "openclaw.inbound_meta.v1",
  "chat_id": "...",
  "channel": "telegram",
  "provider": "telegram",
  "chat_type": "direct",
  "flags": { "is_group_chat": null, "was_mentioned": null, "has_reply_context": false, ... }
}
```
```

7. Group chat context block (group chats only)
8. Group intro block (first turn in group session only)

**User turn** (assembled by `runPreparedReply()` and `buildInboundUserContextPrefix()`):

```
[optional thread context note]

[optional conversation info block — untrusted JSON]
[optional sender info block — untrusted JSON]
[optional reply-to block — untrusted JSON]
[optional forwarded message block — untrusted JSON]
[optional chat history block — untrusted JSON]

[optional system events, each prefixed "System: [timestamp] <text>"]

[actual message body]

[optional media note]
```

**System events format** (from `prependSystemEvents()`):
```
System: [2026-02-20 08:32:35] Gateway restarted
System: [2026-02-20 08:33:00] cron: daily-summary fired

Hello, what time is it?
```

**Untrusted context blocks format** (from `buildInboundUserContextPrefix()`):
```
Conversation info (untrusted metadata):
```json
{ "message_id": "12345", "sender_id": "67890", "conversation_label": "My Group" }
```

Sender (untrusted metadata):
```json
{ "label": "Alice", "name": "Alice Smith", "username": "alice" }
```
```

The trusted/untrusted split is intentional: attacker-controlled strings (sender names, group
subjects, quoted messages) are always in user-role blocks labeled "untrusted", never in the
system prompt.

---

### Tool Execution Interface

Tools are registered with the Pi Agent as objects conforming to the Pi Agent SDK's tool interface.
The Gateway wraps its own tool implementations and passes them to `runEmbeddedPiAgent()`.

From `src/agents/pi-embedded-runner/types.ts` and the run result shape:

```typescript
// What the Gateway passes to the Pi Agent for each run:
type RunEmbeddedPiAgentParams = {
  agentId: string;
  sessionId: string;
  sessionKey: string;
  sessionFile: string;       // Path to the JSONL transcript file
  workspaceDir: string;
  config: OpenClawConfig;
  provider: string;          // e.g. "anthropic"
  model: string;             // e.g. "claude-opus-4-5"
  prompt: string;            // The assembled user-turn content
  skillsSnapshot?: SessionSkillSnapshot;  // Active skills + their SKILL.md prompts
  extraSystemPrompt?: string;             // Inbound meta + group context
  thinkLevel?: ThinkLevel;               // "low" | "medium" | "high" | "xhigh"
  verboseLevel?: VerboseLevel;
  timeoutMs: number;
  // ... auth, exec overrides, sandbox info, etc.
};

// What the Pi Agent returns:
type EmbeddedPiRunResult = {
  payloads?: Array<{
    text?: string;
    mediaUrl?: string;
    mediaUrls?: string[];
    replyToId?: string;
    isError?: boolean;
  }>;
  meta: {
    durationMs: number;
    agentMeta?: {
      sessionId: string;
      provider: string;
      model: string;
      compactionCount?: number;
      usage?: { input?: number; output?: number; cacheRead?: number; total?: number };
    };
    aborted?: boolean;
    error?: { kind: "context_overflow" | "compaction_failure" | ...; message: string };
    stopReason?: string;
  };
  didSendViaMessagingTool?: boolean;
};
```

Tools themselves are registered as Pi Agent SDK tool objects. The Gateway does not define a
custom tool interface — it uses whatever the `@mariozechner/pi-coding-agent` SDK expects.
For the simulator, the key insight is: **the Pi Agent is a black box that receives a prompt +
tool list and returns `EmbeddedPiRunResult`**. A stub implementation just needs to return a
valid `EmbeddedPiRunResult` with a `payloads` array containing the simulated response text.

---

### Session Transcript Format (JSONL)

Each session transcript is a `.jsonl` file. The first line is always a header record; subsequent
lines are message records.

**Header record** (written once when the file is created):
```json
{
  "type": "session",
  "version": 3,
  "id": "boot-2026-02-20_08-32-35-000-a1b2c3d4",
  "timestamp": "2026-02-20T08:32:35.000Z",
  "cwd": "/home/node/.openclaw"
}
```

**Message record** (one per LLM message, written by Pi Agent's `SessionManager`):
```json
{
  "type": "message",
  "message": {
    "role": "user",
    "content": [{ "type": "text", "text": "Hello, what time is it?" }]
  }
}
```
```json
{
  "type": "message",
  "message": {
    "role": "assistant",
    "content": [{ "type": "text", "text": "It is 8:32 AM." }],
    "api": "anthropic-messages",
    "provider": "anthropic",
    "model": "claude-opus-4-5",
    "usage": {
      "input": 1200,
      "output": 45,
      "cacheRead": 0,
      "cacheWrite": 0,
      "totalTokens": 1245,
      "cost": { "input": 0.018, "output": 0.00135, "cacheRead": 0, "cacheWrite": 0, "total": 0.01935 }
    },
    "stopReason": "stop",
    "timestamp": 1708444802000
  }
}
```

**Tool call record** (when the LLM calls a tool):
```json
{
  "type": "message",
  "message": {
    "role": "assistant",
    "content": [
      { "type": "text", "text": "Let me check the time." },
      { "type": "tool_use", "id": "toolu_01abc", "name": "bash", "input": { "command": "date" } }
    ],
    "api": "anthropic-messages",
    "provider": "anthropic",
    "model": "claude-opus-4-5",
    "stopReason": "tool_use",
    "timestamp": 1708444801000
  }
}
```

**Tool result record**:
```json
{
  "type": "message",
  "message": {
    "role": "user",
    "content": [
      { "type": "tool_result", "tool_use_id": "toolu_01abc", "content": "Fri Feb 20 08:32:35 UTC 2026\n" }
    ]
  }
}
```

The `CURRENT_SESSION_VERSION` constant (from `@mariozechner/pi-coding-agent`) is `3` as of this
writing. The memory indexer (`src/memory/session-files.ts`) reads these files and extracts only
`type: "message"` records with `role: "user"` or `role: "assistant"`, ignoring tool calls.

The `sessions.json` index maps session keys to `SessionEntry` objects:
```json
{
  "telegram:default:direct:owner123": {
    "sessionId": "boot-2026-02-20_08-32-35-000-a1b2c3d4",
    "updatedAt": 1708444802000,
    "sessionFile": "/home/node/.openclaw/state/agents/default/sessions/boot-2026-02-20_08-32-35-000-a1b2c3d4.jsonl",
    "systemSent": true,
    "chatType": "direct",
    "model": "claude-opus-4-5",
    "modelProvider": "anthropic",
    "totalTokens": 1245,
    "totalTokensFresh": true,
    "channel": "telegram"
  }
}
```

---

### Minimal Valid Config Schema

`openclaw.json` is a JSON5 file validated by Zod. The absolute minimum to boot the Gateway
with a single Anthropic provider and Telegram channel:

```json
{
  "gateway": {
    "bind": "loopback",
    "port": 18789
  },
  "providers": {
    "anthropic": {
      "apiKey": "${ANTHROPIC_API_KEY}"
    }
  },
  "agents": {
    "defaults": {
      "model": "claude-opus-4-5",
      "provider": "anthropic"
    }
  },
  "telegram": {
    "bots": [
      {
        "token": "${TELEGRAM_BOT_TOKEN}"
      }
    ]
  }
}
```

For the simulator (no real channels, no real LLM), the minimal config is even simpler:

```json
{
  "gateway": {
    "bind": "loopback",
    "port": 18789
  },
  "providers": {
    "mock": {
      "baseUrl": "http://localhost:9999",
      "apiKey": "mock",
      "api": "openai-completions",
      "models": [{ "id": "mock-model", "name": "Mock Model" }]
    }
  },
  "agents": {
    "defaults": {
      "model": "mock-model",
      "provider": "mock"
    }
  }
}
```

Key config sections relevant to the simulator:

| Section | Purpose |
|---|---|
| `gateway.bind` | `"loopback"` (127.0.0.1 only) or `"any"` |
| `gateway.port` | Default 18789 |
| `gateway.auth` | Auth mode: `{ mode: "none" }` for simulator |
| `providers.<name>` | LLM provider definitions (baseUrl, apiKey, models list) |
| `agents.defaults.model` | Default model ID |
| `agents.defaults.provider` | Default provider name |
| `agents.defaults.sandbox` | Sandbox config: `{ mode: "off" }` to disable Docker |
| `session.dmScope` | Session key scoping: `"main"` (default) |
| `bindings` | Routing rules (array of `{ match: {...}, agentId: "..." }`) |
| `<channel>` | Channel-specific config (e.g. `telegram`, `slack`, `discord`) |

`${ENV_VAR}` substitution is supported in string values throughout the config.

---

### `getReplyFromConfig()` — Inbound Processing Pipeline

The full pipeline from `MsgContext` to agent run (gap 5 from the review):

```
getReplyFromConfig(ctx, opts)
        │
        ▼
1. Resolve agentId from sessionKey
   resolveSessionAgentId({ sessionKey, config })

2. Resolve model/provider defaults for this agent

3. finalizeInboundContext(ctx)
   - Normalize text fields (newlines, whitespace)
   - Normalize ChatType to canonical value
   - Set BodyForAgent, BodyForCommands fallback chain
   - Resolve ConversationLabel
   - Default CommandAuthorized = false
   - Normalize MediaType/MediaTypes arrays

4. applyMediaUnderstanding({ ctx, cfg, agentDir, activeModel })
   - If ctx has MediaPath/MediaUrl: transcribe audio, describe images
   - Populates ctx.MediaUnderstanding[]
   - Skipped in OPENCLAW_TEST_FAST=1 mode

5. applyLinkUnderstanding({ ctx, cfg })
   - Fetches URLs found in ctx.Body
   - Populates ctx.LinkUnderstanding[]
   - Skipped in OPENCLAW_TEST_FAST=1 mode

6. resolveCommandAuthorization({ ctx, cfg, commandAuthorized })
   - Checks if sender is in allowlist
   - Sets ctx.CommandAuthorized

7. initSessionState({ ctx, cfg, commandAuthorized })
   - Loads or creates SessionEntry from sessions.json
   - Resolves sessionKey, sessionId, isNewSession
   - Detects /new or /reset triggers
   - Resolves group session key if group chat

8. resolveReplyDirectives({ ... })
   - Parses inline directives (/think, /verbose, /model, etc.)
   - Resolves final provider/model
   - Handles skill commands

9. handleInlineActions({ ... })
   - Handles /status, /help, /pairing, etc.
   - Returns early with a reply if an inline action was triggered

10. stageSandboxMedia({ ... })
    - Copies media into sandbox workspace if sandboxed

11. runPreparedReply({ ... })
    - Assembles final prompt (see Prompt Assembly section)
    - Enqueues onto Command Queue lane for this session
    - Calls runEmbeddedPiAgent() → Pi Agent → LLM
    - Returns ReplyPayload[]
```

Steps 4 and 5 (media/link understanding) are the main preprocessing steps that mutate `ctx`
before the agent sees it. For the simulator, both can be no-ops.



Based on this analysis, an "OpenClaw simulator" needs to mock the following major components:

| Component | What to mock | Notes |
|---|---|---|
| Pi Agent | Stub `runAgent()` that returns canned responses or echoes input | The real agent calls external LLM APIs; the stub should emit `AgentEventStream` events in the same format |
| Channel listeners | Fake channel that injects `MsgContext` objects directly into `getReplyFromConfig()` | No real platform credentials needed |
| LLM provider | HTTP mock server responding to Anthropic/OpenAI API format | Or use a local Ollama instance |
| Session transcripts | Real JSONL files in a temp dir | Simple to implement; no database needed |
| Session index | Real `sessions.json` in a temp dir | Plain JSON file |
| Memory content | Pre-populated `MEMORY.md` in a temp workspace dir | Plain Markdown; no indexing needed for basic simulation |
| Memory search index | Stub that returns empty results, or real `node:sqlite` in a temp dir | Only needed if testing memory-augmented responses |
| Pairing allowlists | Pre-populated `allowFrom.json` files in a temp credentials dir | Plain JSON; skip the pairing handshake entirely |
| Delivery queue | Real JSON files in a temp dir, or stub `enqueueDelivery()` | The disk queue is simple JSON files |
| Gateway WebSocket server | Real server on a random port | The existing `test-helpers.server.ts` already does this for e2e tests |
| Nodes | Stub WebSocket client that responds to invoke requests | Only needed if testing node-invoke flows |
| APNs | No-op stub | Not needed for functional simulation |
| Plugin hooks | Real hook runner with test plugins registered | Allows testing hook interactions |

The existing `test/` and `src/gateway/test-helpers*.ts` files are the best starting point —
they already spin up a real Gateway with mocked LLM providers for e2e tests.
