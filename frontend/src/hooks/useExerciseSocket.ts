import { useState, useRef, useCallback, useEffect } from "react";
import { ExerciseConfig } from "@/config/exercises";

export interface PoseLandmark {
  x: number;
  y: number;
  z: number;
  visibility?: number;
}

export interface RepData {
  pose_detected: boolean;
  view_mode: "side" | "front" | "angled" | null;
  position_ok: boolean;
  position_message: string | null;
  ready: boolean;
  stage: string;
  rep_count: number;
  good_reps: number;
  flawed_reps: number;
  target_reps: number | null;
  session_complete: boolean;
  rep_completed: boolean;
  rep_duration: number | null;
  rep_avg_speed: number | null;
  rep_classification: string | null;
  rep_form_quality: string | null;
  angle: number | null;
  smoothed_angle: number | null;
  left_elbow_angle: number | null;
  right_elbow_angle: number | null;
  angle_velocity: number | null;
  alignment_ok: boolean;
  alignment_issue: string | null;
  framing_ok: boolean;
  framing_message: string | null;
  feedback: string | null;
  low_visibility: boolean;
  elapsed_time: number;
  landmarks: PoseLandmark[];
  set_number?: number;
  target_sets?: number;
  exercise_complete?: boolean;
}

export interface HoldData {
  pose_detected: boolean;
  hold_state: "not_started" | "holding" | "broken";
  is_holding: boolean;
  hold_seconds: number;
  good_seconds: number;
  flawed_seconds: number;
  current_streak_seconds: number;
  best_streak_seconds: number;
  break_count: number;
  target_seconds: number | null;
  session_complete: boolean;
  target_reached: boolean;
  hold_quality: "good" | "needs_improvement" | null;
  calibrated: boolean;
  posture_ok: boolean;
  posture_issues: string[];
  posture_messages: string[];
  form_score: number | null;
  avg_form_score: number | null;
  active_side?: "left" | "right" | null;
  alignment_angle?: number | null;
  knee_angle?: number | null;
  framing_ok: boolean;
  framing_message: string | null;
  feedback: string | null;
  low_visibility: boolean;
  elapsed_time: number;
  landmarks: PoseLandmark[];
  set_number?: number;
  target_sets?: number;
  exercise_complete?: boolean;
}

export function useExerciseSocket(exercise: ExerciseConfig) {
  const [connected, setConnected] = useState(false);
  const [socketError, setSocketError] = useState<string | null>(null);
  const [data, setData] = useState<RepData | HoldData | null>(null);
  const [lastRep, setLastRep] = useState<{
    rep_form_quality: string | null;
    rep_classification: string | null;
    rep_duration: number | null;
    feedback: string | null;
  } | null>(null);

  const socketRef = useRef<WebSocket | null>(null);
  // Number of frames sent that the server has not answered yet. Allowing two
  // keeps the server busy while the previous reply is still travelling back,
  // which roughly doubles the pose update rate on real networks, yet never
  // lets a backlog (and therefore lag) build up.
  const framesInFlightRef = useRef(0);
  const frameSentAtRef = useRef(0);
  const dataExpiryRef = useRef<number | null>(null);

  const start = useCallback(
    (params: {
      targetReps?: number;
      targetSeconds?: number;
      targetSets?: number;
      setNumber?: number;
    }) => {
      // The uploaded FastAPI backend exposes the exercise sockets directly at
      // /ws/<exercise>. Prefer its original env var, then the user override,
      // then same-origin /ws routing for deployments that proxy the backend.
      const configuredBase =
        import.meta.env.VITE_WEBSOCKET_FASTAPI_URL ||
        import.meta.env.VITE_WS_BASE ||
        localStorage.getItem("WS_BASE_OVERRIDE") ||
        `${window.location.protocol === "https:" ? "wss" : "ws"}://${window.location.host}`;
      // The uploaded FastAPI project mounts exercise routes at /ws directly.
      // Strip an older artifact-only /api suffix if it was saved previously.
      const wsBase = configuredBase
        .replace(/\/api\/?$/, "")
        .replace(/\/+$/, "");

      // Build URL
      const searchParams = new URLSearchParams();
      if (params.targetSets)
        searchParams.set("target_sets", params.targetSets.toString());
      if (params.setNumber)
        searchParams.set("set_number", params.setNumber.toString());

      if (exercise.mode === "reps" && params.targetReps) {
        searchParams.set("target_reps", params.targetReps.toString());
      } else if (exercise.mode === "hold" && params.targetSeconds) {
        searchParams.set("target_seconds", params.targetSeconds.toString());
      }

      const wsUrl = `${wsBase}${exercise.wsRoute}${searchParams.toString() ? `?${searchParams.toString()}` : ""}`;
      console.log("Connecting to WS:", wsUrl);

      try {
        const ws = new WebSocket(wsUrl);
        socketRef.current = ws;

        ws.onopen = () => {
          console.log("WebSocket connected.");
          setConnected(true);
          setSocketError(null);
        };

        ws.onmessage = async (event) => {
          framesInFlightRef.current = Math.max(0, framesInFlightRef.current - 1);
          const sentAt = sentTimesRef.current.shift();
          if (sentAt !== undefined) {
            const rtt = performance.now() - sentAt;
            minRttRef.current = Math.min(minRttRef.current, rtt);
            avgRttRef.current = avgRttRef.current
              ? avgRttRef.current * 0.8 + rtt * 0.2
              : rtt;
          }
          try {
            // Text frames (the normal case) are parsed synchronously so the
            // pose is applied on the same tick it arrives.
            const payload =
              typeof event.data === "string"
                ? event.data
                : event.data instanceof Blob
                  ? await event.data.text()
                  : new TextDecoder().decode(event.data);
            const parsed = JSON.parse(payload);
            setData(parsed);
            if (dataExpiryRef.current !== null) {
              window.clearTimeout(dataExpiryRef.current);
            }
            dataExpiryRef.current = window.setTimeout(() => {
              setData(null);
              dataExpiryRef.current = null;
            }, 2500);

            if (exercise.mode === "reps" && parsed.rep_completed) {
              setLastRep({
                rep_form_quality: parsed.rep_form_quality,
                rep_classification: parsed.rep_classification,
                rep_duration: parsed.rep_duration,
                feedback: parsed.feedback,
              });
            }
          } catch (e) {
            console.error("Failed to parse socket message", e);
          }
        };

        ws.onerror = (error) => {
          console.error("WebSocket error:", error);
          setSocketError("Connection error.");
        };

        ws.onclose = () => {
          console.log("WebSocket closed.");
          setConnected(false);
          framesInFlightRef.current = 0;
          sentTimesRef.current = [];
          if (dataExpiryRef.current !== null) {
            window.clearTimeout(dataExpiryRef.current);
            dataExpiryRef.current = null;
          }
          setData(null);
        };
      } catch (e: any) {
        setSocketError(e.message || "Failed to establish connection.");
      }
    },
    [exercise.mode, exercise.wsRoute],
  );

  const stop = useCallback(() => {
    if (socketRef.current) {
      socketRef.current.close();
      socketRef.current = null;
    }
    setConnected(false);
    framesInFlightRef.current = 0;
    sentTimesRef.current = [];
    if (dataExpiryRef.current !== null) {
      window.clearTimeout(dataExpiryRef.current);
      dataExpiryRef.current = null;
    }
    setData(null);
  }, []);

  // Round-trip tracking. Two frames in flight helps when the network is the
  // slow part, but when the SERVER is the bottleneck the second frame only
  // sits in its queue and adds a whole frame of delay. So: if replies get
  // much slower than the best we've seen, drop to one frame in flight.
  const MAX_FRAMES_IN_FLIGHT = 2;
  const sentTimesRef = useRef<number[]>([]);
  const minRttRef = useRef<number>(Infinity);
  const avgRttRef = useRef<number>(0);

  // True when a new frame may be captured and sent right now. Callers check
  // this BEFORE capturing, so no JPEG is encoded just to be thrown away.
  const canSendFrame = useCallback(() => {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    // Watchdog: if replies stop arriving, don't stay blocked forever.
    if (
      framesInFlightRef.current > 0 &&
      performance.now() - frameSentAtRef.current > 3000
    ) {
      framesInFlightRef.current = 0;
      sentTimesRef.current = [];
    }
    return (
      framesInFlightRef.current <
        (avgRttRef.current > minRttRef.current * 1.6 + 30
          ? 1
          : MAX_FRAMES_IN_FLIGHT) &&
      socket.bufferedAmount === 0
    );
  }, []);

  const sendFrame = useCallback(
    (base64: string) => {
      const socket = socketRef.current;
      if (!socket || socket.readyState !== WebSocket.OPEN) return;
      // Drop (never queue) a frame when the server is already busy; a stale
      // frame would only make the landmarks lag behind the body.
      if (!canSendFrame()) return;
      framesInFlightRef.current += 1;
      frameSentAtRef.current = performance.now();
      sentTimesRef.current.push(frameSentAtRef.current);
      socket.send(base64);
    },
    [canSendFrame],
  );

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      stop();
    };
  }, [stop]);

  return {
    connected,
    socketError,
    data,
    lastRep,
    start,
    stop,
    sendFrame,
    canSendFrame,
  };
}
