/**
 * Pure helpers for hand-gesture control (no React, no MediaPipe imports) so
 * the logic stays easy to reason about and test.
 *
 * Landmarks follow MediaPipe's 21-point hand model:
 *   0 wrist | 5-8 index | 9-12 middle | 13-16 ring | 17-20 pinky
 * (…6 = index PIP, 8 = index tip, 12 = middle tip, etc.)
 */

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
 * Cursor speed - the hand-mouse equivalent of mouse DPI.
 *
 * `gain` is how many times larger the on-screen movement is than the hand's
 * movement across the camera view (1 = hand crossing the whole camera view
 * crosses the whole screen). The old fixed mapping was ~1.43. Higher = less
 * arm movement but more amplified tremor (the filter below compensates).
 */
export const SPEED_LEVELS = [1.4, 1.7, 2.0, 2.4, 2.9] as const;
export const MIN_SPEED_LEVEL = 1;
export const MAX_SPEED_LEVEL = SPEED_LEVELS.length;
export const DEFAULT_SPEED_LEVEL = 3;

export const clampSpeedLevel = (n: number) =>
  Math.min(MAX_SPEED_LEVEL, Math.max(MIN_SPEED_LEVEL, Math.round(n) || DEFAULT_SPEED_LEVEL));

export const gainForLevel = (level: number) =>
  SPEED_LEVELS[clampSpeedLevel(level) - 1];

const REFERENCE_ASPECT = 4 / 3; // the 640x480 frame the speed levels were tuned on
const CURSOR_CENTER = { x: 0.5, y: 0.45 }; // where a relaxed pointing hand sits

/**
 * Camera-space (raw, un-mirrored) point → viewport pixels.
 * - x is flipped so the cursor behaves like a mirror: move your hand to your
 *   right and the cursor goes right.
 * - The mapping is centred on a relaxed hand position and scaled by `gain`,
 *   so you can reach the screen edges without stretching your arm out of frame.
 * - Horizontal and vertical are scaled so the same physical hand movement
 *   gives the same number of pixels both ways (the camera is 4:3, the screen
 *   usually isn't), which makes the cursor feel like one mouse, not two.
 */
export function mapToViewport(
  p: Pt,
  width: number,
  height: number,
  gain: number = gainForLevel(DEFAULT_SPEED_LEVEL),
  cameraAspect: number = REFERENCE_ASPECT, // video width / height
): { x: number; y: number } {
  const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
  // A wider camera frame (16:9) shrinks horizontal hand movement in normalised
  // units, so widen the gain to keep the same feel as the 4:3 reference.
  const gx = gain * (cameraAspect / REFERENCE_ASPECT);
  const gy = Math.min(gain * 1.6, (gain * (width / Math.max(1, height))) / REFERENCE_ASPECT);
  const u = clamp01(CURSOR_CENTER.x + (0.5 - p.x) * gx);
  const v = clamp01(CURSOR_CENTER.y + (p.y - CURSOR_CENTER.y) * gy);
  return { x: u * width, y: v * height };
}

/**
 * Centre of the palm (wrist + the four knuckles). Averaging five landmarks
 * makes it far steadier than any single one - used to drive scrolling.
 */
export function palmCenter(lm: Pt[]): Pt {
  const ids = [0, 5, 9, 13, 17];
  let x = 0;
  let y = 0;
  for (const i of ids) {
    x += lm[i].x;
    y += lm[i].y;
  }
  return { x: x / ids.length, y: y / ids.length };
}

/**
 * One-Euro filter (Casiez et al., CHI 2012) for a 2-D point.
 *
 * The cutoff frequency rises with speed: nearly still → very low cutoff, so
 * hand tremor and landmark noise are removed and the cursor sits perfectly
 * steady (what dwell-clicking needs); moving fast → high cutoff, so the
 * cursor keeps up with almost no lag. It is time-based, so it behaves the same
 * at 20, 30 or 60 detections per second.
 */
export class OneEuro2D {
  private x: Pt | null = null;
  private dx: Pt = { x: 0, y: 0 };
  private t = 0;

  constructor(
    private readonly minCutoff: number, // Hz at rest - lower = steadier
    private readonly beta: number, // cutoff gained per unit/s - higher = less lag
    private readonly dCutoff = 1.5, // Hz for the speed estimate
    private readonly speedFloor = 0, // units/s treated as noise (no extra cutoff)
  ) {}

  reset() {
    this.x = null;
  }

  private static alpha(cutoff: number, dt: number) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }

  filter(p: Pt, tMs: number): Pt {
    if (!this.x) {
      this.x = { ...p };
      this.dx = { x: 0, y: 0 };
      this.t = tMs;
      return { ...p };
    }
    const dt = Math.min(0.1, Math.max(0.001, (tMs - this.t) / 1000));
    this.t = tMs;

    const ad = OneEuro2D.alpha(this.dCutoff, dt);
    const rx = (p.x - this.x.x) / dt;
    const ry = (p.y - this.x.y) / dt;
    this.dx = {
      x: this.dx.x + ad * (rx - this.dx.x),
      y: this.dx.y + ad * (ry - this.dx.y),
    };

    const speed = Math.hypot(this.dx.x, this.dx.y);
    const a = OneEuro2D.alpha(
      this.minCutoff + this.beta * Math.max(0, speed - this.speedFloor),
      dt,
    );
    this.x = {
      x: this.x.x + a * (p.x - this.x.x),
      y: this.x.y + a * (p.y - this.x.y),
    };
    return { ...this.x };
  }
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
