/**
 * In-memory session store stub.
 * Mirrors the behavior of src/config/sessions.ts without touching the filesystem.
 */

import { randomUUID } from "node:crypto";
import type { SessionEntry, SessionStore } from "./types.js";

export class InMemorySessionStore {
  private store: SessionStore = new Map();

  /** Load or create a session entry for the given key. */
  getOrCreate(sessionKey: string, agentId: string): { entry: SessionEntry; isNew: boolean } {
    const existing = this.store.get(sessionKey);
    if (existing) {
      return { entry: existing, isNew: false };
    }
    const entry: SessionEntry = {
      sessionId: randomUUID(),
      sessionKey,
      agentId,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      contextTokens: 0,
    };
    this.store.set(sessionKey, entry);
    return { entry, isNew: true };
  }

  /** Reset a session: mint a new sessionId, preserve the key. */
  reset(sessionKey: string, agentId: string): SessionEntry {
    const entry: SessionEntry = {
      sessionId: randomUUID(),
      sessionKey,
      agentId,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      contextTokens: 0,
    };
    this.store.set(sessionKey, entry);
    return entry;
  }

  /** Update token counts after a run. */
  updateTokens(
    sessionKey: string,
    delta: { input: number; output: number; context: number },
  ): void {
    const entry = this.store.get(sessionKey);
    if (!entry) return;
    entry.inputTokens += delta.input;
    entry.outputTokens += delta.output;
    entry.totalTokens += delta.input + delta.output;
    entry.contextTokens = delta.context;
    entry.updatedAt = new Date().toISOString();
  }

  get(sessionKey: string): SessionEntry | undefined {
    return this.store.get(sessionKey);
  }

  dump(): Record<string, SessionEntry> {
    return Object.fromEntries(this.store);
  }
}
