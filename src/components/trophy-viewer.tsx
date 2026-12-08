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
  const turn = useRef({ yaw: 0, flick: 0, dragging: false, x: 0, t: 0 });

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

  // turn the trophy: a slow spin plus whatever a drag or flick adds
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
        s.yaw += ((still ? 0 : SPIN) + s.flick) * dt;
        s.flick *= Math.exp(-SETTLE * dt);
        if (Math.abs(s.flick) < 0.5) s.flick = 0;
      }
      s.yaw %= 360;
      const next = `0deg 0deg ${s.yaw.toFixed(2)}deg`;
      if (next !== shown) el.setAttribute("orientation", (shown = next));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [ready, still, interactive]);

  function down(e: PointerEvent<HTMLDivElement>) {
    if (!interactive || (e.pointerType === "mouse" && e.button !== 0)) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    Object.assign(turn.current, { dragging: true, flick: 0, x: e.clientX, t: e.timeStamp });
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const s = turn.current;
    if (!s.dragging) return;
    const dx = e.clientX - s.x;
    const dt = Math.max((e.timeStamp - s.t) / 1000, 0.001);
    s.yaw += dx * DRAG;
    s.flick = s.flick * 0.5 + ((dx * DRAG) / dt) * 0.5; // smoothed, for the throw
    s.x = e.clientX;
    s.t = e.timeStamp;
  }
  function up(e: PointerEvent<HTMLDivElement>) {
    const s = turn.current;
    if (!s.dragging) return;
    s.dragging = false;
    if (e.timeStamp - s.t > 80) s.flick = 0; // held still before letting go
    s.flick = Math.max(-720, Math.min(720, s.flick));
  }

  return (
    <div
      className={cn(
        "relative",
        !still && "animate-[trophy-float_6s_ease-in-out_infinite]",
        interactive && "cursor-grab touch-pan-y select-none active:cursor-grabbing",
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
