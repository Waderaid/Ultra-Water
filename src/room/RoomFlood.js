// RoomFlood.js — room-aware flooding for Ultra-Water (Waderaid/Ultra-Water, branch hark/room-depth).
// MIT, same licence as Ultra-Water. Original code by Hark for Projection Mapper (Dec 2026).
//
// Floods a REAL room, reconstructed from a depth map, up to a level measured above the floor
// along the room's true "up" (not the camera's y axis), so the shoreline lands exactly where the
// water plane meets real walls, cushions and table tops. Input contract (engine-agnostic):
//   roomGeometry: THREE.BufferGeometry with position (projector-camera space, metres or relative units),
//                 normal, uv and per-vertex attributes aHeight (height above floor), aUp (normal . up),
//                 aSeg (surface class 1 wall, 2 floor, 3 furniture, 4 box, 5 frame).
//   up:           THREE.Vector3 room up direction in the same space.
//   floorPoint:   THREE.Vector3 any point on the floor plane (height 0).
// Uses Ultra-Water's OceanSim (FFT cascades) for the surface and WaveCaustics for the light
// pattern on everything under water, plus a reflected shimmer band on the walls above it.
import * as THREE from 'three';
import { CAUSTICS_GLSL } from '../water/Caustics.js';
import { CASCADE_LENGTHS } from '../water/OceanSim.js';

const SURF_VERT = /* glsl */`
  attribute float aSeg; attribute float aHeight; attribute float aUp;
  varying vec3 vPos; varying vec3 vNrm; varying vec2 vUv; varying float vSeg; varying float vH; varying float vUpDot;
  void main() {
    vUv = uv; vSeg = aSeg; vH = aHeight; vUpDot = aUp;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vPos = wp.xyz; vNrm = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }`;

/**
 * @param {object} o
 * @param {THREE.WebGLRenderer} o.renderer
 * @param {import('../water/OceanSim.js').OceanSim|null} o.ocean
 * @param {import('../water/Caustics.js').WaveCaustics|null} o.caustics
 * @param {THREE.BufferGeometry} o.roomGeometry
 * @param {THREE.Vector3} o.up
 * @param {THREE.Vector3} o.floorPoint
 * @param {number} o.roomScale metres per room unit (1 when the room is metric)
 * @param {THREE.Texture} [o.maskTex] lit mask (alpha); masked pixels stay black
 * @param {THREE.Texture|null} [o.photoTex] room photo for preview compositing
 */
export function createRoomFlood(o) {
  const up = o.up.clone().normalize();
  // tangent frame of the water plane
  const ex = new THREE.Vector3(1, 0, 0).sub(up.clone().multiplyScalar(up.x)).normalize();
  const ez = new THREE.Vector3().crossVectors(ex, up).normalize();
  const sun = up.clone().multiplyScalar(0.86).add(ex.clone().multiplyScalar(0.35)).add(ez.clone().multiplyScalar(-0.37)).normalize();
  const hasC = !!o.caustics;

  const surfaceMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uLevel: { value: 0.2 }, uT: { value: 0 }, uScale: { value: o.roomScale || 1 },
      uUp: { value: up }, uEx: { value: ex }, uEz: { value: ez },
      uMask: { value: o.maskTex || null }, uHasMask: { value: o.maskTex ? 1 : 0 },
      uPhoto: { value: o.photoTex || null }, uComposite: { value: o.photoTex ? 1 : 0 },
      uCaustics: o.caustics ? o.caustics.uniforms.uCaustics : { value: null },
      uCausticsDeep: o.caustics ? o.caustics.uniforms.uCausticsDeep : { value: null },
      uHasC: { value: hasC ? 1 : 0 }, uGain: { value: 1 },
    },
    vertexShader: SURF_VERT,
    fragmentShader: /* glsl */`
      uniform float uLevel, uT, uScale, uHasMask, uComposite, uHasC, uGain;
      uniform vec3 uUp, uEx, uEz;
      uniform sampler2D uMask, uPhoto;
      varying vec3 vPos; varying vec3 vNrm; varying vec2 vUv; varying float vSeg; varying float vH; varying float vUpDot;
      ${CAUSTICS_GLSL}
      float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float vnoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
      void main() {
        if (uHasMask > 0.5 && texture2D(uMask, vUv).a < 0.05) { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
        float h = vH * uScale;                          // metres above the floor
        float lvl = uLevel * uScale;
        // the water line wobbles with a slow swell so the shoreline breathes along real surfaces
        vec2 pxz = vec2(dot(vPos, uEx), dot(vPos, uEz)) * uScale;
        float swell = 0.018 * sin(pxz.x * 3.1 + uT * 1.3) + 0.012 * sin(pxz.y * 4.7 - uT * 1.7);
        float sub = (lvl + swell) - h;                  // > 0 under water
        vec3 photo = uComposite > 0.5 ? texture2D(uPhoto, vUv).rgb : vec3(0.0);
        vec3 col = vec3(0.0);
        float fw = max(fwidth(sub), 1e-4);
        float under = smoothstep(-fw, fw, sub);
        if (sub > -0.6) {
          // caustics: refract the sun straight down through the surface; entry point = where the up-ray through this point meets the surface
          vec2 entry = pxz + vec2(0.07, -0.05) * max(sub, 0.0);
          float c = 0.0;
          if (uHasC > 0.5) c = waveCaustic(entry * 1.6, max(sub, 0.05) * 6.0 + 0.4, 0.0);
          else c = 0.5 + 0.5 * sin(entry.x * 23.0 + uT * 2.0) * sin(entry.y * 19.0 - uT * 1.6);
          // Beer-Lambert: light that reaches the surface below loses red first
          vec3 absorb = exp(-vec3(1.6, 0.42, 0.22) * max(sub, 0.0) * 2.2);
          vec3 deep = vec3(0.010, 0.085, 0.13);
          float facing = 0.45 + 0.55 * clamp(vUpDot, 0.0, 1.0);    // up-facing seats and table tops catch more light
          vec3 lit = vec3(0.10, 0.62, 0.78) * absorb * (0.32 + 1.15 * pow(clamp(c, 0.0, 2.0), 1.4)) * facing;
          col = mix(col, deep + lit, under);
          // shoreline foam: a thin lacy band exactly where the level crosses the real surface
          float band = exp(-abs(sub) * 38.0);
          float lace = smoothstep(0.35, 0.8, vnoise(pxz * 22.0 + vec2(uT * 0.4, -uT * 0.3)) * 0.7 + vnoise(pxz * 61.0 - uT * 0.8) * 0.5);
          col += vec3(0.85, 0.97, 1.0) * band * (0.35 + 0.65 * lace) * 0.9;
          // above: light bounced off the moving surface dances on walls just above the line
          float above = clamp(-sub, 0.0, 0.6);
          float refl = uHasC > 0.5 ? waveCaustic(pxz * 0.9 + vec2(0.0, above * 3.0) + uT * 0.05, 1.2, 1.0) : 0.5;
          float wallish = 1.0 - clamp(vUpDot, 0.0, 1.0);
          col += vec3(0.20, 0.70, 0.85) * (1.0 - under) * max(0.0, refl - 0.55) * exp(-above * 5.0) * wallish * 0.55;
        }
        col *= uGain;
        gl_FragColor = vec4(col + photo * 0.0, 1.0);
      }`,
  });
  surfaceMaterial.extensions = { derivatives: true };

  // the open surface itself: a large plane at the level, displaced by the FFT cascades
  const size = 14;
  const geo = new THREE.PlaneGeometry(size, size, 160, 160);
  geo.rotateX(-Math.PI / 2);
  const basis = new THREE.Matrix4().makeBasis(ex, up, ez);
  const oceanMaterial = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uT: { value: 0 }, uScale: { value: o.roomScale || 1 }, uSun: { value: sun },
      uDisp1: { value: o.ocean ? o.ocean.displacement[1] : null }, uDisp2: { value: o.ocean ? o.ocean.displacement[2] : null },
      uSlope1: { value: o.ocean ? o.ocean.slope[1] : null }, uSlope2: { value: o.ocean ? o.ocean.slope[2] : null },
      uHasFFT: { value: o.ocean ? 1 : 0 }, uL: { value: new THREE.Vector4(...CASCADE_LENGTHS) }, uAlpha: { value: 0.8 },
      uUpW: { value: up }, uExW: { value: ex }, uEzW: { value: ez },
    },
    vertexShader: /* glsl */`
      uniform float uT, uScale, uHasFFT; uniform sampler2D uDisp1, uDisp2; uniform vec4 uL;
      varying vec3 vW; varying vec2 vP; varying float vFoam;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vec2 p = position.xz * uScale;                        // metres in the water plane
        vec3 d = vec3(0.0); vFoam = 0.0;
        if (uHasFFT > 0.5) {
          vec4 a = texture2D(uDisp1, p / uL.y); vec4 b = texture2D(uDisp2, p / uL.z);
          d = (a.xyz * 0.06 + b.xyz * 0.10);
          vFoam = clamp(1.0 - 0.5 * (a.w + b.w), 0.0, 1.0);
        } else d.y = 0.03 * sin(p.x * 3.0 + uT * 1.8) * cos(p.y * 2.3 - uT * 1.3);
        wp.xyz += (mat3(modelMatrix) * vec3(d.x, d.y, d.z)) / uScale;
        vW = wp.xyz; vP = p;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */`
      uniform float uT, uHasFFT, uAlpha; uniform vec3 uSun, uUpW, uExW, uEzW; uniform sampler2D uSlope1, uSlope2; uniform vec4 uL;
      varying vec3 vW; varying vec2 vP; varying float vFoam;
      void main() {
        vec3 upW = uUpW;
        vec2 s = vec2(0.0);
        if (uHasFFT > 0.5) s = texture2D(uSlope1, vP / uL.y).xy * 0.5 + texture2D(uSlope2, vP / uL.z).xy * 0.9;
        vec3 ex = uExW, ez = uEzW;
        vec3 N = normalize(upW - ex * s.x - ez * s.y);
        vec3 V = normalize(cameraPosition - vW);
        float NoV = max(dot(N, V), 0.0);
        float fres = 0.02 + 0.98 * pow(1.0 - NoV, 5.0);
        vec3 body = mix(vec3(0.004, 0.05, 0.08), vec3(0.03, 0.26, 0.33), clamp(0.5 + 0.5 * dot(N, uSun), 0.0, 1.0));
        vec3 sky = mix(vec3(0.10, 0.28, 0.42), vec3(0.55, 0.78, 0.92), pow(clamp(dot(reflect(-V, N), upW), 0.0, 1.0), 0.6));
        vec3 col = mix(body, sky, fres);
        vec3 H = normalize(uSun + V);
        col += vec3(1.0, 0.96, 0.86) * pow(max(dot(N, H), 0.0), 380.0) * 1.6;
        float foam = smoothstep(0.55, 0.95, vFoam + length(s) * 0.6);
        col = mix(col, vec3(0.78, 0.9, 0.95), foam * 0.55);
        gl_FragColor = vec4(col, uAlpha * (0.55 + 0.45 * fres) + foam * 0.2);
      }`,
  });
  const oceanMesh = new THREE.Mesh(geo, oceanMaterial);
  oceanMesh.matrixAutoUpdate = false;
  oceanMesh.renderOrder = 5;

  function setLevel(level) {
    const origin = o.floorPoint.clone().add(up.clone().multiplyScalar(level));
    oceanMesh.matrix.copy(basis).setPosition(origin);
    oceanMesh.matrixWorldNeedsUpdate = true;
    surfaceMaterial.uniforms.uLevel.value = level;
  }
  setLevel(0.2);

  return {
    surfaceMaterial, oceanMesh, sun, setLevel,
    update(t, dt) {
      if (o.ocean) {
        o.ocean.update(Math.min(0.05, Math.max(0.008, dt)));
        if (o.caustics) o.caustics.update(sun);
        oceanMaterial.uniforms.uDisp1.value = o.ocean.displacement[1];
        oceanMaterial.uniforms.uDisp2.value = o.ocean.displacement[2];
        oceanMaterial.uniforms.uSlope1.value = o.ocean.slope[1];
        oceanMaterial.uniforms.uSlope2.value = o.ocean.slope[2];
      }
      surfaceMaterial.uniforms.uT.value = t;
      oceanMaterial.uniforms.uT.value = t;
    },
    dispose() { surfaceMaterial.dispose(); oceanMaterial.dispose(); geo.dispose(); },
  };
}
