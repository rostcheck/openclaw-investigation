/**
 * Delivery capture — simulates the outbound delivery pipeline.
 *
 * The real pipeline (src/infra/outbound/) writes to disk, calls channel APIs,
 * and retries on failure. This stub captures deliveries in memory and supports
 * configurable failure injection for retry testing.
 */

import { randomUUID } from "node:crypto";
import type { DeliveryEntry, ReplyPayload } from "./types.js";

export class DeliveryCapture {
  private entries: DeliveryEntry[] = [];
  private failureCount: number;
  private failuresRemaining: number;

  /** @param failureCount How many times to fail before succeeding (0 = always succeed) */
  constructor(failureCount = 0) {
    this.failureCount = failureCount;
    this.failuresRemaining = failureCount;
  }

  /**
   * Simulate the full delivery pipeline for one payload.
   * Mirrors: enqueueDelivery → send → (retry on failure) → ackDelivery
   */
  async deliver(
    sessionKey: string,
    provider: string,
    payload: ReplyPayload,
  ): Promise<DeliveryEntry> {
    const entry: DeliveryEntry = {
      id: randomUUID(),
      sessionKey,
      provider,
      payload,
      enqueuedAt: new Date().toISOString(),
      retryCount: 0,
      status: "pending",
    };
    this.entries.push(entry);

    // Simulate send with retry
    const backoffMs = [5000, 25000, 120000, 600000]; // real backoff schedule (compressed for sim)
    const simBackoffMs = [5, 10, 20, 40]; // compressed for fast tests

    while (true) {
      if (this.failuresRemaining > 0) {
        this.failuresRemaining--;
        entry.retryCount++;
        if (entry.retryCount > backoffMs.length) {
          entry.status = "failed";
          return entry;
        }
        // Simulate backoff wait (compressed)
        await new Promise((r) => setTimeout(r, simBackoffMs[entry.retryCount - 1]));
        continue;
      }
      // Success
      entry.status = "delivered";
      return entry;
    }
  }

  getDeliveries(): DeliveryEntry[] {
    return [...this.entries];
  }

  getDelivered(): DeliveryEntry[] {
    return this.entries.filter((e) => e.status === "delivered");
  }

  getFailed(): DeliveryEntry[] {
    return this.entries.filter((e) => e.status === "failed");
  }

  reset(): void {
    this.entries = [];
    this.failuresRemaining = this.failureCount;
  }
}
