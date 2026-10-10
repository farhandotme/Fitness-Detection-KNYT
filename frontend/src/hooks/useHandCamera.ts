import { useEffect, useState } from "react";

/**
 * A small dedicated camera stream for hand control. It is separate from the
 * session's pose camera on purpose: hand control must also work on the home
 * and exercise-picker pages, where no session camera exists. Browsers share
 * one physical camera across streams, so this doesn't conflict with it.
 */
export function useHandCamera(
  enabled: boolean,
  videoRef: React.RefObject<HTMLVideoElement | null>,
) {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled) {
      setReady(false);
      setError(null);
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("Camera needs HTTPS or localhost");
      return;
    }

    let cancelled = false;
    let stream: MediaStream | null = null;

    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: "user",
            width: { ideal: 640 },
            height: { ideal: 480 },
            frameRate: { ideal: 30 },
          },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const video = videoRef.current;
        if (!video) throw new Error("Video element missing");
        video.srcObject = stream;
        await video.play();
        if (!cancelled) {
          setError(null);
          setReady(true);
        }
      } catch (err: any) {
        if (cancelled) return;
        setReady(false);
        setError(
          err?.name === "NotAllowedError"
            ? "Camera blocked"
            : (err?.message ?? "Camera error"),
        );
      }
    })();

    return () => {
      cancelled = true;
      setReady(false);
      stream?.getTracks().forEach((t) => t.stop());
      if (videoRef.current) videoRef.current.srcObject = null;
    };
  }, [enabled, videoRef]);

  return { ready, error };
}
