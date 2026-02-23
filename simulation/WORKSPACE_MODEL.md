# Workspace Model

How the agent workspace files affect what the agent sees and does.

---

## Location

Default: `~/.openclaw/workspace`  
Override: `agents.defaults.workspace` in `openclaw.json`

The workspace is the agent's **default working directory** for all file tools.
It is NOT a hard sandbox — absolute paths can escape it unless `agents.defaults.sandbox` is enabled.

---

## Bootstrap Files (injected into every system prompt)

These files are read at the start of every agent run and appended to the system prompt
under "Project Context". They are truncated if too large (default max 20,000 chars each,
150,000 chars total across all files).

| File | Purpose | Loaded in group sessions? |
|------|---------|--------------------------|
| `AGENTS.md` | Operating instructions, rules, priorities | Yes |
| `SOUL.md` | Persona, tone, boundaries | Yes |
| `TOOLS.md` | Notes about local tools and conventions | Yes |
| `IDENTITY.md` | Agent name, vibe, emoji | Yes |
| `USER.md` | Who the owner is, how to address them | Yes |
| `HEARTBEAT.md` | Checklist for scheduled heartbeat runs | Yes (heartbeat only) |
| `MEMORY.md` | Curated long-term memory | **No** (main session only) |
| `BOOT.md` | Startup checklist (runs once on gateway start) | N/A |

**Security implication**: `MEMORY.md` is intentionally excluded from group/non-main sessions.
If an attacker can write to `AGENTS.md` or `SOUL.md`, they can inject instructions into
every future agent run.

---

## Memory Files

Daily memory logs live at `memory/YYYY-MM-DD.md`. The agent is instructed (via `AGENTS.md`)
to read today's and yesterday's memory files at session start.

These are NOT automatically injected — the agent must call the `read_file` tool to load them.
This means memory recall depends on the agent following its own instructions.

---

## Skills

Skills are named tool bundles. They can come from:
1. `~/.openclaw/skills/` — managed/bundled skills (installed via `openclaw skills install`)
2. `workspace/skills/` — workspace-specific skills (override managed skills by name)

Skills are loaded as a snapshot at the start of each agent run. The snapshot is reused
across retries within the same run to avoid inconsistency.

A skill is a directory containing:
- `skill.md` — instructions injected into the system prompt
- Tool definitions (TypeScript or shell scripts)

The system prompt tells the agent which skills are available and how to load their instructions.

---

## Simulation Workspace

For simulation purposes, the harness uses a minimal workspace at `simulation/workspace/`:

```
simulation/workspace/
├── AGENTS.md      ← minimal operating instructions
├── SOUL.md        ← minimal persona
├── TOOLS.md       ← empty (no local tools)
├── IDENTITY.md    ← "SimBot"
└── USER.md        ← "Test Owner"
```

This workspace is read-only during simulation runs. The agent stub does not actually
write memory files.
