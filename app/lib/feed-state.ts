"use client";
import { useSyncExternalStore } from "react";
import type { FeedState } from "./live-inbox";

let state: FeedState = "connecting";
let holders = 0;
const subs = new Set<() => void>();
const notify = () => subs.forEach((f) => f());
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

export const setFeedState = (s: FeedState): void => { if (s === state) return; state = s; notify(); };
/** A page that holds the live inbox stream calls this while it does, and calls the returned function when it lets go. Pages that hold no stream have no state to show. */
export const holdFeed = (): (() => void) => {
  holders++; notify();
  return () => { holders--; if (holders === 0) state = "connecting"; notify(); };
};
/** The current state and whether a stream is held, for code outside React. */
export const feedSnapshot = (): { state: FeedState; held: boolean } => ({ state, held: holders > 0 });
/** The state of the live inbox connection, readable from any component (the footer shows it; the inbox owns it). */
export const useFeedState = (): FeedState => useSyncExternalStore(subscribe, () => state, () => "connecting");
/** Whether any mounted page holds a stream right now. */
export const useFeedHeld = (): boolean => useSyncExternalStore(subscribe, () => holders > 0, () => false);
