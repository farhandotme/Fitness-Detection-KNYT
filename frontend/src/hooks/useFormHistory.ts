import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "@/utils/formZone";

/**
 * Collects one entry per finished (or rejected) rep for the current set.
 * Keyed on the backend's event sequence number so a dropped/merged frame can
 * never lose or duplicate a rep. Resets when the set changes.
 */
export function useFormHistory(event: FormEvent | null | undefined, resetKey: number) {
  const [events, setEvents] = useState<FormEvent[]>([]);
  const lastSeq = useRef(0);

  useEffect(() => {
    setEvents([]);
    lastSeq.current = 0;
  }, [resetKey]);

  useEffect(() => {
    if (!event || event.seq === lastSeq.current) return;
    lastSeq.current = event.seq;
    setEvents((current) => [...current, event].slice(-40));
  }, [event?.seq]); // eslint-disable-line react-hooks/exhaustive-deps

  return events;
}
