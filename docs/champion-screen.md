# champion screen: where it stands

## done
- trophy models in `public/trophies/`:
  - `grand.glb`: silver, rubies, grand champion
  - `regular.glb`: silver, emeralds, regular season champion
  - built from the CGTrader "gold trophy cup classic award cup" model:
    - plinth and plaque removed
    - handle normals flipped
    - collar cradle added under the bowl
    - 6 stones on the stem
    - ambient occlusion baked into vertex colors
- `studio.hdr`: the lighting. Poly Haven "studio_small_09" (CC0), shrunk to 256px for soft, almost-real reflections (pwnage's trick).
- `wear.png`: a very light imperfection map (green = roughness, blue = metal). Apply it as the metal's metallicRoughness texture, with roughness factor 1.
- `@google/model-viewer` 4.1.0 installed.

## viewer settings that looked right
- `environment-image="/trophies/studio.hdr"`, `tone-mapping="aces"`, `field-of-view="25deg"`, `exposure="1"`
- silver: metal base color 0.93, 0.94, 0.96
- black background, slow auto-rotate, gentle float, still when reduced motion is on

## to build
1. trophy viewer client component (load model-viewer in an effect; JSX type declaration for `<model-viewer>`)
2. season results:
   - regular season champion: most points in regular season games (each sport's own regular season; bowls and playoff games left out)
   - grand champion: whole season, bowls, playoffs and champion picks included
   - podium top 3, your season, awards
3. `/season/[year]` champion screen, shadcn style:
   - podium hero with profile pics
   - grand champion's name writes in like marker
   - a trophy per title
   - your season
   - awards row, scrolling sideways
   - admin `?preview=1` before the season ends
4. one-time takeover after the season ends, plus a trophy case on standings
5. print files with names engraved on the plaque (keep the plinth)
