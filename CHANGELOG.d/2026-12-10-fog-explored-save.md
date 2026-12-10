# Fog of war: a reload keeps the map you already scouted

The explored memory mask was projection-only: it lived in a canvas texture and
was never written to a save. After **Continue Game**, the lifted shroud came
back over every area the player had discovered, so scouted gold mines, forests,
and enemy camps were hidden again until a unit walked back.

- `game/utils/fogExploredMemory.ts`: `encodeExploredMemory` downsamples the
  explored mask to at most 192 cells on its long side and bit-packs it into
  base64 (about 3 KB per save instead of hundreds of KB of pixels).
  `decodeExploredMemory` expands it back and fails closed on malformed data.
- `game/systems/FogOfWarSystem.ts`: `serializeExplored()` reads the live mask
  once at save time; `restoreExplored()` repaints the mask from the save.
- `game/systems/SaveSystem.ts`: the optional `fogExplored` payload is written
  on save and applied during load. Saves without it (older saves, or a match
  with fog disabled) load exactly as before.
