"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";
import { cn } from "@/lib/utils";

// a season trophy in 3d (google's model-viewer). grand champion is silver with
// rubies, regular season is silver with emeralds. lit by a small real studio
// photo so the reflections look almost real but stay soft (public/trophies).
// it slowly turns and floats; drag to spin it. still when reduced motion is on.
// the trophy itself turns (model-viewer's orientation), not the camera, so the
// studio lighting stays put and the highlights slide across the metal.

type Kind = "grand" | "regular";

const SPIN = 14; // degrees per second on its own
const DRAG = 0.5; // degrees per pixel dragged
const SETTLE = 3; // how fast a flick slows down
const UPRIGHT_AFTER = 1500; // ms after letting go before it rights itself

// the camera sits at 25deg around (camera-orbit), so "right" on screen is this
// axis. vertical drags tilt the trophy around it, sideways drags around up.
type Quat = [number, number, number, number]; // x y z w
type Vec = [number, number, number];
const CAM = (25 * Math.PI) / 180;
const UP: Vec = [0, 1, 0];
const RIGHT: Vec = [Math.cos(CAM), 0, -Math.sin(CAM)];
const clamp = (v: number) => Math.max(-720, Math.min(720, v));

function spinAbout([x, y, z]: Vec, deg: number): Quat {
  const h = (deg * Math.PI) / 360;
  const s = Math.sin(h);
  return [x * s, y * s, z * s, Math.cos(h)];
}
function mul([ax, ay, az, aw]: Quat, [bx, by, bz, bw]: Quat): Quat {
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}
function norm(q: Quat): Quat {
  const l = Math.hypot(...q) || 1;
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}
function nlerp(a: Quat, b: Quat, t: number): Quat {
  const sign = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3] < 0 ? -1 : 1;
  return norm([0, 1, 2, 3].map((i) => a[i] + (b[i] * sign - a[i]) * t) as Quat);
}
// model-viewer takes "roll pitch yaw", applied as three.js euler order YXZ
function euler([x, y, z, w]: Quat) {
  const m13 = 2 * (x * z + w * y), m33 = 1 - 2 * (x * x + y * y);
  const m23 = 2 * (y * z - w * x), m21 = 2 * (x * y + w * z), m22 = 1 - 2 * (x * x + z * z);
  const m31 = 2 * (x * z - w * y), m11 = 1 - 2 * (y * y + z * z);
  const pitch = Math.asin(-Math.max(-1, Math.min(1, m23)));
  const flat = Math.abs(m23) < 0.9999999;
  return { pitch, yaw: flat ? Math.atan2(m13, m33) : Math.atan2(-m31, m11), roll: flat ? Math.atan2(m21, m22) : 0 };
}
const deg = (r: number) => ((r * 180) / Math.PI).toFixed(2);
function orientation(q: Quat) {
  const e = euler(q);
  return `${deg(e.roll)}deg ${deg(e.pitch)}deg ${deg(e.yaw)}deg`;
}
// same heading, standing straight up
function upright(q: Quat): Quat {
  const [x, y, z, w] = q;
  // where the trophy's front (+z) points, flattened onto the floor
  const fx = 2 * (x * z + w * y), fz = 1 - 2 * (x * x + y * y);
  return spinAbout(UP, (Math.atan2(fx, fz) * 180) / Math.PI);
}

type ModelViewerEl = HTMLElement & {
  model?: { materials: Material[] };
  createTexture: (uri: string) => Promise<unknown>;
};
type Material = {
  name: string;
  pbrMetallicRoughness: {
    metallicFactor: number;
    setBaseColorFactor: (c: [number, number, number, number]) => void;
    setRoughnessFactor: (r: number) => void;
    metallicRoughnessTexture: { setTexture: (t: unknown) => void };
  };
};

export function TrophyViewer({ kind, className, interactive = true }: { kind: Kind; className?: string; interactive?: boolean }) {
  const ref = useRef<ModelViewerEl>(null);
  const [ready, setReady] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [still, setStill] = useState(false);
  const turn = useRef({ q: [0, 0, 0, 1] as Quat, vx: 0, vy: 0, dragging: false, x: 0, y: 0, t: 0, released: -Infinity });

  useEffect(() => {
    let live = true;
    import("@google/model-viewer").then(() => {
      if (!live) return;
      setStill(window.matchMedia("(prefers-reduced-motion: reduce)").matches);
      setReady(true);
    });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!ready || !el) return;
    const onLoad = async () => {
      // polished silver with a very light wear map (green = roughness, blue = metal)
      const wear = await el.createTexture("/trophies/wear.png").catch(() => null);
      for (const m of el.model?.materials ?? []) {
        const p = m.pbrMetallicRoughness;
        if (p.metallicFactor < 0.9) continue; // the stones keep their own look
        p.setBaseColorFactor([0.93, 0.94, 0.96, 1]);
        if (wear) {
          p.metallicRoughnessTexture.setTexture(wear);
          p.setRoughnessFactor(1);
        } else p.setRoughnessFactor(0.16);
      }
      setLoaded(true);
    };
    el.addEventListener("load", onLoad);
    return () => el.removeEventListener("load", onLoad);
  }, [ready]);

  // turn the trophy: a slow spin plus whatever a drag or flick adds. drag any
  // way to tumble it; a while after letting go it eases back upright.
  useEffect(() => {
    const el = ref.current;
    if (!ready || !el || (still && !interactive)) return;
    let frame = 0;
    let last = performance.now();
    let shown = "";
    const tick = (now: number) => {
      const dt = Math.min((now - last) / 1000, 0.1);
      last = now;
      const s = turn.current;
      if (!s.dragging) {
        s.q = mul(spinAbout(UP, ((still ? 0 : SPIN) + s.vx) * dt), s.q);
        if (s.vy) s.q = mul(spinAbout(RIGHT, s.vy * dt), s.q);
        const fade = Math.exp(-SETTLE * dt);
        s.vx = Math.abs(s.vx * fade) < 0.5 ? 0 : s.vx * fade;
        s.vy = Math.abs(s.vy * fade) < 0.5 ? 0 : s.vy * fade;
        if (now - s.released > UPRIGHT_AFTER) s.q = nlerp(s.q, upright(s.q), 1 - Math.exp(-2.5 * dt));
      }
      s.q = norm(s.q);
      const next = orientation(s.q);
      if (next !== shown) el.setAttribute("orientation", (shown = next));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [ready, still, interactive]);

  function down(e: PointerEvent<HTMLDivElement>) {
    if (!interactive || (e.pointerType === "mouse" && e.button !== 0)) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    Object.assign(turn.current, { dragging: true, vx: 0, vy: 0, x: e.clientX, y: e.clientY, t: e.timeStamp });
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const s = turn.current;
    if (!s.dragging) return;
    const ax = (e.clientX - s.x) * DRAG;
    const ay = (e.clientY - s.y) * DRAG;
    const dt = Math.max((e.timeStamp - s.t) / 1000, 0.001);
    s.q = mul(spinAbout(RIGHT, ay), mul(spinAbout(UP, ax), s.q));
    s.vx = s.vx * 0.5 + (ax / dt) * 0.5; // smoothed, for the throw
    s.vy = s.vy * 0.5 + (ay / dt) * 0.5;
    Object.assign(s, { x: e.clientX, y: e.clientY, t: e.timeStamp });
  }
  function up(e: PointerEvent<HTMLDivElement>) {
    const s = turn.current;
    if (!s.dragging) return;
    s.dragging = false;
    s.released = performance.now();
    const held = e.timeStamp - s.t > 80; // held still before letting go
    s.vx = held ? 0 : clamp(s.vx);
    s.vy = held ? 0 : clamp(s.vy);
  }

  return (
    <div
      className={cn(
        "relative",
        !still && "animate-[trophy-float_6s_ease-in-out_infinite]",
        interactive && "cursor-grab touch-none select-none active:cursor-grabbing",
        className,
      )}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
    >
      {ready && (
        <model-viewer
          ref={ref}
          src={`/trophies/${kind}.glb`}
          alt={kind === "grand" ? "grand champion trophy" : "regular season champion trophy"}
          environment-image="/trophies/studio.hdr"
          tone-mapping="aces"
          exposure="1"
          field-of-view="25deg"
          shadow-intensity="0"
          camera-orbit="25deg 82deg auto"
          style={{ width: "100%", height: "100%", background: "transparent", pointerEvents: "none", opacity: loaded ? 1 : 0, transition: "opacity 600ms ease" }}
        >
          {/* no default loading bar; the trophy just fades in */}
          <div slot="progress-bar" />
        </model-viewer>
      )}
    </div>
  );
}
