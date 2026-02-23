# OpenClaw Investigation

**Repository**: https://github.com/openclaw/openclaw  
**Version**: 2026.2.20 | **License**: MIT | **Runtime**: Node.js ≥22.12.0

---

## Investigation Phases

| Phase | Description                                                                                          | Status   |
|-------|------------------------------------------------------------------------------------------------------|----------|
| 1     | Architecture analysis — understand the codebase and technical design                                 | Done     |
| 2     | Simulation — build a local simulation to understand function and flows                               | Underway |
| 3     | Vulnerability analysis — identify security issues and plan mitigations                               | Planned  |
| 4     | Security deployment plan — design an isolated, monitored sandbox with structural data protections    | Planned  |
| 5     | Sandbox build & test — deploy into the locked-down sandbox, run self-contained test tasks, observe   | Planned  |
| 6     | AWS-native adaptation — research modifying OpenClaw to use core AWS services for additional controls | Planned  |

> Note: Phase 1 here corresponds to Step 2 of the original investigation plan. Step 1 (landscape research) was completed prior to this repository.

---

## Phase 1: Architecture Analysis

Done, see ARCHITECTURE_ANALYSIS.md

---

## Phase 2: Simulation

Underway, see simulation/

## Phase 4 (Preview): AWS Deployment Planning

This section captures early thinking on the deployment sandbox design, developed alongside Phase 1 analysis.

### Why AWS Deployment Is Non-Trivial

OpenClaw was designed for local/personal use. Several assumptions break in AWS:

1. **Filesystem state**: All state is in `~/.openclaw/` — needs EFS or equivalent
2. **Long-lived WebSocket connections**: Incompatible with Lambda; needs persistent compute
3. **Docker-in-Docker**: Sandbox mode spawns Docker containers — needs privileged ECS task or alternative
4. **Channel credentials**: WhatsApp session files, Telegram tokens — must survive restarts
5. **Signal binary**: Requires `signal-cli` Java binary — must be in container image
6. **Playwright browsers**: Chromium must be installed in container

### Recommended AWS Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│  VPC                                                            │
│                                                                 │
│  ┌──────────────────────────────────────────────────────────┐  │
│  │  Private Subnet                                          │  │
│  │                                                          │  │
│  │  ┌────────────────────────────────────────────────────┐  │  │
│  │  │  ECS Fargate Task (1 task, no auto-scaling)        │  │  │
│  │  │                                                    │  │  │
│  │  │  Container: openclaw                               │  │  │
│  │  │  - Node.js 22 + openclaw binary                   │  │  │
│  │  │  - signal-cli (Java runtime)                      │  │  │
│  │  │  - Playwright Chromium                            │  │  │
│  │  │  - Runs as non-root (uid 1000)                    │  │  │
│  │  │                                                    │  │  │
│  │  │  EFS mount: /home/node/.openclaw                  │  │  │
│  │  │  Secrets (env vars from Secrets Manager):         │  │  │
│  │  │    ANTHROPIC_API_KEY, TELEGRAM_BOT_TOKEN, etc.    │  │  │
│  │  └────────────────────────────────────────────────────┘  │  │
│  │                                                          │  │
│  │  ┌────────────────────────────────────────────────────┐  │  │
│  │  │  EFS File System (encrypted at rest)               │  │  │
│  │  │  Access Point: uid=1000, mode=0700                 │  │  │
│  │  └────────────────────────────────────────────────────┘  │  │
│  │                                                          │  │
│  └──────────────────────────────────────────────────────────┘  │
│                                                                 │
│  NAT Gateway → Internet (outbound to Telegram/WhatsApp APIs)    │
│                                                                 │
└─────────────────────────────────────────────────────────────────┘
         │
         ├─ AWS Secrets Manager (API keys, bot tokens)
         ├─ CloudWatch Logs (structured JSON from tslog)
         ├─ S3 (EFS backups via AWS Backup or custom script)
         └─ Optional: VPN/Tailscale for owner WebSocket access
```

### Security Concerns and Mitigations

| Risk                        | Detail                                             | Mitigation                                                                  |
|-----------------------------|----------------------------------------------------|-----------------------------------------------------------------------------|
| Secrets in config           | `openclaw.json` may contain API keys               | Inject all secrets as env vars; Secrets Manager → ECS task env              |
| World-writable state dir    | Security audit fails, enables privilege escalation | EFS access point enforces uid=1000, mode=0700                               |
| Open Gateway                | Port 18789 accessible without auth                 | Bind to loopback only; use Tailscale Serve for owner access                 |
| Concurrent instances        | Two tasks accessing same EFS state corrupts SQLite | ECS service desired count = 1; gateway lock file on EFS prevents dual-start |
| Docker-in-Docker (sandbox)  | Fargate does not support privileged containers     | Disable sandbox mode OR use EC2 launch type with privileged flag            |
| Channel credential exposure | WhatsApp session files contain auth material       | EFS encrypted at rest; IAM restricts EFS access to task role only           |
| Prompt injection via DM     | Malicious users send crafted messages              | Keep `dmPolicy="pairing"` (default); never set `dmPolicy="open"`            |

### Deployment Risks

**Docker sandbox mode** is the biggest blocker for Fargate. If you need sandbox isolation for group chats, you must either:
- Use EC2 launch type with a privileged container (security tradeoff)
- Disable sandbox mode and rely on tool policy allowlists instead
- Run a separate sidecar container as the sandbox executor (significant engineering)

**WhatsApp** requires an active phone number and QR code scan to initialize. This must be done interactively before the container is deployed, with the resulting session files committed to EFS.

---

## Next Steps

- [ ] Complete Phase 1: finish ARCHITECTURE_ANALYSIS.md
- [ ] Phase 2: Build local simulation of OpenClaw flows
- [ ] Phase 3: Document vulnerabilities and mitigation plan
- [ ] Phase 4: Write CDK stack (VPC, EFS, ECS Fargate, Secrets Manager, CloudWatch)
- [ ] Phase 4: Write Dockerfile (Node 22 + signal-cli + Playwright Chromium)
- [ ] Phase 4: Design Tailscale Serve integration for owner WebSocket access
- [ ] Phase 5: Deploy into sandbox; run self-contained test tasks; observe behavior
- [ ] Phase 6: Research AWS-native service substitutions for additional controls
