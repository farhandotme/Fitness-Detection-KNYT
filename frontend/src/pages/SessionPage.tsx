import React, { useEffect, useMemo, useState, useRef, useCallback } from "react";
import { useRoute, useLocation, useSearch, Link } from "wouter";
import { getExerciseById } from "@/config/exercises";
import {
  buildSessionLoads,
  describeLoad,
  equipmentSummary,
  loadQuery,
  primaryLoad,
  readWeightUnit,
  resolveLoadout,
  type WeightUnit,
} from "@/config/equipment";
import { useCamera } from "@/hooks/useCamera";
import { useExerciseSocket } from "@/hooks/useExerciseSocket";
import { usePracticeVoice, speakReadinessVerdict } from "@/hooks/usePracticeVoice";
import { computeReadinessVerdict } from "@/utils/readinessVerdict";
import { voiceCoach } from "@/lib/voiceCoach";
import { CameraPreview } from "@/components/CameraPreview";
import { setPalmHandler } from "@/lib/handControl";
import { RepPanel } from "@/components/RepPanel";
import { FormZoneOverlay } from "@/components/FormZoneOverlay";
import { FormCoachPanel } from "@/components/FormCoachPanel";
import { useFormHistory } from "@/hooks/useFormHistory";
import { getFormView } from "@/utils/formZone";
import { HoldPanel } from "@/components/HoldPanel";
import { LiveAngleChart, SessionAnalytics, toTelemetrySample, type TelemetrySample, type SessionSummary } from "@/components/SessionAnalytics";
import { formatTime } from "@/utils/formatTime";
import { getPrimaryAngle } from "@/utils/angleTelemetry";
import { useWorkoutRecorder, type WorkoutRecording } from "@/hooks/useWorkoutRecorder";
import { WorkoutReport } from "@/components/WorkoutReport";
import {
  X,
  Play,
  Pause,
  CheckCircle2,
  Activity,
  Camera,
  ShieldCheck,
  Eye,
  EyeOff,
  Gauge,
  Volume2,
  VolumeX,
  Swords,
  RotateCcw,
  Maximize2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { motion, AnimatePresence } from "framer-motion";

function readSessionNumber(value: string | null, fallback: number, allowZero = false) {
  if (value === null) return fallback;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= (allowZero ? 0 : 1) ? parsed : fallback;
}

export function SessionPage() {
  const [match, params] = useRoute("/exercise/:id/session");
  const [, setLocation] = useLocation();
  const searchString = useSearch();
  const searchParams = new URLSearchParams(searchString);

  const targetStr = searchParams.get("target");
  const setsStr = searchParams.get("sets");
  const restStr = searchParams.get("rest");
  // Present only when practice was opened from an event's join page (see
  // EventJoinPage's "Practice this move" button) - lets this screen offer
  // "Enter the Arena" straight back into that event once practice ends,
  // instead of just dropping the player at the home dashboard.
  const fromEvent = searchParams.get("fromEvent");

  const id = params?.id;
  const exercise = id ? getExerciseById(id) : undefined;
  const defaultExercise = exercise || getExerciseById("pushup")!;

  const target = readSessionNumber(targetStr, exercise?.defaultTarget || 10);
  const targetSets = readSessionNumber(setsStr, exercise?.defaultSets || 3);
  const restSeconds = readSessionNumber(restStr, exercise?.defaultRestSeconds || 45, true);

  // Equipment weight chosen on the setup screen (URL) - falls back to the last
  // weight used for this exercise, then to a sensible default, so refreshes and
  // older links keep working.
  const loadParam = searchParams.get("load");
  const [weightUnit] = useState<WeightUnit>(() => readWeightUnit());
  const loadout = useMemo(() => resolveLoadout(defaultExercise.id, loadParam), [defaultExercise.id, loadParam]);
  const sessionLoads = useMemo(() => buildSessionLoads(defaultExercise.id, loadout), [defaultExercise.id, loadout]);
  const equipmentLines = useMemo(() => equipmentSummary(defaultExercise.id, loadout, weightUnit), [defaultExercise.id, loadout, weightUnit]);
  const headerLoad = primaryLoad(sessionLoads);

  const [currentSet, setCurrentSet] = useState(1);
  const [isResting, setIsResting] = useState(false);
  const [restTimeLeft, setRestTimeLeft] = useState(0);
  const [isSessionComplete, setIsSessionComplete] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [countdown, setCountdown] = useState<number | null>(3);
  const [sessionStarted, setSessionStarted] = useState(false);
  const [landmarksVisible, setLandmarksVisible] = useState(false);
  const [voiceEnabled, setVoiceEnabled] = useState<boolean>(() => {
    if (typeof window === "undefined") return true;
    return window.localStorage.getItem("voice_coach_enabled") !== "0";
  });
  // Captured the instant exercise_complete fires, since the live `data`
  // stream is cleared a couple seconds later (see useExerciseSocket's
  // dataExpiryRef) - the completion screen needs a stable snapshot to
  // compute the readiness verdict from.
  const [finalStats, setFinalStats] = useState<{ good: number | null; flawed: number | null } | null>(null);
  const [analyticsOpen, setAnalyticsOpen] = useState(false);
  const recorder = useWorkoutRecorder(defaultExercise.mode);
  const [report, setReport] = useState<{
    recording: WorkoutRecording;
    completedAt: number;
    sessionSeconds: number;
  } | null>(null);
  const [samples, setSamples] = useState<TelemetrySample[]>([]);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const sessionStartedAtRef = useRef<number | null>(null);
  const [previousSummary, setPreviousSummary] = useState<SessionSummary | null>(null);
  const [historySummaries, setHistorySummaries] = useState<SessionSummary[]>([]);

  const {
    videoRef,
    canvasRef,
    permission,
    startCamera,
    stopCamera,
    captureFrame,
  } = useCamera(defaultExercise.cameraMirror ?? true);
  const { connected, socketError, data, lastRep, start, stop, sendFrame, canSendFrame } =
    useExerciseSocket(defaultExercise);
  // Green / yellow / red live form guide (emitted by detectors that support it).
  const formView = data ? getFormView(data) : null;
  const formEvents = useFormHistory(formView?.event, currentSet);
  // Keep showing the last known panel data when a frame is briefly missing
  // (the socket hook clears `data` after 2.5 s of silence). Swapping the whole
  // panel for a "connecting" placeholder and back made the layout jump.
  const lastPanelDataRef = useRef<typeof data>(null);
  if (data) lastPanelDataRef.current = data;
  const lastFormViewRef = useRef<ReturnType<typeof getFormView>>(null);
  if (formView) lastFormViewRef.current = formView;
  const shownFormView = formView ?? lastFormViewRef.current;

  useEffect(() => {
    if (!data) return;
    recorder.ingest(data, currentSet, target);
    const sample = toTelemetrySample(data);
    if (sample) setSamples((current) => [...current, sample].filter((point) => Date.now() - point.at <= 90_000).slice(-450));
  }, [data]);

  useEffect(() => {
    if (!sessionStarted || countdown !== 0) return;
    const timer = window.setInterval(() => {
      if (sessionStartedAtRef.current !== null) setElapsedSeconds(Math.floor((Date.now() - sessionStartedAtRef.current) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [sessionStarted, countdown]);

  useEffect(() => {
    if (!analyticsOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setAnalyticsOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [analyticsOpen]);

  useEffect(() => {
    try {
      const stored = JSON.parse(window.localStorage.getItem("knyt_completed_sessions") || "[]");
      if (!Array.isArray(stored)) return;
      const history = stored
        .filter((item): item is SessionSummary => item?.exerciseId === defaultExercise.id && typeof item.completedAt === "number")
        .sort((a, b) => a.completedAt - b.completedAt);
      setHistorySummaries(history);
      setPreviousSummary(history.at(-1) ?? null);
    } catch {
      setPreviousSummary(null);
    }
  }, [defaultExercise.id]);

  // Use refs for values that need to be read inside intervals without stale closures
  const isPausedRef = useRef(isPaused);
  const isRestingRef = useRef(isResting);
  isPausedRef.current = isPaused;
  isRestingRef.current = isResting;

  const frameIntervalRef = useRef<number | null>(null);

  const startSendingFrames = useCallback(() => {
    if (frameIntervalRef.current) return;
    frameIntervalRef.current = window.setInterval(() => {
      if (!isPausedRef.current && !isRestingRef.current && canSendFrame()) {
        const frame = captureFrame();
        if (frame) sendFrame(frame);
      }
    }, 20); // cheap poll: a frame goes out the moment the server has a free slot
  }, [captureFrame, sendFrame, canSendFrame]);

  const stopSendingFrames = useCallback(() => {
    if (frameIntervalRef.current) {
      window.clearInterval(frameIntervalRef.current);
      frameIntervalRef.current = null;
    }
  }, []);

  // The page owns teardown, but intentionally does not start hardware on mount.
  useEffect(() => {
    return () => {
      stop();
      stopSendingFrames();
      stopCamera();
    };
  }, [stop, stopCamera, stopSendingFrames]);

  useEffect(() => {
    if (!sessionStarted || countdown === null) return;
    if (countdown === 0) {
      let cancelled = false;
      startCamera().then((ready) => {
        if (cancelled || !ready) return;
        start({
          targetSets,
          setNumber: 1,
          ...(defaultExercise.mode === "reps"
            ? { targetReps: target }
            : { targetSeconds: target }),
        });
      });
      return () => {
        cancelled = true;
      };
    }
    const timer = window.setTimeout(
      () => setCountdown((value) => (value === null ? null : value - 1)),
      900,
    );
    return () => window.clearTimeout(timer);
  }, [
    sessionStarted,
    countdown,
    startCamera,
    start,
    targetSets,
    target,
    defaultExercise.mode,
  ]);

  // Send frames when connected + camera ready
  useEffect(() => {
    if (connected && permission === "granted") {
      startSendingFrames();
    } else {
      stopSendingFrames();
    }
    return stopSendingFrames;
  }, [connected, permission, startSendingFrames, stopSendingFrames]);

  // Handle set/exercise completion from server
  useEffect(() => {
    if (!data) return;
    if (data.exercise_complete) {
      // Snapshot the good/flawed counts right now - `data` gets cleared a
      // couple seconds after the last message, well before this completion
      // screen would otherwise get a chance to read it.
      const good = "good_reps" in data ? (data as any).good_reps : (data as any).good_seconds;
      const flawed = "flawed_reps" in data ? (data as any).flawed_reps : (data as any).flawed_seconds;
      const total = "rep_count" in data ? (data as any).rep_count : (data as any).hold_seconds;
      const elapsed = Number.isFinite(data.elapsed_time) ? data.elapsed_time : (sessionStartedAtRef.current === null ? null : Math.floor((Date.now() - sessionStartedAtRef.current) / 1000));
      const summary: SessionSummary = {
        exerciseId: defaultExercise.id,
        completedAt: Date.now(),
        mode: defaultExercise.mode,
        good: typeof good === "number" && Number.isFinite(good) ? good : null,
        flawed: typeof flawed === "number" && Number.isFinite(flawed) ? flawed : null,
        total: typeof total === "number" && Number.isFinite(total) ? total : null,
        elapsed: typeof elapsed === "number" && Number.isFinite(elapsed) ? elapsed : null,
        ...(sessionLoads.length ? { loads: sessionLoads } : {}),
      };
      setFinalStats({ good: summary.good, flawed: summary.flawed });
      setReport({
        recording: recorder.build(),
        completedAt: summary.completedAt,
        sessionSeconds:
          sessionStartedAtRef.current === null
            ? 0
            : Math.max(0, Math.round((Date.now() - sessionStartedAtRef.current) / 1000)),
      });
      try {
        const existing = JSON.parse(window.localStorage.getItem("knyt_completed_sessions") || "[]");
        const summaries = Array.isArray(existing) ? existing.filter((item) => item && item.exerciseId && typeof item.completedAt === "number") : [];
        const exerciseHistory = summaries
          .filter((item: SessionSummary) => item.exerciseId === summary.exerciseId)
          .sort((a: SessionSummary, b: SessionSummary) => a.completedAt - b.completedAt);
        setPreviousSummary(exerciseHistory.at(-1) ?? null);
        setHistorySummaries([...exerciseHistory, summary]);
        window.localStorage.setItem("knyt_completed_sessions", JSON.stringify([...summaries, summary].slice(-50)));
      } catch {
        // Storage may be disabled; completion still works without history.
      }
      setIsSessionComplete(true);
      stop();
      stopCamera();
      stopSendingFrames();
      return;
    }
    if (data.session_complete && !isRestingRef.current) {
      stop();
      stopSendingFrames();
      setIsResting(true);
      setRestTimeLeft(restSeconds);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.session_complete, data?.exercise_complete, stopCamera]);

  // Practice-only spoken coaching: setup tip + live form/position guidance.
  // Never active in the arena - see hooks/useVoiceCoach.ts for that.
  // Shares the same mute preference/localStorage key as the arena's voice
  // coach (CompetitionPlayPage) since it's the same underlying engine.
  useEffect(() => {
    if (typeof window !== "undefined") {
      window.localStorage.setItem("voice_coach_enabled", voiceEnabled ? "1" : "0");
    }
    voiceCoach.setEnabled(voiceEnabled);
  }, [voiceEnabled]);

  usePracticeVoice(
    defaultExercise,
    sessionStarted,
    sessionStarted && countdown === 0,
    isPaused || isResting,
    data,
    voiceEnabled,
  );

  // Speaks the readiness verdict once, right as the completion screen appears.
  const verdictSpokenRef = useRef(false);
  useEffect(() => {
    if (!isSessionComplete || !finalStats || verdictSpokenRef.current) return;
    verdictSpokenRef.current = true;
    if (finalStats.good === null || finalStats.flawed === null) return;
    const verdict = computeReadinessVerdict(finalStats.good, finalStats.flawed);
    speakReadinessVerdict(verdict, voiceEnabled);
  }, [isSessionComplete, finalStats, voiceEnabled]);

  // Rest countdown
  useEffect(() => {
    if (!isResting || restTimeLeft <= 0) return;
    const timer = setInterval(() => {
      setRestTimeLeft((prev) => {
        if (prev <= 1) {
          setIsResting(false);
          const nextSet = currentSet + 1;
          setCurrentSet(nextSet);
          start({
            targetSets,
            setNumber: nextSet,
            ...(defaultExercise.mode === "reps"
              ? { targetReps: target }
              : { targetSeconds: target }),
          });
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isResting]);

  const handleQuit = () => {
    stop();
    stopCamera();
    stopSendingFrames();
    voiceCoach.cancelAll();
    setLocation(fromEvent ? `/events/${fromEvent}` : `/exercise/${defaultExercise.id}`);
  };

  const finishToHome = () => {
    stop();
    stopCamera();
    stopSendingFrames();
    voiceCoach.cancelAll();
    setLocation(fromEvent ? `/events/${fromEvent}` : "/");
  };

  const practiceAgain = () => {
    voiceCoach.cancelAll();
    setLocation(
      `/exercise/${defaultExercise.id}/session?target=${target}&sets=${targetSets}&rest=${restSeconds}${loadQuery(defaultExercise.id, loadout)}${fromEvent ? `&fromEvent=${fromEvent}` : ""}`,
    );
    // Full reload of session state - simplest correct way to restart every
    // ref/effect below rather than trying to hand-reset a dozen pieces of
    // state that assume a fresh mount.
    window.location.reload();
  };

  const togglePause = () => setIsPaused((p) => !p);

  // Hand control: a held open palm pauses / resumes while a set is running.
  // Not offered during the countdown, rest timer or completion screen.
  useEffect(() => {
    if (!sessionStarted || countdown !== 0 || isResting || isSessionComplete) {
      setPalmHandler(null);
      return;
    }
    setPalmHandler({
      fire: () => setIsPaused((p) => !p),
      label: isPaused ? "Resuming…" : "Pausing…",
    });
    return () => setPalmHandler(null);
  }, [sessionStarted, countdown, isResting, isSessionComplete, isPaused]);

  const beginSession = () => {
    sessionStartedAtRef.current = Date.now();
    setSessionStarted(true);
    setCountdown(3);
  };

  if (!match || !exercise) {
    return (
      <div className="p-8 text-center text-red-400">Session not found.</div>
    );
  }

  // ── Completion Screen ────────────────────────────────────────────────────────
  if (isSessionComplete) {
    const verdict = finalStats && finalStats.good !== null && finalStats.flawed !== null ? computeReadinessVerdict(finalStats.good, finalStats.flawed) : null;
    const recording: WorkoutRecording = report?.recording ?? recorder.build();
    return (
      <WorkoutReport
        exercise={exercise}
        recording={recording}
        verdict={verdict}
        targetSets={targetSets}
        target={target}
        completedAt={report?.completedAt ?? Date.now()}
        sessionSeconds={report?.sessionSeconds ?? 0}
        previous={previousSummary}
        history={historySummaries}
        loads={sessionLoads}
        weightUnit={weightUnit}
        fromEvent={fromEvent}
        onPracticeAgain={practiceAgain}
        onEnterArena={fromEvent ? () => setLocation(`/events/${fromEvent}/rooms`) : undefined}
        onFinish={finishToHome}
      />
    );
  }

  // ── Live Session ─────────────────────────────────────────────────────────────
  const repData = data && exercise.mode === "reps" ? (data as any) : null;
  const holdData = data && exercise.mode === "hold" ? (data as any) : null;
  // The uploaded backend owns detection and visibility decisions. The
  // frontend only guards against malformed coordinates before drawing.
  // The uploaded backend owns pose detection and framing decisions. The
  // frontend only renders the landmarks it returns.
  const poseDetected = Boolean(data?.pose_detected);
  const poseLandmarks = poseDetected ? (data?.landmarks ?? []) : [];
  const primaryAngle = getPrimaryAngle(data);
  const panelData =
    data && !poseDetected
      ? { ...data, pose_detected: false, landmarks: [] }
      : data;
  const visibleLandmarkCount = landmarksVisible
    ? poseLandmarks.filter((point) =>
        Number.isFinite(point.x) &&
        Number.isFinite(point.y) &&
        (point.visibility === undefined || point.visibility >= 0.3),
      ).length
    : 0;
  const landmarksWithVisibility = poseLandmarks.filter(
    (point) => typeof point.visibility === "number" && Number.isFinite(point.visibility),
  );
  const averageVisibility =
    landmarksWithVisibility.length > 0
      ? Math.round(
          (landmarksWithVisibility.reduce(
            (sum, point) => sum + point.visibility!,
            0,
          ) /
            landmarksWithVisibility.length) *
            100,
        )
      : null;
  const poseStatus = !data
    ? "Waiting"
    : poseDetected
      ? "Detected"
      : "Not found";
  const frameStatus = !data
    ? "Waiting"
    : data.framing_ok
      ? "Good"
      : "Adjust view";
  const movementStage = poseDetected
    ? repData?.stage || holdData?.hold_state?.replace(/_/g, " ") || "Waiting"
    : "Waiting";

  return (
    <div data-testid="live-session" className={cn("min-h-dvh max-h-dvh bg-[#10151d] text-foreground flex flex-col overflow-hidden", analyticsOpen && "fixed inset-0 z-[100] max-h-none")}>
      {/* ── Top Bar ─────────────────────────────────────────────────── */}
      <header className="session-header flex items-center gap-3 px-4 py-3 border-b border-white/[.08] shrink-0 bg-[#151c25]/95 backdrop-blur-xl">
        <button
          onClick={handleQuit}
          data-gesture-target
          data-gesture-dwell="2000"
          data-testid="button-exit-session"
          className="session-header-exit flex items-center gap-1.5 text-slate-400 hover:text-white text-xs font-bold tracking-widest uppercase transition-colors"
        >
          <X className="w-4 h-4" />
          Exit
        </button>

        <div className="session-header-divider h-4 w-px bg-white/10" />

        <div className="session-header-title min-w-0 flex-1">
          <h1 data-testid="text-session-exercise" className="truncate text-sm font-black uppercase tracking-widest text-foreground">{exercise.name}</h1>
          <div className="mt-1 flex items-center gap-2 text-[9px] font-bold uppercase tracking-[.14em] text-slate-500">
            <span className={cn("h-1.5 w-1.5 rounded-full", connected ? "bg-primary" : socketError ? "bg-red-400" : "bg-slate-600")}/>
            <span data-testid="status-session-connection">{isResting ? "Rest period" : isPaused ? "Paused" : sessionStarted && countdown !== 0 ? "Starting soon" : connected ? "Coach connected" : socketError ? "Connection issue" : sessionStarted ? "Connecting" : "Coach standing by"}</span>
            <span className="text-white/15">/</span><span data-testid="status-pose-tracking">{data?.pose_detected ? "Tracking" : data ? "Pose not detected" : "Awaiting pose"}</span>
            {headerLoad && headerLoad.kg > 0 && (
              <>
                <span className="text-white/15">/</span>
                <span data-testid="status-session-load" className="text-primary">{describeLoad(headerLoad, weightUnit)}</span>
              </>
            )}
            <span className="ml-1 text-white/15 sm:hidden">·</span>
            <span data-testid="status-session-progress-mobile" className="sm:hidden">
              Set {Math.min(currentSet, targetSets)}/{targetSets} · {exercise.mode === "reps"
                ? `${repData?.rep_count ?? 0}/${target} reps`
                : `${formatTime(holdData?.hold_seconds ?? 0)}/${formatTime(target)}`}
            </span>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setVoiceEnabled((v) => !v)}
          aria-pressed={voiceEnabled}
          aria-label={`Voice coach ${voiceEnabled ? "on" : "off"}`}
          data-gesture-target
          data-testid="button-toggle-voice-coach"
          className={cn(
            "session-header-voice",
            "flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[10px] font-bold uppercase tracking-widest transition-all",
            voiceEnabled
              ? "border-primary/35 bg-primary/10 text-primary"
              : "border-white/15 bg-white/5 text-slate-400 hover:border-primary/30 hover:text-primary",
          )}
        >
          {voiceEnabled ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
          Coach {voiceEnabled ? "on" : "off"}
        </button>

        <div data-testid="status-session-progress" className="session-header-progress hidden items-center gap-2 text-xs sm:flex">
          <span className="text-slate-500">Set</span>
          <span className="font-black text-white font-mono">
            {Math.min(currentSet, targetSets)}/{targetSets}
          </span>
          <span className="mx-1 text-white/20">·</span>
          {repData && (
            <span className="font-mono text-slate-500">
              {repData.rep_count}/{target} reps
            </span>
          )}
          {holdData && (
            <span className="font-mono text-slate-500">
              {formatTime(holdData.hold_seconds)}/{formatTime(target)}
            </span>
          )}
        </div>

        <div data-testid="text-session-elapsed" className="session-header-time hidden min-w-[64px] text-right font-mono text-xs font-bold tabular-nums text-slate-300 md:block">
          {formatTime(Number.isFinite(data?.elapsed_time) ? data!.elapsed_time : elapsedSeconds)}
        </div>
        <button
          type="button"
          onClick={() => setAnalyticsOpen(true)}
          aria-label="Open fullscreen analytics"
          data-testid="button-open-analytics"
          disabled={!sessionStarted}
          className="session-header-analytics flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[.04] px-2.5 py-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-300 transition hover:bg-white/[.08] disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Maximize2 className="h-3.5 w-3.5" /><span className="hidden sm:inline">Fullscreen Analytics</span>
        </button>

        <button
          onClick={handleQuit}
          data-gesture-target
          data-gesture-dwell="2000"
          data-testid="button-end-session"
          aria-label="End session"
          className="session-header-end bg-red-500/10 border border-red-500/30 text-red-400 text-xs font-bold uppercase tracking-widest px-3 py-1.5 rounded-lg hover:bg-red-500/20 transition-colors"
        >
          <span className="hidden sm:inline">End Session</span>
          <span className="sm:hidden">End</span>
        </button>
      </header>

      {/* ── Set Progress Bar ─────────────────────────────────────────── */}
      <div className="flex gap-1 px-4 py-2 shrink-0 border-b border-white/[.08] bg-[#151c25]">
        {Array.from({ length: targetSets }, (_, i) => i + 1).map((s) => (
          <div
            key={s}
            className={cn(
              "flex-1 h-1 rounded-full transition-all duration-500",
              s < currentSet
                ? "bg-primary"
                : s === currentSet
                  ? "bg-primary/45 animate-pulse"
                  : "bg-white/10",
            )}
          />
        ))}
      </div>

      {/* ── Main Body ───────────────────────────────────────────────── */}
      <div className="flex-1 flex flex-col lg:flex-row overflow-hidden min-h-0">
        {/* LEFT: Camera */}
        <div className="w-full lg:w-[56%] flex flex-col min-h-0 overflow-y-auto bg-[#10151d] p-3 gap-3">
          <div className="relative w-full aspect-video shrink-0 overflow-hidden rounded-[1.35rem] border border-white/10 bg-[#11110f] shadow-2xl shadow-black/30">
            <CameraPreview
              videoRef={videoRef}
              canvasRef={canvasRef}
              permission={permission}
              mirror={exercise.cameraMirror}
              landmarks={poseLandmarks}
              landmarksVisible={landmarksVisible}
              poseDetected={poseDetected}
              angleAnnotation={primaryAngle}
              className="rounded-[1.35rem]"
            />

            {shownFormView && countdown === 0 && !isPaused && !isResting && (
              <FormZoneOverlay view={shownFormView} className="rounded-[1.35rem]" />
            )}

            <AnimatePresence>
              {countdown !== null && sessionStarted && countdown > 0 && (
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  className="absolute inset-0 z-40 flex flex-col items-center justify-center bg-[#171714]/96 text-[#f2f5ed]"
                >
                  <p className="relative z-10 text-xs font-bold uppercase tracking-[.28em] text-accent mb-5">
                    Get into position
                  </p>
                  <motion.div
                    key={countdown}
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -8 }}
                    transition={{ duration: 0.25, ease: "easeOut" }}
                    className="relative z-10 h-[clamp(8rem,18vw,12rem)] w-[clamp(8rem,18vw,12rem)] text-center font-display text-[clamp(8rem,18vw,12rem)] leading-[.9] font-extrabold tabular-nums text-primary drop-shadow-[0_0_32px_hsl(var(--primary)/.35)]"
                  >
                    {countdown}
                  </motion.div>
                  <p className="relative z-10 text-sm text-slate-300 mt-3">
                    Camera begins after the countdown
                  </p>
                  {equipmentLines.length > 0 && (
                    <p className="relative z-10 mt-2 max-w-sm px-4 text-center text-xs font-semibold text-primary/90">
                      Have ready: {equipmentLines.join(" · ")}
                    </p>
                  )}
                </motion.div>
              )}
            </AnimatePresence>

            {/* Rest Overlay */}
            <AnimatePresence>
              {isResting && (
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  className="absolute inset-0 bg-[#11110f]/95 backdrop-blur-sm flex flex-col items-center justify-center z-30"
                >
                  <p className="text-[10px] font-bold tracking-widest uppercase text-slate-500 mb-3">
                    Rest
                  </p>
                  <div className="text-8xl font-black font-mono text-primary tabular-nums mb-2 drop-shadow-[0_0_26px_hsl(var(--primary)/.25)]">
                    {formatTime(restTimeLeft)}
                  </div>
                  <p className="text-sm text-slate-500 uppercase tracking-widest">
                    Next: Set {currentSet + 1}
                  </p>
                </motion.div>
              )}
            </AnimatePresence>

            {/* Pause Overlay */}
            <AnimatePresence>
              {isPaused && !isResting && (
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  className="absolute inset-0 bg-[#11110f]/92 backdrop-blur-sm flex flex-col items-center justify-center z-30"
                >
                  <Pause className="w-16 h-16 text-slate-500 mb-4" />
                  <p className="text-2xl font-black uppercase tracking-widest text-white">
                    Paused
                  </p>
                  <div className="mt-6 flex items-center gap-3">
                    <button
                      type="button"
                      onClick={togglePause}
                      data-gesture-target
                      className="inline-flex items-center gap-2 rounded-xl bg-primary px-6 py-3 text-sm font-black uppercase tracking-widest text-primary-foreground transition-transform"
                    >
                      <Play className="h-4 w-4 fill-current" /> Resume
                    </button>
                    <button
                      type="button"
                      onClick={handleQuit}
                      data-gesture-target
                      data-gesture-dwell="2000"
                      className="rounded-xl border border-red-500/30 bg-red-500/10 px-6 py-3 text-sm font-black uppercase tracking-widest text-red-400 transition-transform"
                    >
                      End session
                    </button>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Live telemetry sits right under the (unchanged) camera frame. On wide
              screens it becomes one horizontal strip so it always fits the space left. */}
          <div className="flex flex-col justify-center rounded-[1.35rem] border border-white/[.08] bg-[#151c25] px-4 py-3 lg:min-h-0 lg:flex-1 xl:grid xl:grid-cols-[minmax(0,1fr)_minmax(0,1.7fr)] xl:items-center xl:gap-x-5">
            <div className="flex min-w-0 items-start justify-between gap-3 xl:flex-col xl:items-start xl:justify-center xl:gap-2">
              <div className="min-w-0">
                <p className="text-[10px] font-bold uppercase tracking-[.22em] text-primary">
                  Live exercise data
                </p>
                <p className="mt-1 line-clamp-2 min-h-[2.5rem] text-sm font-semibold leading-snug text-white">
                  {data
                    ? repData?.feedback ||
                      holdData?.feedback ||
                      "Tracking your movement."
                    : "Telemetry will appear when the coach connects."}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setLandmarksVisible((visible) => !visible)}
                aria-pressed={landmarksVisible}
                aria-label={`Turn landmarks ${landmarksVisible ? "off" : "on"}`}
                data-gesture-target
                data-testid="button-toggle-landmarks"
                className={cn(
                  "flex shrink-0 items-center gap-2 rounded-full border px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest transition-all",
                  landmarksVisible
                    ? "border-primary/35 bg-primary/10 text-primary"
                    : "border-white/15 bg-white/5 text-slate-400 hover:border-primary/30 hover:text-primary",
                )}
              >
                {landmarksVisible ? (
                  <Eye className="h-3.5 w-3.5" />
                ) : (
                  <EyeOff className="h-3.5 w-3.5" />
                )}
                Landmarks {landmarksVisible ? "on" : "off"}
              </button>
            </div>
            <div className="min-w-0">
            <div className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-4 xl:mt-0">
              <SessionMetric
                label="Pose"
                value={poseStatus}
                tone={poseDetected ? "good" : "neutral"}
              />
              <SessionMetric
                label="Frame"
                value={frameStatus}
                tone={data?.framing_ok ? "good" : "warn"}
              />
              <SessionMetric
                label={exercise.mode === "reps" ? "Stage" : "Hold state"}
                value={movementStage}
                tone="accent"
              />
              <SessionMetric
                label="Landmarks"
                value={`${visibleLandmarkCount}/33`}
                tone={landmarksVisible ? "good" : "neutral"}
              />
            </div>
            <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[10px] font-bold uppercase tracking-[.14em] text-slate-500">
              <span className="inline-flex items-center gap-1.5">
                <Gauge className="h-3.5 w-3.5 text-accent" /> Visibility{" "}
                {averageVisibility !== null ? `${averageVisibility}%` : "—"}
              </span>
              {exercise.mode === "reps" ? (
                <span className="inline-block min-w-[78px] tabular-nums">
                  Angle {Number.isFinite(repData?.angle) ? `${Math.round(repData.angle)}°` : "—"}
                </span>
              ) : (
                <span className="inline-block min-w-[110px] tabular-nums">
                  Form score {Number.isFinite(holdData?.form_score) ? `${Math.round(holdData.form_score)}/100` : "—"}
                </span>
              )}
              <span className="ml-auto inline-flex items-center gap-1.5">
                <span
                  className={cn(
                    "h-1.5 w-1.5 rounded-full animate-pulse",
                    connected ? "bg-primary" : "bg-accent",
                  )}
                />
                {connected ? "Telemetry live" : "Camera ready"}
              </span>
            </div>
            </div>
          </div>
        </div>

        {/* RIGHT: Data Panel */}
        <div className="flex-1 flex flex-col overflow-hidden border-t lg:border-t-0 lg:border-l border-white/[.08] min-h-0 bg-[#151c25] lg:rounded-tl-[1.35rem]">
          {/* Scrollable data */}
          {analyticsOpen ? (
            <SessionAnalytics
              mode={exercise.mode}
              exerciseName={exercise.name}
              samples={samples}
              data={data}
              currentSet={currentSet}
              targetSets={targetSets}
              target={target}
              elapsedLabel={formatTime(Number.isFinite(data?.elapsed_time) ? data!.elapsed_time : elapsedSeconds)}
              previous={previousSummary}
              history={historySummaries}
              onClose={() => setAnalyticsOpen(false)}
            />
          ) : <div
            className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4 lg:pt-7 [@media(max-height:760px)]:gap-2 [@media(max-height:760px)]:p-3 lg:[@media(max-height:760px)]:pt-7 lg:[@media(max-height:700px)]:pt-6 lg:[@media(max-height:700px)]:pb-2"
            style={{
              scrollbarWidth: "thin",
              scrollbarColor: "hsl(var(--primary) / .3) transparent",
            }}
          >
            {!sessionStarted ? (
              <div className="flex flex-col items-center justify-center h-full min-h-70 text-center px-6">
                <div className="signal-pulse w-14 h-14 rounded-2xl bg-primary/10 border border-primary/20 flex items-center justify-center mb-4">
                  <Camera className="w-6 h-6 text-primary" />
                </div>
                <h2 className="font-display text-xl font-extrabold text-foreground">
                  Ready when you are
                </h2>
                <p className="text-sm text-muted-foreground mt-2 max-w-xs">
                  Your camera and live form coach stay off until you start.
                </p>
                {equipmentLines.length > 0 && (
                  <ul data-testid="list-session-equipment" className="mt-4 flex max-w-xs flex-wrap justify-center gap-2">
                    {equipmentLines.map((line) => (
                      <li key={line} className="rounded-full border border-primary/25 bg-primary/10 px-3 py-1 text-xs font-semibold text-primary">
                        {line}
                      </li>
                    ))}
                  </ul>
                )}
                <button
                  onClick={beginSession}
                  data-testid="button-begin-countdown"
                  className="mt-6 inline-flex items-center gap-2 rounded-xl bg-primary text-primary-foreground px-5 py-3 text-sm font-bold uppercase tracking-wider shadow-lg shadow-primary/20 hover:brightness-105"
                >
                  <Play className="w-4 h-4 fill-current" /> Start session
                </button>
                <div className="mt-4 flex items-center gap-2 text-xs text-muted-foreground">
                  <ShieldCheck className="w-4 h-4 text-primary" /> Camera access
                  stays local to this session
                </div>
              </div>
            ) : (
              <>
              {panelData || lastPanelDataRef.current ? (
              <div className={cn("shrink-0 transition-opacity duration-300", !panelData && "opacity-60")}>
              {exercise.mode === "reps" ? (
                <RepPanel
                  compact
                  data={(panelData ?? lastPanelDataRef.current) as typeof repData}
                  lastRep={lastRep}
                  exerciseName={exercise.name}
                />
              ) : (
                <HoldPanel
                  compact
                  data={(panelData ?? lastPanelDataRef.current) as typeof holdData}
                  exerciseName={exercise.name}
                />
              )}
              {shownFormView && (
                <FormCoachPanel
                  view={shownFormView}
                  events={formEvents}
                  targetReps={target}
                  compact
                />
              )}
              </div>
            ) : (
              <div className="flex shrink-0 flex-col items-center justify-center py-5 text-center">
                <div className="relative mb-5 flex h-16 w-16 items-center justify-center rounded-full border border-accent/25 bg-accent/5">
                  <Activity className="h-7 w-7 text-accent" />
                  <span className="absolute inset-0 rounded-full border border-accent/20 animate-ping" />
                </div>
                <p className="text-xs font-bold text-slate-300 uppercase tracking-[.2em]">
                  {socketError ? "Coach connection needs attention" : connected ? "Waiting for live telemetry" : "Coach is connecting"}
                </p>
                <div className="mt-4 flex items-center gap-1.5">
                  {[0, 1, 2].map((dot) => (
                    <span
                      key={dot}
                      className="h-1.5 w-1.5 rounded-full bg-primary/70 animate-pulse"
                      style={{ animationDelay: `${dot * 180}ms` }}
                    />
                  ))}
                </div>
                {socketError && (
                  <p className="text-xs text-red-300/80 mt-3">{socketError}</p>
                )}
                {permission === "denied" && (
                  <p data-testid="status-camera-permission" className="text-xs text-red-300/80 mt-3">Camera permission is blocked. Allow camera access in browser settings.</p>
                )}
                {isPaused && <p className="mt-3 text-xs text-slate-400">Session timer and tracking are paused.</p>}
                {isResting && <p className="mt-3 text-xs text-slate-400">Tracking resumes when the rest period ends.</p>}
                {countdown !== null && sessionStarted && <p className="mt-3 text-xs text-slate-400">Starting in {countdown}.</p>}
                {!socketError && (
                  <p className="text-xs text-slate-500 mt-2">
                    {permission === "denied"
                      ? "Enable camera access to begin live tracking."
                      : isPaused
                        ? "Resume the session when you are ready."
                        : isResting
                          ? "Take your recovery break."
                          : connected
                            ? "Coach connected. Waiting for the next camera response."
                            : "Your camera can stay ready while tracking connects."}
                  </p>
                )}
              </div>
            )}
              <LiveAngleChart samples={samples} exerciseName={exercise.name} />
              </>
            )}
          </div>}

          {/* Bottom: Pause / Resume */}
          <div className="px-4 py-3 border-t border-white/10 shrink-0 bg-[#171714]">
            <button
              data-gesture-target
              data-testid="button-pause-session"
              onClick={togglePause}
              disabled={isResting}
              className={cn(
                "w-full py-3.5 rounded-xl font-black uppercase tracking-widest text-sm flex items-center justify-center gap-2 transition-all disabled:opacity-40",
                isPaused
                  ? "bg-primary text-primary-foreground hover:brightness-110"
                  : "bg-white/10 text-white hover:bg-white/15",
              )}
            >
              {isPaused ? (
                <>
                  <Play className="w-4 h-4" /> Resume
                </>
              ) : (
                <>
                  <Pause className="w-4 h-4" /> Pause
                </>
              )}
            </button>
          </div>
        </div>
      </div>

    </div>
  );
}

function SessionMetric({
  label,
  value,
  tone = "neutral",
}: {
  label: string;
  value: React.ReactNode;
  tone?: "good" | "warn" | "accent" | "neutral";
}) {
  return (
    <div className="min-w-0 rounded-xl border border-white/10 bg-black/15 px-3 py-2">
      <p className="text-[9px] font-bold uppercase tracking-[.16em] text-slate-500">
        {label}
      </p>
      <p
        className={cn(
          "mt-1 truncate text-xs font-bold capitalize",
          tone === "good" && "text-primary",
          tone === "warn" && "text-accent",
          tone === "accent" && "text-accent",
          tone === "neutral" && "text-slate-300",
        )}
      >
        {value}
      </p>
    </div>
  );
}
