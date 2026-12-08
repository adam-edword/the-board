"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

// a season trophy in 3d (google's model-viewer). grand champion is silver with
// rubies, regular season is silver with emeralds. lit by a small real studio
// photo so the reflections look almost real but stay soft (public/trophies).
// it slowly turns and floats; drag to spin it. still when reduced motion is on.

type Kind = "grand" | "regular";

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

  return (
    <div className={cn("relative", !still && "animate-[trophy-float_6s_ease-in-out_infinite]", className)}>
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
          interaction-prompt="none"
          disable-zoom=""
          disable-pan=""
          {...(interactive ? { "camera-controls": "" } : {})}
          {...(still ? {} : { "auto-rotate": "", "auto-rotate-delay": "0", "rotation-per-second": "14deg" })}
          camera-orbit="25deg 82deg auto"
          style={{ width: "100%", height: "100%", background: "transparent", opacity: loaded ? 1 : 0, transition: "opacity 600ms ease" }}
        >
          {/* no default loading bar; the trophy just fades in */}
          <div slot="progress-bar" />
        </model-viewer>
      )}
    </div>
  );
}
