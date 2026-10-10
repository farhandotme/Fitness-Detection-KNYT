export interface Pt {
  x: number;
  y: number;
}

export const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);

const fingerExtended = (lm: Pt[], pip: number, tip: number) =>
  dist(lm[0], lm[tip]) > dist(lm[0], lm[pip]) * 1.12;

const fingerCurled = (lm: Pt[], pip: number, tip: number) =>
  dist(lm[0], lm[tip]) < dist(lm[0], lm[pip]) * 1.05;

/**
 * Index finger out, at least two of the other three curled. Uses distances
 * from the wrist rather than image-space angles, so it works whichever way
 * the hand is rotated (pointing up, sideways, or at the screen).
 */
export function isPointing(lm: Pt[]): boolean {
  if (lm.length < 21) return false;
  if (!fingerExtended(lm, 6, 8)) return false;
  const curled = [
    [10, 12],
    [14, 16],
    [18, 20],
  ].filter(([pip, tip]) => fingerCurled(lm, pip, tip)).length;
  return curled >= 2;
}

/**
 * Fingers point up in the image (hand raised, palm to camera). Scale
 * invariant: the vertical part of wrist→middle-fingertip must be most of the
 * hand's length. Stops a held palm in poses like Warrior or Triangle (arms
 * out sideways) from being mistaken for the pause gesture.
 */
export function isHandUpright(lm: Pt[]): boolean {
  if (lm.length < 21) return false;
  const len = dist(lm[0], lm[12]);
  if (len < 1e-4) return false;
  return (lm[0].y - lm[12].y) / len > 0.6;
}

/**
 * Camera-space (raw, un-mirrored) point → viewport pixels.
 * - x is flipped so the cursor behaves like a mirror: move your hand to your
 *   right and the cursor goes right.
 * - Only the inner part of the camera view is used, so you can reach the
 *   screen edges without stretching your arm out of frame.
 */
export function mapToViewport(
  p: Pt,
  width: number,
  height: number,
): { x: number; y: number } {
  const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
  const u = clamp01((1 - p.x - 0.15) / 0.7);
  const v = clamp01((p.y - 0.1) / 0.7);
  return { x: u * width, y: v * height };
}

/**
 * Speed-adaptive smoothing: heavy smoothing when the hand is nearly still
 * (kills jitter so dwell-clicking is steady), light smoothing when it moves
 * fast (so the cursor doesn't lag).
 */
export function smoothPoint(
  prev: { x: number; y: number } | null,
  next: { x: number; y: number },
): { x: number; y: number } {
  if (!prev) return next;
  const d = Math.hypot(next.x - prev.x, next.y - prev.y);
  const alpha = Math.min(0.7, Math.max(0.15, 0.15 + d / 250));
  return {
    x: prev.x + (next.x - prev.x) * alpha,
    y: prev.y + (next.y - prev.y) * alpha,
  };
}

/**
 * "Hold this pose steady for N ms" tracker.
 *
 * - Progress resets if the anchor point (wrist) drifts - so a waving or
 *   moving hand (jumping jacks, arm circles) never triggers.
 * - Brief tracking dropouts are tolerated (graceMs).
 * - After firing, the pose must be released before it can fire again.
 */
export class HoldTracker {
  private startedAt = 0;
  private anchor: Pt | null = null;
  private lastGood = 0;
  private lastProgress = 0;
  private armed = true;
  private lockedUntil = 0;

  constructor(
    private readonly holdMs: number,
    private readonly maxDrift: number,
    private readonly graceMs: number,
    private readonly cooldownMs: number,
  ) {}

  reset() {
    this.startedAt = 0;
    this.anchor = null;
    this.lastProgress = 0;
  }

  update(
    now: number,
    active: boolean,
    anchor: Pt | null,
  ): { progress: number; fired: boolean } {
    if (now < this.lockedUntil) return { progress: 0, fired: false };

    if (!active || !anchor) {
      if (this.startedAt && now - this.lastGood <= this.graceMs) {
        return { progress: this.lastProgress, fired: false };
      }
      this.reset();
      this.armed = true;
      return { progress: 0, fired: false };
    }

    if (!this.armed) return { progress: 0, fired: false };

    if (!this.startedAt || !this.anchor || dist(anchor, this.anchor) > this.maxDrift) {
      this.startedAt = now;
      this.anchor = anchor;
    }
    this.lastGood = now;

    const progress = Math.min(1, (now - this.startedAt) / this.holdMs);
    this.lastProgress = progress;

    if (progress >= 1) {
      this.reset();
      this.armed = false;
      this.lockedUntil = now + this.cooldownMs;
      return { progress: 1, fired: true };
    }
    return { progress, fired: false };
  }
}
