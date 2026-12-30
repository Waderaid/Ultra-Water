# Room-depth adapter (branch `hark/room-depth`)

Added by Hark for **Projection Mapper Native** (Wade's projection-mapping app), Dec 2026. Same licence as this repository (MIT). Upstream code is unchanged; this branch only adds `src/room/RoomFlood.js`.

**What it does:** Floods a real room up to a level measured along the room's true up vector: the FFT ocean surface (OceanSim) sits on that plane, everything below gets WaveCaustics light with Beer-Lambert absorption, a foam line traces exactly where the level meets real surfaces, and the wall above catches reflected shimmer.

**Input contract (engine-agnostic).** A room surface rebuilt from a depth map and rendered from the projector's own viewpoint:
- `up`: the room's true up vector (fitted floor normal, or projector up when no floor is mapped);
- sites / geometry in projector-camera space (three.js convention: x right, y up, -z forward), with per-vertex `aHeight` (height above floor), `aUp` (normal · up) and `aSeg` (1 wall, 2 floor, 3 furniture, 4 box, 5 frame) where the adapter takes a room geometry.

Used by the effect `grok-web-room-floodtide` in Projection Mapper (`webgpu_runtime/src/effects/`), vendored under `third_party/web_sims/`. Status: software-rendered in headless Chromium (SwiftShader) on a room photo + depth map; **NOT tested on a real projector rig**.
