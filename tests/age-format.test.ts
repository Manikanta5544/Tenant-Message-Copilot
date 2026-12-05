import { afterEach, describe, expect, it, vi } from "vitest";
import { ago, agoShort } from "../app/lib/format";

afterEach(() => vi.useRealTimers());

describe("message age", () => {
  it("is relative inside a week", () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-05T10:00:00Z"));
    expect(ago("2026-12-05T08:00:00Z")).toBe("2 h ago");
    expect(agoShort("2026-12-03T10:00:00Z")).toBe("2d");
  });
  it("is the date it arrived after a week, never a growing number of days", () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-05T10:00:00Z"));
    expect(ago("2026-11-19T06:30:00Z")).toBe("19 Nov");
    expect(agoShort("2026-11-19T06:30:00Z")).toBe("19 Nov");
  });
});
