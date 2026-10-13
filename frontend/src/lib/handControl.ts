import { useSyncExternalStore } from "react";
import {
  DEFAULT_SPEED_LEVEL,
  clampSpeedLevel,
} from "@/lib/handGestures";

/**
 * Shared state for hand control:
 *  - the on/off preference (persisted; defaults ON when VITE_MIRROR_MODE=1,
 *    so a mirror kiosk boots straight into hand control)
 *  - the cursor speed ("DPI") level, 1-5 (persisted)
 *  - an optional "palm handler" the current page can register, so a held
 *    open palm does something (the session page uses it for pause/resume)
 */

const KEY = "gesture_control_enabled";
const listeners = new Set<() => void>();

function read(): boolean {
  try {
    const v = window.localStorage.getItem(KEY);
    if (v !== null) return v === "1";
  } catch {
    /* storage blocked - fall through to default */
  }
  return import.meta.env.VITE_MIRROR_MODE === "1";
}

export function setHandControlEnabled(on: boolean) {
  try {
    window.localStorage.setItem(KEY, on ? "1" : "0");
  } catch {
    /* ignore */
  }
  listeners.forEach((l) => l());
}

export function useHandControlEnabled(): boolean {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    read,
    () => false,
  );
}

export interface PalmHandler {
  /** Called once when the palm has been held steady long enough. */
  fire: () => void;
  /** Text under the progress ring, e.g. "Pausing…". */
  label: string;
}

let palmHandler: PalmHandler | null = null;
export const setPalmHandler = (h: PalmHandler | null) => {
  palmHandler = h;
};
export const getPalmHandler = () => palmHandler;

// ── Cursor speed ("DPI") ────────────────────────────────────────────────────
// Level 1-5, see SPEED_LEVELS in handGestures.ts. Also scales scroll speed so
// one setting controls how much hand movement the whole feature needs.
const SPEED_KEY = "gesture_speed_level";
const speedListeners = new Set<() => void>();

export function getHandSpeedLevel(): number {
  try {
    const v = window.localStorage.getItem(SPEED_KEY);
    if (v !== null) return clampSpeedLevel(Number(v));
  } catch {
    /* storage blocked - fall through to default */
  }
  return DEFAULT_SPEED_LEVEL;
}

export function setHandSpeedLevel(level: number) {
  try {
    window.localStorage.setItem(SPEED_KEY, String(clampSpeedLevel(level)));
  } catch {
    /* ignore */
  }
  speedListeners.forEach((l) => l());
}

export function useHandSpeedLevel(): number {
  return useSyncExternalStore(
    (cb) => {
      speedListeners.add(cb);
      return () => speedListeners.delete(cb);
    },
    getHandSpeedLevel,
    () => DEFAULT_SPEED_LEVEL,
  );
}
