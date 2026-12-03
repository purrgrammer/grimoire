import { describe, it, expect } from "vitest";
import {
  LIVE_RECONNECT,
  RECONNECT_BASE_MS,
  RECONNECT_MAX_MS,
  reconnectDelay,
} from "./relay-reconnect";

describe("reconnectDelay", () => {
  const mid = () => 0.5; // no jitter

  it("starts at the base delay and grows with each failure", () => {
    expect(reconnectDelay(0, mid)).toBe(RECONNECT_BASE_MS);
    expect(reconnectDelay(1, mid)).toBe(1_500);
    expect(reconnectDelay(4, mid)).toBeGreaterThan(reconnectDelay(3, mid));
  });

  it("is capped, so a relay that stays down is not redialled faster or forgotten", () => {
    expect(reconnectDelay(50, mid)).toBe(RECONNECT_MAX_MS);
    expect(reconnectDelay(500, mid)).toBe(RECONNECT_MAX_MS);
  });

  it("jitters within ±20%", () => {
    expect(reconnectDelay(0, () => 0)).toBe(800);
    expect(reconnectDelay(0, () => 1)).toBe(1_200);
  });

  it("bounds the dials to a relay that never comes back", () => {
    // Worst case with no wake signal: how many dials in the first hour?
    let elapsed = 0;
    let dials = 0;
    while (elapsed < 3_600_000) {
      elapsed += reconnectDelay(dials, mid);
      dials++;
    }
    expect(dials).toBeLessThan(30);
  });
});

describe("LIVE_RECONNECT", () => {
  it("never gives up, and is not the delay-less loop a bare count expands to", () => {
    expect(LIVE_RECONNECT.count).toBe(Infinity);
    expect(typeof LIVE_RECONNECT.delay).toBe("function");
  });
});
