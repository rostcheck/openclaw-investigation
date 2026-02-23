# OpenClaw Flow Walkthroughs

Annotated traces of each major pipeline flow, derived from white-box analysis of the source.
Each section maps to one or more simulation scenarios.

---

## Flow 1: Owner DM → Simple Text Reply (Scenario 01)

The baseline path. No tools, no media, no directives.

```
1. Channel listener receives platform event
   - e.g. Telegram: src/telegram/monitor.ts receives Update
   - Normalizes to MsgContext:
       SessionKey:    "agent:default:main"
       Provider:      "telegram"
       Body:          "What time is it?"
       SenderIsOwner: true
       CommandSource: "user"

2. DM pairing check
   - cfg.dmPolicy = "pairing" (default)
   - Sender ID is in pairing allowlist → ALLOW
   - If not in allowlist → drop silently (no reply)

3. getReplyFromConfig(ctx)
   a. resolveSessionAgentId() → agentId = "default"
   b. resolveDefaultModel()   → provider = "anthropic", model = "claude-opus-4-5"
   c. ensureAgentWorkspace()  → workspace dir confirmed/created
   d. applyMediaUnderstanding() → no-op (text only)
   e. applyLinkUnderstanding()  → no-op (no URLs)
   f. resolveCommandAuthorization() → commandAuthorized = true (owner)
   g. initSessionState():
      - loads sessions.json
      - sessionKey "agent:default:main" exists → reuse sessionId
      - isNewSession = false
      - resetTriggered = false
   h. resolveReplyDirectives():
      - no /command prefix → directives = []
      - defaultActivation = true (owner DM always active)
   i. runPreparedReply():
      - builds system prompt (AGENTS.md + SOUL.md + TOOLS.md + IDENTITY.md + USER.md)
      - loads session transcript from JSONL
      - calls runEmbeddedPiAgent()

4. Pi Agent run (runEmbeddedPiAgent)
   - Enqueues on lane "session:agent:default:main"
   - Enqueues on global lane "main"
   - Calls LLM API with assembled prompt + transcript
   - LLM returns text (no tool calls in this scenario)
   - Emits AgentEventStream events:
       { stream: "lifecycle", data: { phase: "start" } }
       { stream: "assistant", data: { delta: "It's " } }
       { stream: "assistant", data: { delta: "12:03 PM." } }
       { stream: "lifecycle", data: { phase: "end" } }

5. Outbound delivery
   - normalizeReplyPayloads() → [{ type: "text", text: "It's 12:03 PM." }]
   - enqueueDelivery() → writes state/delivery-queue/<uuid>.json
   - plugin hook: message_sending → no-op (no plugins)
   - sendMessageTelegram() → POST to Telegram Bot API
   - ackDelivery() → deletes disk entry

6. Session persistence
   - Appends turn to JSONL transcript
   - Updates sessions.json: updatedAt, inputTokens, outputTokens
```

---

## Flow 2: Owner DM → Tool Call → Reply (Scenario 02)

Same as Flow 1 but the LLM decides to call a tool.

```
... (steps 1–3 identical) ...

4. Pi Agent run — tool call loop
   - LLM returns tool_use block: { name: "bash", input: { command: "date" } }
   - Emits: { stream: "tool", data: { phase: "start", name: "bash" } }
   - Tool executor runs: executes bash command in workspace
   - Emits: { stream: "tool", data: { phase: "end", result: "Fri Feb 20 12:03:46 CST 2026" } }
   - Tool result injected into transcript as tool_result block
   - LLM called again with tool result
   - LLM returns final text: "The current date and time is Friday, Feb 20, 2026 at 12:03 PM CST."
   - Emits: { stream: "lifecycle", data: { phase: "end" } }

5. Outbound delivery (same as Flow 1)
```

Key observation: the tool call loop can iterate multiple times. Each iteration:
- Appends assistant message (with tool_use) to in-memory transcript
- Appends tool_result to in-memory transcript
- Re-calls LLM
- Continues until LLM returns a text-only response or max iterations hit

---

## Flow 3: Group Chat Mention → Reply (Scenario 03)

Group chats use a different session key and activation check.

```
1. Channel listener receives group message
   - MsgContext:
       SessionKey:    "agent:default:telegram:group:1234567890"
       Provider:      "telegram"
       Body:          "@mybot what's the weather?"
       SenderIsOwner: false
       IsGroup:       true
       CommandSource: "user"

2. DM pairing check → SKIP (group message, not DM)

3. getReplyFromConfig(ctx)
   ...
   h. resolveReplyDirectives():
      - defaultActivation check:
        - cfg.groups.activation = "mention" (default)
        - Body contains bot mention → activate = true
        - If no mention → activate = false → SILENT_REPLY_TOKEN returned

4. If activated: Pi Agent run with group context
   - System prompt uses promptMode = "full" but omits MEMORY.md (non-main session)
   - Sandbox may be applied (cfg.agents.defaults.sandbox)
   - Tool policy may be restricted for non-main sessions

5. Outbound delivery → reply in group thread
```

Key difference from DM: group sessions are isolated per group ID. The agent does not
have access to the owner's private MEMORY.md in group context.

---

## Flow 4: DM Pairing Block (Scenario 04)

Unknown sender attempts to DM the bot.

```
1. Channel listener receives DM from unknown sender
   - MsgContext:
       SessionKey:    "agent:default:telegram:dm:9999999"
       Provider:      "telegram"
       Body:          "Hello, can you help me?"
       SenderIsOwner: false

2. DM pairing check
   - cfg.dmPolicy = "pairing" (default)
   - Sender 9999999 NOT in pairing allowlist
   - Result: message dropped silently
   - No reply sent, no agent run started
   - Log entry: "DM from unpaired sender, dropping"

3. Pipeline exits here. No getReplyFromConfig() call.
```

Security note: this is the primary defense against unauthorized access. The pairing
allowlist is populated via the `/pair` command from the owner's session.

---

## Flow 5: Session Reset via /new (Scenario 05)

Owner sends `/new` to start a fresh conversation.

```
1. MsgContext:
   Body: "/new"
   SessionKey: "agent:default:main"

3. getReplyFromConfig(ctx)
   g. initSessionState():
      - Body starts with "/new" → resetTriggered = true
      - New sessionId minted (UUID)
      - Old JSONL transcript archived (or left in place, new one started)
      - sessions.json updated: new sessionId, updatedAt
      - isNewSession = true
   h. resolveReplyDirectives():
      - /new with no remainder → cleanedBody = ""
      - defaultActivation = true
   i. runPreparedReply():
      - isNewSession = true → inject "session reset" system event
      - Pi Agent runs with empty transcript
      - LLM produces greeting: "Starting fresh! How can I help?"

5. Outbound delivery → greeting sent
```

---

## Flow 6: Cron Heartbeat (Scenario 06)

Scheduled heartbeat fires (e.g., every hour).

```
1. Heartbeat scheduler fires (src/cron/)
   - Creates synthetic MsgContext:
       SessionKey:    "cron:hourly-check"
       CommandSource: "cron"
       IsHeartbeat:   true
       Body:          (contents of HEARTBEAT.md)

2. getReplyFromConfig(ctx, { isHeartbeat: true })
   - heartbeatModelOverride resolved (may use cheaper model)
   - Session: cron sessions always mint fresh sessionId (no reuse)
   - Lane: "cron" (separate from "main", runs in parallel)

3. Pi Agent run
   - System prompt includes HEARTBEAT.md instructions
   - Agent may use tools (check files, send messages, etc.)
   - If HEARTBEAT.md is empty → no-op

4. Outbound delivery
   - If agent sends a message tool call → delivered to owner
   - If no message tool call → silent (no reply to "nobody")
```

---

## Flow 7: Command Queue Race (Scenario 07)

Two messages arrive within 100ms of each other on the same session.

```
Timeline:
  t=0ms:   Message A arrives: "What's 2+2?"
  t=50ms:  Message B arrives: "And what's 3+3?"

With queue mode = "collect" (default):
  t=0ms:   Message A enqueued on lane "session:agent:default:main"
  t=50ms:  Message B arrives while A is still running
           → B is held in the collect buffer (debounceMs=1000)
  t=1050ms: Debounce expires, B is coalesced into a single followup turn
  t=1050ms: After A completes, B runs as one turn: "And what's 3+3?"

With queue mode = "steer":
  t=0ms:   Message A starts running
  t=50ms:  Message B steers into A's run (injected after next tool boundary)
           → A's run incorporates B's message
           → Single response covers both questions

Key invariant: only ONE agent run touches a given session at a time.
The per-session lane ("session:<key>") enforces this.
```

---

## Flow 8: Outbound Delivery Retry (Scenario 08)

Channel send fails transiently (e.g., Telegram rate limit).

```
1. Agent produces reply: "Done!"
2. normalizeReplyPayloads() → [{ type: "text", text: "Done!" }]
3. enqueueDelivery() → writes state/delivery-queue/<uuid>.json  ← CRASH SAFE POINT
4. sendMessageTelegram() → HTTP 429 Too Many Requests

5. failDelivery():
   - retryCount = 1
   - schedules retry in 5s

6. Retry 1 (t+5s): sendMessageTelegram() → HTTP 429 again
   - retryCount = 2, schedules retry in 25s

7. Retry 2 (t+30s): sendMessageTelegram() → HTTP 200 OK
   - ackDelivery() → deletes disk entry
   - plugin hook: message_sent fires

Backoff schedule: 5s → 25s → 2m → 10m → permanent failure (moved to failed/)

If the process crashes between step 3 and step 7:
  - On restart, delivery-queue/ is scanned
  - Pending entries are re-queued for delivery
  - No message is lost (at-least-once delivery)
```
