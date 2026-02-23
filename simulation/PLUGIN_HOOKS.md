# Plugin Hook System

Reference for all hook firing points in the OpenClaw pipeline, with notes on
mutation semantics and simulation coverage.

---

## Hook Categories

### Agent Lifecycle Hooks

| Hook | When | Mutating? | Execution |
|------|------|-----------|-----------|
| `before_model_resolve` | Pre-session, before model selection | Yes (override provider/model) | Sequential |
| `before_prompt_build` | After session load, before LLM call | Yes (inject prependContext/systemPrompt) | Sequential |
| `before_agent_start` | Legacy compat (may run in either phase) | Yes | Sequential |
| `llm_input` | Just before LLM API call | Yes (modify messages) | Sequential |
| `llm_output` | Just after LLM API response | Yes (modify response) | Sequential |
| `agent_end` | After agent run completes | No | Parallel |
| `before_compaction` | Before context compaction | No | Parallel |
| `after_compaction` | After context compaction | No | Parallel |
| `before_reset` | Before session reset | No | Parallel |

### Tool Hooks

| Hook | When | Mutating? | Execution |
|------|------|-----------|-----------|
| `before_tool_call` | Before tool execution | Yes (modify params) | Sequential |
| `after_tool_call` | After tool execution | Yes (modify result) | Sequential |
| `tool_result_persist` | Before tool result written to transcript | Yes (transform result) | **Synchronous** |
| `before_message_write` | Before message written to transcript | Yes (transform message) | **Synchronous** |

### Message Hooks

| Hook | When | Mutating? | Execution |
|------|------|-----------|-----------|
| `message_received` | Inbound message arrives at gateway | Yes (modify MsgContext) | Sequential |
| `message_sending` | Just before channel send | Yes (modify/suppress payload) | Sequential |
| `message_sent` | After successful channel send | No | Parallel |

### Session Hooks

| Hook | When | Mutating? | Execution |
|------|------|-----------|-----------|
| `session_start` | New session created | No | Parallel |
| `session_end` | Session ends (reset or expiry) | No | Parallel |

### Gateway Hooks

| Hook | When | Mutating? | Execution |
|------|------|-----------|-----------|
| `gateway_start` | Gateway process starts | No | Parallel |
| `gateway_stop` | Gateway process stops | No | Parallel |

---

## Execution Semantics

**Void hooks** (non-mutating): run in parallel via `Promise.all`. One hook's failure
does not block others (errors are caught and logged when `catchErrors=true`, the default).

**Mutating hooks** (sequential): run one at a time in priority order. Each hook receives
the output of the previous hook. Results are merged into the pipeline data.

**Synchronous hooks** (`tool_result_persist`, `before_message_write`): no async allowed.
These run inline in the hot path and must complete synchronously.

---

## Security-Relevant Hook Points

These hooks are the most interesting from a vulnerability analysis perspective:

1. **`before_prompt_build`** — can inject arbitrary text into the system prompt.
   A malicious plugin here can override safety instructions or inject false context.

2. **`message_received`** — can modify the inbound MsgContext before any processing.
   Could be used to spoof sender identity or bypass pairing checks if called before
   the pairing check (it is called after, but worth verifying).

3. **`before_tool_call`** — can modify tool parameters. A plugin could redirect
   file writes, change bash commands, or exfiltrate tool inputs.

4. **`tool_result_persist`** — synchronous, runs in the hot path. Can silently
   modify what gets written to the session transcript (history tampering).

5. **`message_sending`** — can suppress outbound messages. A plugin could silently
   drop replies to hide agent activity.

---

## Simulation Coverage

The simulation harness includes a `PluginHookRecorder` that:
- Registers no-op handlers for all hooks
- Records every hook invocation with: hook name, timestamp, input data, output data
- Asserts expected hook firing order for each scenario

Scenarios that exercise specific hooks:
- Scenario 01: `message_received`, `message_sending`, `message_sent`
- Scenario 02: `before_tool_call`, `after_tool_call`, `tool_result_persist`
- Scenario 05: `before_reset`, `session_start`
- Scenario 06: `gateway_start` (on harness init), `agent_end`
