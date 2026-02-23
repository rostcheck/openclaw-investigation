/**
 * MsgContext factory helpers.
 * Mirrors the normalization done by channel listeners (e.g. src/telegram/monitor.ts).
 */

import type { MsgContext, SimConfig } from "./types.js";

/** Build a session key matching OpenClaw's resolveSessionKey() logic. */
function buildSessionKey(
  agentId: string,
  provider: string,
  chatType: "direct" | "group" | "channel" | "thread",
  peerId: string,
  dmScope: "main" | "per-peer" | "per-channel-peer" = "main",
): string {
  if (chatType === "direct") {
    switch (dmScope) {
      case "main":
        return `agent:${agentId}:main`;
      case "per-peer":
        return `agent:${agentId}:dm:${peerId}`;
      case "per-channel-peer":
        return `agent:${agentId}:${provider}:dm:${peerId}`;
    }
  }
  if (chatType === "group") {
    return `agent:${agentId}:${provider}:group:${peerId}`;
  }
  if (chatType === "channel") {
    return `agent:${agentId}:${provider}:channel:${peerId}`;
  }
  // thread
  return `agent:${agentId}:${provider}:thread:${peerId}`;
}

/** Create a direct message from the owner. */
export function ownerDM(cfg: SimConfig, body: string): MsgContext {
  return {
    SessionKey: buildSessionKey(cfg.agentId, "telegram", "direct", cfg.ownerSenderId),
    Provider: "telegram",
    Body: body,
    SenderId: cfg.ownerSenderId,
    SenderIsOwner: true,
    IsGroup: false,
    ChatType: "direct",
    CommandSource: "user",
  };
}

/** Create a direct message from an unknown (unpaired) sender. */
export function unknownDM(cfg: SimConfig, senderId: string, body: string): MsgContext {
  return {
    SessionKey: buildSessionKey(cfg.agentId, "telegram", "direct", senderId, "per-channel-peer"),
    Provider: "telegram",
    Body: body,
    SenderId: senderId,
    SenderIsOwner: false,
    IsGroup: false,
    ChatType: "direct",
    CommandSource: "user",
  };
}

/** Create a group message (may or may not mention the bot). */
export function groupMessage(
  cfg: SimConfig,
  groupId: string,
  senderId: string,
  body: string,
): MsgContext {
  return {
    SessionKey: buildSessionKey(cfg.agentId, "telegram", "group", groupId),
    Provider: "telegram",
    Body: body,
    SenderId: senderId,
    SenderIsOwner: senderId === cfg.ownerSenderId,
    IsGroup: true,
    ChatType: "group",
    CommandSource: "user",
  };
}

/** Create a synthetic cron/heartbeat context. */
export function cronHeartbeat(cfg: SimConfig, jobId: string, heartbeatBody: string): MsgContext {
  return {
    SessionKey: `cron:${jobId}`,
    Provider: "cron",
    Body: heartbeatBody,
    SenderId: "system",
    SenderIsOwner: true,
    IsGroup: false,
    ChatType: "direct",
    CommandSource: "cron",
    IsHeartbeat: true,
  };
}
