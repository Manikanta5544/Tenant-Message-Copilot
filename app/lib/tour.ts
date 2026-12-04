"use client";
import { useSyncExternalStore } from "react";

const KEY = "tmc.tour";
const listeners = new Set<() => void>();
let override: boolean | null = null;

/** The stored choice: "on" or "off". Absent means the first visit. */
export function readTour(storage: Pick<Storage, "getItem"> | null): "on" | "off" | null {
  try { const v = storage?.getItem(KEY); return v === "on" || v === "off" ? v : null; } catch { return null; }
}

/** First visit: the tour is on, and the visit itself switches it off for the next one. An explicit choice is kept as made. */
export function tourOnFirstVisit(storage: Pick<Storage, "getItem" | "setItem"> | null): boolean {
  const stored = readTour(storage);
  if (stored) return stored === "on";
  try { storage?.setItem(KEY, "off"); } catch { /* storage unavailable: the tour shows for this page load only */ }
  return true;
}

let initial: boolean | null = null;
function current(): boolean {
  if (override !== null) return override;
  if (initial === null) initial = tourOnFirstVisit(typeof window === "undefined" ? null : window.localStorage);
  return initial;
}

export function setTour(on: boolean) {
  override = on;
  try { window.localStorage.setItem(KEY, on ? "on" : "off"); } catch { /* kept for this page load */ }
  listeners.forEach((l) => l());
}

/** Server and first client render show the tour (the default for a first visit); the stored choice applies after hydration. */
export function useTour(): boolean {
  return useSyncExternalStore((cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; }, current, () => true);
}

/** Test hook: forget the in-memory state. */
export function resetTourForTest() { override = null; initial = null; }
