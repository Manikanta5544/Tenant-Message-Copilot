import { beforeEach, describe, expect, it } from "vitest";
import { readTour, tourOnFirstVisit } from "@/app/lib/tour";

const store = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m }; };
describe("guided tour preference", () => {
  let s: ReturnType<typeof store>;
  beforeEach(() => { s = store(); });
  it("is on at the first visit and off at every later one", () => {
    expect(tourOnFirstVisit(s)).toBe(true);
    expect(tourOnFirstVisit(s)).toBe(false);
    expect(tourOnFirstVisit(s)).toBe(false);
  });
  it("keeps an explicit choice", () => {
    s.setItem("tmc.tour", "on");
    expect(tourOnFirstVisit(s)).toBe(true);
    expect(tourOnFirstVisit(s)).toBe(true);
    s.setItem("tmc.tour", "off");
    expect(tourOnFirstVisit(s)).toBe(false);
  });
  it("ignores unknown values", () => { s.setItem("tmc.tour", "maybe"); expect(readTour(s)).toBeNull(); });
  it("survives storage that throws or is missing", () => {
    const bad = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(tourOnFirstVisit(bad)).toBe(true);
    expect(tourOnFirstVisit(null)).toBe(true);
  });
});
