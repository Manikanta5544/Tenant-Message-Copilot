"use client";
import { useSyncExternalStore } from "react";
import type { FeedState } from "./live-inbox";

let state: FeedState = "connecting";
const subs = new Set<() => void>();
export const setFeedState = (s: FeedState): void => { if (s === state) return; state = s; subs.forEach((f) => f()); };
/** The state of the live inbox connection, readable from any component (the footer shows it; the inbox owns it). */
export const useFeedState = (): FeedState => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => state, () => "connecting");
