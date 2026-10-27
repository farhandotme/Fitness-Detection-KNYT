import { useEffect, useRef, useState } from "react";

/**
 * Display-stability helpers.
 *
 * The detection backend streams ~10-20 updates a second and many fields
 * (coach text, cues, zone, angles) can change on every frame. Rendering them
 * raw makes text swap faster than anyone can read it. These hooks only change
 * what is DRAWN; the underlying data and rep counting are untouched.
 */

/**
 * Holds a value on screen for at least `holdMs` before switching to a new one.
 * Values with the same key update immediately (so live numbers stay live);
 * only a change of key (e.g. a different message) is delayed.
 */
export function useHeldValue<T>(
  value: T,
  holdMs: number,
  options: { keyOf?: (v: T) => string; urgent?: (v: T) => boolean } = {},
): T {
  const { keyOf = (v: T) => String(v), urgent } = options;
  const [shown, setShown] = useState<T>(value);
  const shownKey = useRef(keyOf(value));
  const shownAt = useRef(performance.now());
  const latest = useRef(value);
  const timer = useRef<number | null>(null);
  latest.current = value;

  useEffect(() => {
    const commit = (next: T) => {
      shownKey.current = keyOf(next);
      shownAt.current = performance.now();
      setShown(next);
    };
    const clearTimer = () => {
      if (timer.current !== null) {
        window.clearTimeout(timer.current);
        timer.current = null;
      }
    };

    if (keyOf(value) === shownKey.current) {
      clearTimer();
      setShown(value);
      return;
    }
    const waited = performance.now() - shownAt.current;
    if ((urgent && urgent(value)) || waited >= holdMs) {
      clearTimer();
      commit(value);
      return;
    }
    if (timer.current === null) {
      timer.current = window.setTimeout(() => {
        timer.current = null;
        commit(latest.current);
      }, holdMs - waited);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, holdMs]);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  return shown;
}

/** Re-renders a rapidly changing value at most once every `ms` (leading + trailing). */
export function useThrottledValue<T>(value: T, ms: number): T {
  const [shown, setShown] = useState<T>(value);
  const lastAt = useRef(0);
  const timer = useRef<number | null>(null);
  const latest = useRef(value);
  latest.current = value;

  useEffect(() => {
    const now = performance.now();
    const wait = ms - (now - lastAt.current);
    if (wait <= 0) {
      lastAt.current = now;
      setShown(value);
    } else if (timer.current === null) {
      timer.current = window.setTimeout(() => {
        timer.current = null;
        lastAt.current = performance.now();
        setShown(latest.current);
      }, wait);
    }
  }, [value, ms]);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  return shown;
}
