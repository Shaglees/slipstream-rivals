// The 3D look of Slipstream Rivals. The race itself (who is where, who is out)
// lives in index.html and knows nothing about this file: every frame it hands
// over a picture of the race, and this draws it. No pictures are downloaded:
// snow, ice, sky and ships are all made here.
//
// Twelve techniques, each with its own switch in K:
//   noise   procedural noise       snow, ice, rock and clouds
//   normal  normal maps            grooves in the snow, cracks in the ice
//   rough   roughness map          ice shines, snow doesn't
//   ao      ambient occlusion      dark corners, and a dark spot under each ship
//   sky     HDRI sky               a bright evening sky that also lights the scene
//   shadow  soft shadows           the trees and the cliffs on the ice
//   mirror  planar reflection      the ice is a mirror
//   sss     subsurface scattering  low sun glows through the snow banks
//   parts   particles              snow off every ship, and snowfall
//   beams   volumetric light       headlights and sun rays you can see in the air
//   blur    motion blur            the canyon streaks past, the ships stay sharp
//   grade   color grade            film contrast, warm light, cold shade
import * as T from "./three.js";

const S = 0.1;                         // one unit of the race is 10 cm here
const ROW = 22, HALF = ROW / 2 * S;    // a slice of the canyon is 2.2 m, drawn in halves
const CH_ROWS = 16, CH_LEN = CH_ROWS * HALF, CHUNKS = 11;
const TREES = 11, ROCKS = 7;           // in each chunk
const SUN = new T.Vector3(-0.42, 0.40, -0.81).normalize();   // where it stands: ahead, to the left
const SX = new T.Vector3(0, 1, 0).cross(SUN).normalize(), SY = SUN.clone().cross(SX).normalize();   // across and up, seen from the sun
const SUN_COLOR = new T.Color(1.0, 0.80, 0.60), SUN_POWER = 4.3;
const HAZE = new T.Color(0.40, 0.45, 0.58);
const COLORS = [[1, 0.62, 0.10], [0.22, 0.85, 0.36], [1, 0.34, 0.16], [0.50, 0.34, 1]], MINE = [0.08, 0.62, 0.95];
const LEVELS = [
  { dpr: 0.85, samples: 0, mirror: 0.25, shadow: 768 },
  { dpr: 1.15, samples: 0, mirror: 0.34, shadow: 1024 },
  { dpr: 1.5, samples: 4, mirror: 0.42, shadow: 1024 },
  { dpr: 2, samples: 4, mirror: 0.5, shadow: 1536 },
];

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const mix = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const hash = (x, y) => { const h = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return h - Math.floor(h); };
function noise(x, y) {
  const i = Math.floor(x), j = Math.floor(y); let u = x - i, v = y - j;
  u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v);
  return mix(mix(hash(i, j), hash(i + 1, j), u), mix(hash(i, j + 1), hash(i + 1, j + 1), u), v);
}

const NOISE = /* glsl */`
float h21(vec2 p){ p = fract(p * vec2(.1031, .1130)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x * 7.31); }
float vn(vec2 p, float per){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f);
  return mix(mix(h21(mod(i,per)), h21(mod(i+vec2(1,0),per)), f.x), mix(h21(mod(i+vec2(0,1),per)), h21(mod(i+vec2(1,1),per)), f.x), f.y); }
float fbm(vec2 p, float per){ float a = .5, s = 0.; for (int k = 0; k < 5; k++) { s += a * vn(p, per); p *= 2.; per *= 2.; a *= .5; } return s; }
float crack(vec2 p, float per){ vec2 i = floor(p), f = fract(p); float a = 9., b = 9.;
  for (int y = -1; y < 2; y++) for (int x = -1; x < 2; x++) { vec2 o = vec2(x, y), c = mod(i + o, per);
    float d = length(o + vec2(h21(c), h21(c + 71.)) * .9 - f); if (d < a) { b = a; a = d; } else b = min(b, d); }
  return b - a; }`;

const QUAD_V = "varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }";

// What every solid thing shares: the switches, the two noise tiles, and how snow looks.
const COMMON = /* glsl */`
uniform vec4 uA, uB; uniform sampler2D tH, tN; uniform vec3 uSun, uSunColor;
uniform vec4 uShips[4]; uniform vec3 uShipColor[4]; uniform float uTime;
varying vec3 vW;
vec3 gWorldN; float gSnow, gIce, gSun;`;
const COMMON_V = "varying vec3 vW;";
const WORLD_V = /* glsl */`
vec4 wp = vec4(transformed, 1.);
#ifdef USE_INSTANCING
wp = instanceMatrix * wp;
#endif
vW = (modelMatrix * wp).xyz;`;

export function open(canvas, opts) {
  const K = { noise: 1, normal: 1, rough: 1, ao: 1, sky: 1, shadow: 1, mirror: 1, sss: 1, parts: 1, beams: 1, blur: opts.calm ? 0 : 1, grade: 1 };
  const gl = new T.WebGLRenderer({ canvas, antialias: false, alpha: false, stencil: false, depth: false, powerPreference: "high-performance", failIfMajorPerformanceCaveat: opts.level === undefined });   // no graphics chip: the flat drawing is better
  gl.debug.onShaderError = (g, program, vs, fs) => { console.error("look.js:", g.getProgramInfoLog(program), g.getShaderInfoLog(vs), g.getShaderInfoLog(fs)); stop(); };
  const chip = gl.getContext().getExtension("WEBGL_debug_renderer_info");
  if (opts.level === undefined && chip && /swiftshader|llvmpipe|software|basic render/i.test(gl.getContext().getParameter(chip.UNMASKED_RENDERER_WEBGL))) { gl.dispose(); throw new Error("no graphics chip"); }
  gl.outputColorSpace = T.LinearSRGBColorSpace; gl.toneMapping = T.NoToneMapping;
  gl.shadowMap.enabled = true; gl.shadowMap.type = T.PCFShadowMap; gl.shadowMap.autoUpdate = false;
  gl.autoClear = true; gl.info.autoReset = false;
  let dead = false;
  function stop() { if (dead) return; dead = true; opts.lost(); setTimeout(() => { gl.dispose(); gl.forceContextLoss(); }); }   // the flat drawing takes over, and the memory is free again
  canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); stop(); });

  // ───── small tools ─────
  const flatCam = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1), quad = new T.Mesh(new T.PlaneGeometry(2, 2)); quad.frustumCulled = false;
  const quadScene = new T.Scene(); quadScene.add(quad);
  const pass = (material, target) => { quad.material = material; gl.setRenderTarget(target); gl.render(quadScene, flatCam); gl.setRenderTarget(null); };
  const shader = (fragmentShader, uniforms = {}) => new T.ShaderMaterial({ vertexShader: QUAD_V, fragmentShader, uniforms, depthTest: false, depthWrite: false });
  const tile = (size) => new T.WebGLRenderTarget(size, size, { wrapS: T.RepeatWrapping, wrapT: T.RepeatWrapping, generateMipmaps: true, minFilter: T.LinearMipmapLinearFilter, magFilter: T.LinearFilter, depthBuffer: false, anisotropy: 4 });

  // ───── 1, 2, 3: noise, and the normal and roughness maps made from it ─────
  // tH: snow height, ice cracks, large patches, fine grain. tN: the slopes of the first two.
  const tH = tile(512), tN = tile(512);
  pass(shader(`varying vec2 vUv; ${NOISE}
    void main(){ vec2 p = vUv;
      float warp = fbm(p * 6. + 3., 6.);
      float drift = sin((p.x * 3. + p.y * 14. + warp * 1.6) * 6.28318) * .5 + .5;
      float snow = fbm(p * 16., 16.) * .62 + drift * .16 + vn(p * 128., 128.) * .12 + vn(p * 64. + 9., 64.) * .1;
      float c1 = crack(p * 7. + .35 * warp, 7.), c2 = crack(p * 19. + .2 * warp, 19.);
      float ice = smoothstep(0., .035, c1) * .6 + smoothstep(0., .05, c2) * .25 + .15 * vn(p * vec2(12., 200.), 12.);
      gl_FragColor = vec4(snow, ice, fbm(p * 5. + 20., 5.), fbm(p * 48., 48.)); }`), tH);
  pass(shader(`varying vec2 vUv; uniform sampler2D tH;
    void main(){ float e = 1. / 512.; vec2 a = texture2D(tH, vUv + vec2(e, 0.)).rg - texture2D(tH, vUv - vec2(e, 0.)).rg, b = texture2D(tH, vUv + vec2(0., e)).rg - texture2D(tH, vUv - vec2(0., e)).rg;
      gl_FragColor = vec4(vec2(a.x, b.x) * 3.2, vec2(a.y, b.y) * 1.6) * .5 + .5; }`, { tH: { value: tH.texture } }), tN);

  // ───── 5: the sky, brighter than a screen can show, also as light from all sides ─────
  const SKY = /* glsl */`${NOISE}
    vec3 sky(vec3 d, vec3 sun, float disc, float detail){
      float up = max(d.y, 0.), s = max(dot(d, sun), 0.);
      vec3 c = mix(vec3(.98, .68, .52), vec3(.27, .39, .64), smoothstep(0., .20, up));
      c = mix(c, vec3(.055, .14, .36), smoothstep(.14, .8, up));
      c += vec3(1., .5, .2) * pow(s, 5.) * .55 + vec3(1., .62, .32) * pow(s, 42.) * 1.5 + disc * vec3(1., .8, .55) * smoothstep(.9990, .9996, s) * 60.;
      vec2 q = d.xz / (d.y + .13) * .9;
      float k = fbm(q * 1.3 + 7., 999.), lit = k - fbm((q + sun.xz * .22) * 1.3 + 7., 999.);
      float cloud = smoothstep(.47, .78, k) * smoothstep(.01, .14, up);
      c = mix(c, mix(vec3(.34, .31, .44), vec3(1.35, .88, .66), clamp(.5 + lit * 3.2, 0., 1.)) * (1. + pow(s, 8.)), cloud * .85);
      float az = atan(d.x, -d.z), m = .045 + .15 * pow(vn(vec2(az * 5. + 40., 3.), 999.), 1.6) + .055 * vn(vec2(az * 17. + 90., 5.), 999.) + detail * .016 * fbm(vec2(az * 60. + 200., 1.), 999.);
      if (d.y < m) { vec2 rq = vec2(az * 26. + 300., d.y * 48. + 9.) + vn(vec2(az * 9. + 50., d.y * 12.), 999.) * 2.4; float ridge = fbm(rq, 999.) - fbm(rq + vec2(.55, .25), 999.);
        float lit = clamp(.42 + ridge * 3., 0., 1.); vec3 rock = mix(mix(vec3(.10, .13, .22), vec3(.26, .33, .50), smoothstep(.3, .8, d.y / m)), vec3(1.02, .70, .52), lit * smoothstep(.15, .7, d.y / m));
        c = mix(rock, vec3(.50, .48, .58), clamp(1. - d.y / m, 0., 1.) * .62 + .06); }
      return c; }`;
  const envTarget = new T.WebGLRenderTarget(256, 128, { type: T.HalfFloatType, depthBuffer: false });
  envTarget.texture.mapping = T.EquirectangularReflectionMapping;
  pass(shader(`varying vec2 vUv; uniform vec3 uSun; ${SKY}
    void main(){ float a = (vUv.x - .5) * 6.28318, e = (vUv.y - .5) * 3.14159; vec3 d = vec3(cos(e) * cos(a), sin(e), cos(e) * sin(a));
      gl_FragColor = vec4(d.y < 0. ? mix(vec3(.42, .46, .56), vec3(.30, .38, .52), min(1., -d.y * 2.)) : sky(d, uSun, 0., 0.), 1.); }`, { uSun: { value: SUN } }), envTarget);
  const pm = new T.PMREMGenerator(gl), env = pm.fromEquirectangular(envTarget.texture).texture; pm.dispose(); envTarget.dispose();

  const scene = new T.Scene(); scene.environment = env; scene.environmentIntensity = 0.62;
  const camera = new T.PerspectiveCamera(62, 1, 0.5, 260), mirrorCam = new T.PerspectiveCamera(62, 1, 0.5, 260);
  const sun = new T.DirectionalLight(SUN_COLOR, SUN_POWER); sun.castShadow = true; scene.add(sun, sun.target);
  Object.assign(sun.shadow.camera, { left: -36, right: 36, top: 36, bottom: -36, near: 1, far: 170 }); sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.05; sun.shadow.radius = 2.6;
  const plain = new T.AmbientLight(0xbfd0e4, 0); scene.add(plain);   // what lights the scene with the sky switched off

  const skyMat = new T.ShaderMaterial({ side: T.BackSide, depthWrite: false, uniforms: { uSun: { value: SUN }, uOn: { value: 1 } },
    vertexShader: "varying vec3 vD; void main(){ vD = position; gl_Position = (projectionMatrix * vec4(mat3(viewMatrix) * position, 1.)).xyww; }",
    fragmentShader: `varying vec3 vD; uniform vec3 uSun; uniform float uOn; ${SKY} void main(){ gl_FragColor = vec4(uOn > .5 ? sky(normalize(vD), uSun, 1., 1.) : vec3(.40, .56, .72), 1.); }` });
  const dome = new T.Mesh(new T.SphereGeometry(100, 24, 16), skyMat); dome.frustumCulled = false; dome.renderOrder = 5; scene.add(dome);

  const U = {
    uA: { value: new T.Vector4(1, 1, 1, 1) }, uB: { value: new T.Vector4(1, 1, 1, 1) }, tH: { value: tH.texture }, tN: { value: tN.texture }, uSun: { value: SUN },
    uSunColor: { value: new T.Vector3(SUN_COLOR.r, SUN_COLOR.g, SUN_COLOR.b).multiplyScalar(SUN_POWER) },
    uShips: { value: [0, 1, 2, 3].map(() => new T.Vector4(0, 0, 0, 0)) }, uShipColor: { value: [0, 1, 2, 3].map(() => new T.Vector3()) },
    uTime: { value: 0 }, tMirror: { value: null }, uMirror: { value: new T.Matrix4() }, uFlash: { value: new T.Vector3() }, uHaze: { value: new T.Vector3(HAZE.r, HAZE.g, HAZE.b) },
  };

  // Changes three's own material: "surface" sets color, roughness and slope, "glow" adds light that comes through or off it.
  function solid(params, surface, glow, head = "", vertexHead = "", vertex = "", alpha = "1.") {
    const m = new T.MeshStandardMaterial(params); m.own = { uHurt: { value: 0 } }; const key = vertex + surface + glow + alpha;
    m.customProgramCacheKey = () => key;
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, U, m.own);
      s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\n" + COMMON_V + vertexHead).replace("#include <project_vertex>", "#include <project_vertex>\n" + WORLD_V + vertex);
      s.fragmentShader = s.fragmentShader
        .replace("#include <common>", "#include <common>\n" + COMMON + head + /* glsl */`
          uniform vec3 uHaze;
          vec3 lamps(vec3 n){ vec3 sum = vec3(0.); for (int i = 0; i < 4; i++) { if (uShips[i].w < .5) continue;
            vec2 q = vW.xz - uShips[i].xy; float a = -q.y - 1.2, w = .55 + max(a, 0.) * .17; if (a < 0.) continue;
            vec3 l = normalize(vec3(-q.x, .8, a + .4)); l.z = max(l.z, .2);
            sum += vec3(1., .86, .62) * exp(-a * .085) * smoothstep(0., 2.5, a) * exp(-q.x * q.x / (w * w)) * max(.25, dot(n, l)); } return sum * 1.9; }
          vec3 tilt3(vec2 a, float k){ return vec3(a.x, 0., a.y) * k; }`)
        .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\n gSnow = 0.; gIce = 0.;")
        .replace("#include <normal_fragment_maps>", "gWorldN = inverseTransformDirection(normal, viewMatrix);\n float gAo = 1.;\n" + surface + "\n normal = normalize((viewMatrix * vec4(normalize(gWorldN), 0.)).xyz);")
        .replace("#include <lights_fragment_maps>", "#include <lights_fragment_maps>\n gSun = clamp(directLight.color.r / max(uSunColor.r, .01), 0., 1.);")
        .replace("#include <aomap_fragment>", `gAo = mix(1., gAo, uA.w); reflectedLight.indirectDiffuse *= gAo; reflectedLight.indirectSpecular *= gAo; reflectedLight.directDiffuse *= mix(1., gAo, .6);`)
        .replace("#include <opaque_fragment>", `vec3 V = normalize(cameraPosition - vW);
          outgoingLight += lamps(gWorldN) * diffuseColor.rgb * uB.w;\n${glow}
          float far = length(cameraPosition - vW), fogged = 1. - exp(-pow(far * .0070, 1.9));
          outgoingLight = mix(outgoingLight, (uHaze + vec3(.62, .34, .16) * pow(max(dot(-V, uSun), 0.), 6.)) , fogged * .92);
          gl_FragColor = vec4(min(outgoingLight, vec3(30.)), ${alpha});`);
    };
    return m;
  }
  const KEEP_ALPHA = { blending: T.CustomBlending, blendEquation: T.AddEquation, blendSrc: T.OneFactor, blendDst: T.OneFactor, blendSrcAlpha: T.ZeroFactor, blendDstAlpha: T.OneFactor };

  // Snow: 1 noise in its color, 2 grooves, 3 rough, 8 the sun through it.
  const SNOW = /* glsl */`
    vec4 h1 = texture2D(tH, vW.xz * .031), h2 = texture2D(tH, vW.xz * .19);
    vec2 s1 = texture2D(tN, vW.xz * .085).rg * 2. - 1., s2 = texture2D(tN, vW.xz * .36).rg * 2. - 1.;`;
  const THROUGH = /* glsl */`
    { float back = pow(max(dot(-V, uSun), 0.), 3.), wrap = clamp((dot(gWorldN, uSun) + .75) / 1.75, 0., 1.) - clamp(dot(gWorldN, uSun), 0., 1.);
      outgoingLight += uB.z * gSnow * (uSunColor * vec3(.13, .070, .065) * wrap * mix(.25, 1., gSun) + uSunColor * vec3(.30, .125, .070) * back * thin * mix(.2, 1., gSun) + vec3(.02, .060, .12) * (1. - gSun)); }`;

  const bankMat = solid({ roughness: 1, metalness: 0 }, /* glsl */`
    ${SNOW}
    vec2 side = abs(gWorldN.x) > .5 ? vW.zy : vW.xy; vec4 h3 = texture2D(tH, side * .07); vec2 s3 = texture2D(tN, side * .11).rg * 2. - 1.;
    float rock = (1. - smoothstep(.58, .74, gWorldN.y + (h3.b - .5) * .55 * uA.x)) * smoothstep(1.2, 3.4, vK.x);
    gSnow = 1. - rock;
    vec3 snow = vec3(.80, .84, .90) * (1. + uA.x * ((h1.b - .5) * .18 + (h2.r - .5) * .34));
    vec3 stone = mix(vec3(.13, .125, .145), vec3(.26, .22, .21), h3.r) * mix(1., .6 + h3.a, uA.x);
    diffuseColor.rgb = mix(snow, stone, rock);
    roughnessFactor = mix(.6, mix(.88 - .25 * h2.a, .78, rock), uA.z);
    gWorldN += uA.y * mix(tilt3(s1, 1.05) + tilt3(s2, .62), abs(gWorldN.x) > .5 ? vec3(0., s3.y, s3.x) * 1.5 : vec3(s3.x, s3.y, 0.) * 1.5, rock);
    gAo = vK.y * mix(1., .55 + .8 * h3.r, rock) * mix(1., .78 + .4 * h2.r, .7);
    float thin = (1. - smoothstep(.2, 3.2, vK.x)) * .9 + .25;
    float off = (vW.z - uFlash.y) * .22, nearMe = exp(-off * off) * step(0., (vW.x - uFlash.x) * uFlash.z);`,
    /* glsl */`${THROUGH}
    outgoingLight += vec3(1.9, .42, 1.25) * abs(uFlash.z) * nearMe * (1. - smoothstep(0., 1.3, vK.x));
    outgoingLight += vec3(.12, .50, .78) * (1. - smoothstep(0., .34, vK.x)) * .55;   // the edge that ends a race`,
    "varying vec2 vK; uniform vec3 uFlash;", "attribute vec2 aK; varying vec2 vK;", "vK = aK;");

  const floorMat = solid({ roughness: 1, metalness: 0 }, /* glsl */`
    ${SNOW}
    vec4 c1 = texture2D(tH, vW.xz * .047), c2 = texture2D(tH, vW.zx * .13 + .37); vec2 d1 = texture2D(tN, vW.xz * .047).ba * 2. - 1., d2 = texture2D(tN, vW.zx * .13 + .37).ba * 2. - 1.;
    float edge = min(vE.x, vE.y), lake = smoothstep(.40, .62, texture2D(tH, vec2(.31, vW.z * .0031)).b);
    gSnow = smoothstep(.50 + .22 * lake, .70 + .22 * lake, h1.b * .72 + h2.r * .30) * .92 * uA.x;
    gIce = 1. - gSnow;
    float line = (1. - c1.g) * .75 + (1. - c2.g) * .22;
    vec3 ice = mix(vec3(.016, .060, .082), vec3(.035, .115, .145), c1.b) + uA.x * line * vec3(.20, .30, .34);
    diffuseColor.rgb = mix(ice, vec3(.66, .71, .78) * (.86 + .3 * h2.r), gSnow);
    roughnessFactor = mix(.55, mix(.07 + .30 * line + .20 * h2.a * h2.a, .9, gSnow), uA.z);
    vec3 up = gWorldN;
    gWorldN += uA.y * mix(tilt3(d1, .26) + tilt3(d2, .12) + tilt3(s2, .02), tilt3(s1, .95) + tilt3(s2, .6), gSnow);
    gAo = mix(.16, 1., smoothstep(-.1, 1.3, edge)) * mix(1., .8 + .4 * h2.r, gSnow);
    float under = 1.; for (int i = 0; i < 4; i++) if (uShips[i].w > .5) { vec2 q = (vW.xz - uShips[i].xy) / vec2(1.05, 1.35); under *= 1. - .92 * exp(-dot(q, q) * 1.2); }
    gAo *= under;`,
    /* glsl */`
    { vec3 n = normalize(gWorldN); float nv = clamp(dot(n, V), 0., 1.), fres = .10 + .90 * pow(1. - nv, 4.);
      vec4 m = uMirror * vec4(vW, 1.); vec2 uv = m.xy / m.w + n.xz * .11;
      vec3 seen = texture2D(tMirror, uv).rgb;
      outgoingLight += uB.y * gIce * min(seen, vec3(6.)) * fres * mix(.9, .25, roughnessFactor) * mix(.2, 1., gAo) * 1.5; }
    float thin = .1;
    ${THROUGH}
    for (int i = 0; i < 4; i++) if (uShips[i].w > .5) { vec2 q = vW.xz - uShips[i].xy - vec2(0., 1.3); outgoingLight += uShipColor[i] * exp(-dot(q, q) * vec2(.9, 0.).x) * .55 * (.25 + gSnow * .6); }`,
    "varying vec2 vE; uniform sampler2D tMirror; uniform mat4 uMirror;", "attribute vec2 aE; varying vec2 vE;", "vE = aE;");

  const treeMat = solid({ roughness: 1, metalness: 0, vertexColors: true, side: T.DoubleSide }, /* glsl */`
    vec4 h2 = texture2D(tH, vW.xz * .33 + vW.y * .21); vec2 s2 = texture2D(tN, vW.xy * .42 + vW.z * .2).rg * 2. - 1.;
    gSnow = smoothstep(.34, .62, vColor.g * .55 + gWorldN.y * .42 + (h2.r - .5) * 1.1 * uA.x);
    diffuseColor.rgb = mix(vec3(.022, .050, .036) * (.6 + .9 * h2.a), vec3(.74, .79, .86), gSnow);
    roughnessFactor = mix(.6, .86, uA.z); gWorldN += uA.y * vec3(s2.x, s2.y * .6, s2.y) * .8;
    gAo = .30 + .70 * vColor.r; float thin = .55;`, THROUGH);
  const rockMat = solid({ roughness: 1, metalness: 0, flatShading: true }, /* glsl */`
    vec4 h2 = texture2D(tH, vW.xz * .23 + vW.y * .1); vec2 s2 = texture2D(tN, vW.xy * .3 + vW.z * .2).rg * 2. - 1.;
    gSnow = smoothstep(.42, .7, gWorldN.y + (h2.r - .5) * .8 * uA.x);
    diffuseColor.rgb = mix(vec3(.15, .145, .165) * (.55 + .9 * h2.a), vec3(.76, .81, .88), gSnow);
    roughnessFactor = mix(.6, .8, uA.z); gWorldN += uA.y * vec3(s2.x, s2.y * .5, s2.y) * .8; gAo = mix(.55, 1., smoothstep(-.4, .5, gWorldN.y)); float thin = .3;`, THROUGH);

  // ───── the canyon ─────
  let rowAt = null, where = null;
  const edgeAt = (z, out) => { const k = -z / (ROW * S), i = Math.floor(k), t = k - i, a = rowAt(Math.max(0, i)), b = rowAt(Math.max(0, i + 1));
    out[0] = (mix(a.cx - a.hw, b.cx - b.hw, t) - 180) * S; out[1] = (mix(a.cx + a.hw, b.cx + b.hw, t) - 180) * S; return out; };
  const e2 = [0, 0];
  function height(x, z) {          // of the snow and the cliffs. 0 is the ice
    edgeAt(z, e2); const e = Math.max(e2[0] - x, x - e2[1]); if (e <= 0) return 0;
    const ax = Math.abs(x), n1 = noise(x * 0.45 + 50, z * 0.45), n2 = noise(x * 0.16, z * 0.13 + 30), n3 = noise(x * 0.07 + 9, z * 0.05);
    const wall = smooth(20, 27 + 5 * n3, ax);
    return smooth(0, 0.9, e) * (0.75 + 0.75 * n1) + smooth(0.4, 5, e) * 1.25 * n2 + wall * (5.5 + 10 * n3 + 2.2 * noise(x * 0.3, z * 0.3)) + smooth(33, 52, ax) * (7 + 12 * n2);
  }
  const IN = [0, 0.14, 0.34, 0.62, 1.0, 1.6, 2.4], OUT = [19.8, 21.2, 22.8, 24.6, 27, 30, 34, 40, 48, 60], COLS = IN.length + 3 + OUT.length;
  const chunks = [];
  const trees = new T.InstancedMesh(tree(), treeMat, CHUNKS * TREES), rocks = new T.InstancedMesh(rock(), rockMat, CHUNKS * ROCKS);
  for (const m of [trees, rocks]) { m.castShadow = m.receiveShadow = true; m.frustumCulled = false; scene.add(m); }
  function grid(cols) { const a = []; for (let r = 0; r < CH_ROWS; r++) for (let c = 0; c < cols - 1; c++) { const i = r * cols + c; a.push(i, i + 1, i + cols, i + 1, i + cols + 1, i + cols); } return a; }
  for (let i = 0; i < CHUNKS; i++) {
    const n = (CH_ROWS + 1) * COLS * 2, b = new T.BufferGeometry(), idx = [], half = (CH_ROWS + 1) * COLS, g = grid(COLS);
    for (const [name, size] of [["position", 3], ["normal", 3], ["aK", 2]]) b.setAttribute(name, new T.BufferAttribute(new Float32Array(n * size), size));
    for (let j = 0; j < g.length; j += 3) { idx.push(g[j], g[j + 2], g[j + 1]); } for (let j = 0; j < g.length; j += 3) idx.push(g[j] + half, g[j + 1] + half, g[j + 2] + half);
    b.setIndex(idx);
    const f = new T.BufferGeometry(), fn = (CH_ROWS + 1) * 2;
    for (const [name, size] of [["position", 3], ["normal", 3], ["aE", 2]]) f.setAttribute(name, new T.BufferAttribute(new Float32Array(fn * size), size));
    f.setIndex(grid(2));
    const bank = new T.Mesh(b, bankMat), floor = new T.Mesh(f, floorMat); bank.castShadow = bank.receiveShadow = floor.receiveShadow = true;
    bank.frustumCulled = floor.frustumCulled = true; b.boundingSphere = new T.Sphere(); f.boundingSphere = new T.Sphere();
    scene.add(bank, floor); chunks.push({ bank, floor, at: null, i });
  }
  const M = new T.Matrix4(), Q = new T.Quaternion(), P = new T.Vector3(), SC = new T.Vector3(), UP = new T.Vector3(0, 1, 0), ed = [0, 0];
  function build(c, at) {
    c.at = at; const z0 = -at * CH_LEN, b = c.bank.geometry, f = c.floor.geometry, p = b.attributes.position.array, n = b.attributes.normal.array, k = b.attributes.aK.array, fp = f.attributes.position.array, fa = f.attributes.normal.array, fe = f.attributes.aE.array;
    for (let r = 0; r <= CH_ROWS; r++) {
      const z = z0 - r * HALF; edgeAt(z, ed); const [l, h] = ed;
      for (let s = 0; s < 2; s++) { const i = (r * 2 + s), x = s ? h + 0.1 : l - 0.1; fp[i * 3] = x; fp[i * 3 + 1] = 0; fp[i * 3 + 2] = z; fa[i * 3 + 1] = 1; fe[i * 2] = x - l; fe[i * 2 + 1] = h - x; }
      for (let side = 0; side < 2; side++) {
        const dir = side ? 1 : -1, edge = side ? h : l, from = Math.abs(edge + dir * 2.4); let last = -99;
        const start = edge * dir;
        for (let j = 0; j < COLS; j++) {
          let a = j < IN.length ? start + IN[j] : j < IN.length + 3 ? mix(start + 2.4, 19.8, (j - IN.length + 1) / 4) : OUT[j - IN.length - 3];
          a = Math.max(a, last + 0.06); last = a;
          const x = a * dir, y = height(x, z), q = (side * (CH_ROWS + 1) + r) * COLS + j, e = a - start, o = e < 1 ? 0.08 : 0.4;
          const nx = height(x - o, z) - height(x + o, z), nz = height(x, z - o) - height(x, z + o), len = Math.hypot(nx, 2 * o, nz);
          p[q * 3] = x; p[q * 3 + 1] = y; p[q * 3 + 2] = z; n[q * 3] = nx / len; n[q * 3 + 1] = 2 * o / len; n[q * 3 + 2] = nz / len;
          const around = (height(x - 1.6, z) + height(x + 1.6, z) + height(x, z - 1.6) + height(x, z + 1.6)) / 4;
          k[q * 2] = e; k[q * 2 + 1] = clamp(1 - Math.max(0, around - y) * 0.42, 0.25, 1) * mix(0.55, 1, smooth(0, 0.5, e));
        }
      }
    }
    for (const g of [b, f]) { for (const a of Object.values(g.attributes)) a.needsUpdate = true; g.boundingSphere.center.set(0, 8, z0 - CH_LEN / 2); g.boundingSphere.radius = 66; }
    for (let t = 0; t < TREES; t++) {
      const a = hash(at, t), s = hash(at + 0.5, t) < 0.5 ? -1 : 1, near = t < 4, x = s * (near ? mix(20.2, 24, a) : mix(23, 46, a)), z = z0 - hash(at, t + 40) * CH_LEN, tall = mix(3.6, 8.2, hash(at, t + 80)) * (near ? 0.85 : 1);
      P.set(x, height(x, z) - 0.25, z); Q.setFromAxisAngle(UP, a * 40); SC.set(tall * 0.27, tall, tall * 0.27); trees.setMatrixAt(c.i * TREES + t, M.compose(P, Q, SC));
    }
    for (let t = 0; t < ROCKS; t++) {
      const a = hash(at + 0.25, t), s = a < 0.5 ? -1 : 1, x = s * mix(19.4, 31, hash(at, t + 120)), z = z0 - hash(at, t + 160) * CH_LEN, big = mix(0.5, 2, hash(at, t + 200));
      P.set(x, height(x, z) + big * 0.1, z); Q.setFromAxisAngle(SC.set(a, 1, 0.3).normalize(), a * 50); SC.set(big * 1.3, big, big); rocks.setMatrixAt(c.i * ROCKS + t, M.compose(P, Q, SC));
    }
    trees.instanceMatrix.needsUpdate = rocks.instanceMatrix.needsUpdate = true;
  }
  function tree() {                // tiers of drooping branches. color: r how open to the sky, g how much snow lies on it
    const p = [], col = [], idx = [], tiers = 7, seg = 14;
    for (let t = 0; t < tiers; t++) { const u = t / tiers, y = 0.10 + u * 0.80, r = (1 - u) ** 0.9 * 1.0 + 0.08, top = p.length / 3;
      p.push(0, y + 0.24 - u * 0.05, 0); col.push(0.75, 0.9, 0);
      for (let s = 0; s < seg; s++) { const a = (s + (t % 2) * 0.5) / seg * Math.PI * 2, tip = s % 2 ? 1 : 0.52, rr = r * tip * (0.82 + 0.36 * hash(s, t)), yy = y - (tip > 0.9 ? 0.045 + 0.03 * hash(t, s) : -0.02); p.push(Math.cos(a) * rr, yy, Math.sin(a) * rr); col.push(tip > 0.9 ? 1 : 0.3, tip > 0.9 ? 0.75 : 0.15, 0); }
      for (let s = 0; s < seg; s++) idx.push(top, top + 1 + (s + 1) % seg, top + 1 + s); }
    const base = p.length / 3; for (let s = 0; s < 5; s++) { const a = s / 5 * 6.2832; p.push(Math.cos(a) * 0.12, 0, Math.sin(a) * 0.12, Math.cos(a) * 0.08, 0.3, Math.sin(a) * 0.08); col.push(0.3, 0, 0, 0.1, 0, 0); }
    for (let s = 0; s < 5; s++) { const a = base + s * 2, b = base + (s + 1) % 5 * 2; idx.push(a, a + 1, b, b, a + 1, b + 1); }
    return shape(p, idx, col);
  }
  function rock() { const g = new T.IcosahedronGeometry(1, 1), p = g.attributes.position.array; for (let i = 0; i < p.length; i += 3) { const k = 0.72 + 0.5 * hash(Math.round(p[i] * 9), Math.round(p[i + 1] * 9) + Math.round(p[i + 2] * 9) * 3); p[i] *= k; p[i + 1] *= k; p[i + 2] *= k; } g.computeVertexNormals(); return g; }
  function shape(p, idx, col) { const g = new T.BufferGeometry(); g.setAttribute("position", new T.BufferAttribute(new Float32Array(p), 3)); if (col) g.setAttribute("color", new T.BufferAttribute(new Float32Array(col), 3)); g.setIndex(idx); g.computeVertexNormals(); return g; }

  // ───── the ships ─────
  const hull = (() => {            // a slim body, two swept wings, two tail fins. color: white takes the paint, dark is trim
    const p = [], col = [], idx = [], tone = (v) => col.push(v || 0.08, v || 0.08, v || 0.08);
    const ring = [[-1.5, 0.03, 0.03, 0.02], [-1.15, 0.16, 0.10, 0.03], [-0.6, 0.30, 0.19, 0.07], [0.05, 0.40, 0.25, 0.10], [0.65, 0.40, 0.24, 0.10], [1.0, 0.30, 0.19, 0.08]];
    ring.forEach(([z, w, h, y]) => { for (let s = 0; s < 10; s++) { const a = s / 10 * 6.2832, c = Math.cos(a), d = Math.sin(a); p.push(Math.sign(c) * Math.abs(c) ** 0.8 * w, y + (d > 0 ? d * h : d * h * 0.55), z); tone(d < -0.3 ? 0 : 1); } });
    for (let r = 0; r < ring.length - 1; r++) for (let s = 0; s < 10; s++) { const a = r * 10 + s, b = r * 10 + (s + 1) % 10; idx.push(a, b, a + 10, b, b + 10, a + 10); }
    const end = p.length / 3; p.push(0, 0.08, 0.97); tone(0); for (let s = 0; s < 10; s++) idx.push(end, 50 + s, 50 + (s + 1) % 10);
    const slab = (top, thick, tint) => { const a = p.length / 3, n = top.length; for (const q of top) { p.push(...q); tone(tint); } for (const q of top) { p.push(q[0], q[1] - thick, q[2]); tone(0); }
      for (let i = 1; i < n - 1; i++) { idx.push(a, a + i, a + i + 1, a + n, a + n + i + 1, a + n + i); } for (let i = 0; i < n; i++) { const j = (i + 1) % n; idx.push(a + i, a + n + i, a + j, a + j, a + n + i, a + n + j); } };
    for (const s of [-1, 1]) { const w = [[0.28, 0.12, -0.55], [0.95, 0.0, 0.50], [0.98, 0.0, 0.95], [0.30, 0.12, 0.72]].map((q) => [q[0] * s, q[1], q[2]]); if (s > 0) w.reverse(); slab(w, 0.05, 1);
      const t = [[0.92, 0.0, 0.48], [0.98, 0.42, 0.98], [0.98, 0.42, 1.16], [0.94, 0.0, 0.98]].map((q) => [q[0] * s, q[1], q[2]]), a = p.length / 3; for (const d of [0, 0.045]) for (const q of t) { p.push(q[0] - s * d, q[1], q[2]); tone(1); } idx.push(a, a + 1, a + 2, a, a + 2, a + 3, a + 4, a + 6, a + 5, a + 4, a + 7, a + 6, a, a + 4, a + 1, a + 1, a + 4, a + 5, a + 1, a + 5, a + 2, a + 2, a + 5, a + 6); }
    return shape(p, idx, col).toNonIndexed();
  })(); hull.computeVertexNormals();
  const glass = new T.SphereGeometry(1, 14, 8); glass.scale(0.17, 0.15, 0.48); glass.translate(0, 0.27, -0.28);
  const SHIP_SURFACE = /* glsl */`
    vec4 h2 = texture2D(tH, vP.xz * .31 + .2), h4 = texture2D(tH, vP.xy * .8 + vP.z * .5);
    #ifdef GLASS
    diffuseColor.rgb = vec3(.01, .014, .02); roughnessFactor = .08;
    #else
    gSnow = smoothstep(.60, .80, h2.r + gWorldN.y * .20 - .10 + vP.z * .06) * .8 * uA.x;
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.78, .83, .9), gSnow); metalnessFactor *= 1. - gSnow;
    roughnessFactor = mix(.45, mix(.20 + .34 * h4.a, .9, gSnow), uA.z);
    gWorldN += uA.y * vec3(h4.r - .5, 0., h2.a - .5) * .22;
    vec4 h5 = texture2D(tH, vP.xz * .47 + vP.y * .9 + .13); float spot = h5.r * .62 + h5.a * .38, deep = 1. - smoothstep(uHurt * .34 + .24, uHurt * .34 + .33, spot);
    burnt = deep * step(.01, uHurt); rim = burnt * (1. - burnt) * 4. * smoothstep(.25, .8, uHurt);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.022, .018, .017) * (.5 + h4.r), burnt); metalnessFactor *= 1. - burnt; roughnessFactor = mix(roughnessFactor, .95, burnt); gWorldN += burnt * vec3(h5.a - .5, 0., h4.a - .5) * 1.3;
    #endif
    gAo = smoothstep(-1.2, .35, gWorldN.y) * .7 + .3; float thin = .1;`;
  const shipMats = [0, 1, 2, 3].map(() => solid({ roughness: 1, metalness: 0.35, vertexColors: true, side: T.DoubleSide }, "float burnt = 0., rim = 0.;" + SHIP_SURFACE, "outgoingLight += vec3(3.2, .75, .12) * rim * (.75 + .25 * sin(uTime * 9. + vP.z * 6.));", "varying vec3 vP; uniform float uHurt;", "varying vec3 vP;", "vP = position;", "0."));
  const glassMat = solid({ roughness: 0.1, metalness: 0.1 }, "#define GLASS\n" + SHIP_SURFACE, "", "varying vec3 vP;", "varying vec3 vP;", "vP = position;", "0.");
  for (const m of shipMats) m.color.setRGB(1, 1, 1);
  const fireMat = (c) => new T.ShaderMaterial({ transparent: true, depthWrite: false, side: T.DoubleSide, ...KEEP_ALPHA, uniforms: { uC: { value: c }, uT: U.uTime },
    vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }",
    fragmentShader: "varying vec2 vUv; uniform vec3 uC; uniform float uT; void main(){ float a = pow(clamp(vUv.y, 0., 1.), 2.2) * (.8 + .2 * sin(uT * 70. + vUv.y * 9.)); gl_FragColor = vec4(mix(uC, vec3(1., .95, .9), vUv.y * .6) * a * 5., 0.); }" });
  const flame = (() => { const g = new T.CylinderGeometry(0.085, 0.01, 1.15, 10, 1, true); g.rotateX(-Math.PI / 2); return g; })();
  const nozzle = new T.CylinderGeometry(0.10, 0.12, 0.2, 12); nozzle.rotateX(Math.PI / 2);
  // ───── 10: the headlights, as light in the air ─────
  const beamMat = new T.ShaderMaterial({ transparent: true, depthWrite: false, side: T.DoubleSide, ...KEEP_ALPHA, uniforms: { tH: U.tH, uTime: U.uTime },
    vertexShader: "varying vec3 vW, vN; varying float vT; void main(){ vT = uv.y; vN = normalize(mat3(modelMatrix) * normal); vec4 w = modelMatrix * vec4(position, 1.); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }",
    fragmentShader: `varying vec3 vW, vN; varying float vT; uniform sampler2D tH; uniform float uTime;
      void main(){ float f = 1. - vT, side = pow(min(1., abs(dot(normalize(vN), normalize(cameraPosition - vW)))), 1.8);
        float dust = texture2D(tH, vW.xz * .11 + vec2(uTime * .05, vW.y * .2)).a;
        gl_FragColor = vec4(vec3(1., .84, .58) * side * pow(clamp(vT, 0., 1.), 1.7) * smoothstep(0., .1, vT) * (.35 + 1.3 * dust) * .6, 0.); }` });
  const beam = (() => { const L = 15, g = new T.CylinderGeometry(0.06, 1.75, L, 20, 1, true); g.translate(0, -L / 2, 0); g.rotateX(Math.PI / 2 - 0.035); return g; })();
  const ships = shipMats.map((mat) => {
    const g = new T.Group(), c = new T.Vector3(1, 1, 1), body = new T.Mesh(hull, mat), pod = new T.Mesh(glass, glassMat), fires = [], beams = [], fm = fireMat(c);
    body.castShadow = body.receiveShadow = true; g.add(body, pod);
    for (const s of [-1, 1]) { const n = new T.Mesh(nozzle, glassMat); n.position.set(s * 0.17, 0.11, 1.0); g.add(n);
      const f = new T.Mesh(flame, fm); f.position.set(s * 0.17, 0.11, 1.62); g.add(f); fires.push(f);
      const b = new T.Mesh(beam, beamMat); b.position.set(s * 0.36, 0.1, -0.9); b.renderOrder = 8; g.add(b); beams.push(b); }
    g.visible = false; scene.add(g); return { g, mat, c, fires, beams, lean: 0 };
  });

  // ───── what the ships leave behind: the line to line up with ─────
  const TR = 20, trailGeo = new T.BufferGeometry(), tp = new Float32Array(4 * TR * 2 * 3), tc = new Float32Array(4 * TR * 2 * 4), ti = [];
  for (let s = 0; s < 4; s++) for (let i = 0; i < TR - 1; i++) { const a = (s * TR + i) * 2; ti.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  trailGeo.setAttribute("position", new T.BufferAttribute(tp, 3).setUsage(T.DynamicDrawUsage)); trailGeo.setAttribute("aC", new T.BufferAttribute(tc, 4).setUsage(T.DynamicDrawUsage)); trailGeo.setIndex(ti);
  const trailMesh = new T.Mesh(trailGeo, new T.ShaderMaterial({ transparent: true, depthWrite: false, side: T.DoubleSide, ...KEEP_ALPHA,
    vertexShader: "attribute vec4 aC; varying vec4 vC; varying float vS; void main(){ vC = aC; vS = mod(float(gl_VertexID), 2.) * 2. - 1.; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }",
    fragmentShader: "varying vec4 vC; varying float vS; void main(){ gl_FragColor = vec4(vC.rgb * vC.a * (exp(-vS * vS * 9.) * 1.15 + .24 * (1. - vS * vS)), 0.); }" }));
  trailMesh.frustumCulled = false; trailMesh.renderOrder = 7; scene.add(trailMesh);

  // ───── rocks in the way, each with a warning light around it, and bolts ─────
  const POSTS = 40, spires = new T.InstancedMesh(rock(), rockMat, POSTS), ringGeo = new T.RingGeometry(0.86, 1.22, 28); ringGeo.rotateX(-Math.PI / 2);
  const glowMat = (power) => new T.ShaderMaterial({ transparent: true, depthWrite: false, side: T.DoubleSide, ...KEEP_ALPHA, uniforms: { uT: U.uTime },
    vertexShader: "attribute vec3 aC; varying vec3 vC; void main(){ vC = aC; gl_Position = projectionMatrix * viewMatrix * instanceMatrix * vec4(position, 1.); }",
    fragmentShader: `varying vec3 vC; uniform float uT; void main(){ gl_FragColor = vec4(vC * ${power}, 0.); }` });
  const rings = new T.InstancedMesh(ringGeo, glowMat("(.9 + .5 * sin(uT * 7.))"), POSTS), BOLTS = 72, streakGeo = new T.CylinderGeometry(0.08, 0.08, 1, 6, 1, true); streakGeo.rotateX(Math.PI / 2);
  const streaks = new T.InstancedMesh(streakGeo, glowMat("1."), BOLTS), streakColor = new Float32Array(BOLTS * 3), ringColor = new Float32Array(POSTS * 3);
  for (let i = 0; i < POSTS; i++) ringColor.set([2.2, 0.85, 0.12], i * 3);
  ringGeo.setAttribute("aC", new T.InstancedBufferAttribute(ringColor, 3)); streakGeo.setAttribute("aC", new T.InstancedBufferAttribute(streakColor, 3).setUsage(T.DynamicDrawUsage));
  spires.castShadow = spires.receiveShadow = true; rings.renderOrder = 6; streaks.renderOrder = 8; for (const m of [spires, rings, streaks]) { m.frustumCulled = false; m.count = 0; scene.add(m); }
  function litter(r, first) {      // once a frame: what stands and flies in the part of the canyon that is drawn
    let n = 0; const from = Math.max(0, Math.floor(first * CH_LEN / (ROW * S)));
    for (let k = from; k < from + 92 && n < POSTS; k++) { const p = rowAt(k).post; if (!p) continue; const x = (p.x - 180) * S, z = -p.d * S, a = p.r * S;
      Q.setFromAxisAngle(UP, k * 2.4); spires.setMatrixAt(n, M.compose(P.set(x, a * 0.45, z), Q, SC.set(a * 1.16, a * 1.35, a * 1.16))); Q.identity(); rings.setMatrixAt(n, M.compose(P.set(x, 0.05, z), Q, SC.set(a, 1, a))); n++; }
    spires.count = rings.count = n; spires.instanceMatrix.needsUpdate = rings.instanceMatrix.needsUpdate = true;
    n = 0; Q.identity(); for (const b of r.bolts || []) { if (n >= BOLTS) break; const c = b.mine ? MINE : COLORS[b.n % 4]; streaks.setMatrixAt(n, M.compose(P.set((b.x - 180) * S, 0.5, -b.d * S), Q, SC.set(1, 1, 1.9))); streakColor.set([c[0] * 5 + 0.9, c[1] * 5 + 0.9, c[2] * 5 + 0.9], n * 3); n++; }
    streaks.count = n; streaks.instanceMatrix.needsUpdate = streakGeo.attributes.aC.needsUpdate = true;
  }

  // ───── 9: snow in the air ─────
  const PN = 760, pos = new Float32Array(PN * 3), look = new Float32Array(PN * 4), par = []; for (let i = 0; i < PN; i++) par.push({ life: 0, max: 1, v: [0, 0, 0], size: 1, kind: 0, drag: 1 });
  const puffGeo = new T.BufferGeometry(); puffGeo.setAttribute("position", new T.BufferAttribute(pos, 3).setUsage(T.DynamicDrawUsage)); puffGeo.setAttribute("aL", new T.BufferAttribute(look, 4).setUsage(T.DynamicDrawUsage));
  const puffBlend = { transparent: true, depthWrite: false, blending: T.CustomBlending, blendEquation: T.AddEquation, blendSrc: T.OneFactor, blendDst: T.OneMinusSrcAlphaFactor, blendSrcAlpha: T.ZeroFactor, blendDstAlpha: T.OneFactor };
  const puffs = new T.Points(puffGeo, new T.ShaderMaterial({ ...puffBlend, uniforms: { uH: { value: 400 }, uSun: U.uSun },
    vertexShader: "attribute vec4 aL; varying vec4 vL; varying float vBack, vNear; uniform float uH; uniform vec3 uSun; void main(){ vL = aL; vec4 v = modelViewMatrix * vec4(position, 1.); vNear = smoothstep(4., 11., -v.z); vBack = pow(max(dot(normalize(position - cameraPosition), uSun), 0.), 3.); gl_PointSize = aL.x > 0. ? clamp(aL.x * uH / -v.z, 1., uH * .055) : 0.; gl_Position = projectionMatrix * v; }",
    fragmentShader: `varying vec4 vL; varying float vBack, vNear; void main(){ vec2 q = gl_PointCoord * 2. - 1.; float r = dot(q, q); if (r > 1.) discard; float a = vL.y * pow(1. - r, 2.) * vNear;
      vec3 c = mix(vec3(.40, .47, .62), vec3(1.25, .98, .80), clamp(.35 - q.y * .4 + vBack, 0., 1.)) * (1. + vBack * 1.6); if (vL.z > .5) { c = vec3(3.2, .55, 2.) ; } if (vL.z > 1.5) c = vec3(4., 1.1, .35); if (vL.z > 2.5) c = vec3(.045, .045, .055) + vec3(.10, .06, .03) * vBack; gl_FragColor = vec4(c * a, a); }` }));
  puffs.frustumCulled = false; puffs.renderOrder = 9; scene.add(puffs);
  let nextP = 0;
  function puff(x, y, z, vx, vy, vz, size, life, kind = 0, drag = 1.6) { const i = nextP++ % PN, p = par[i]; p.life = p.max = life; p.v[0] = vx; p.v[1] = vy; p.v[2] = vz; p.size = size; p.kind = kind; p.drag = drag; pos[i * 3] = x; pos[i * 3 + 1] = y; pos[i * 3 + 2] = z; }
  const FN = 420, fallGeo = new T.BufferGeometry(), fp = new Float32Array(FN * 3); for (let i = 0; i < FN * 3; i++) fp[i] = Math.random(); fallGeo.setAttribute("position", new T.BufferAttribute(fp, 3));
  const fall = new T.Points(fallGeo, new T.ShaderMaterial({ ...puffBlend, uniforms: { uT: U.uTime, uC: { value: new T.Vector3() }, uH: { value: 400 }, uSun: U.uSun },
    vertexShader: "uniform float uT, uH; uniform vec3 uC, uSun; varying float vA, vBack; void main(){ vec3 box = vec3(34., 15., 46.), p = position * box + vec3(uT * .8 + sin(uT + position.x * 40.) * .4, -uT * (1.1 + position.x), uT * .5); p = mod(p - uC + box * .5, box) - box * .5 + uC; p.y += 2.; vec4 v = viewMatrix * vec4(p, 1.); vA = (1. - smoothstep(20., 46., -v.z)) * smoothstep(1.5, 5., -v.z) * step(0., p.y); vBack = pow(max(dot(normalize(p - cameraPosition), uSun), 0.), 3.); gl_PointSize = clamp((.035 + .03 * position.y) * uH / max(-v.z, .1), 1., 9.); gl_Position = projectionMatrix * v; }",
    fragmentShader: "varying float vA, vBack; void main(){ vec2 q = gl_PointCoord * 2. - 1.; float a = vA * max(0., 1. - dot(q, q)) * .75; gl_FragColor = vec4((vec3(.62, .68, .82) + vec3(1.5, .95, .6) * vBack) * a, a); }" }));
  fall.frustumCulled = false; fall.renderOrder = 9; scene.add(fall);

  // ───── 10, 11, 12: sun rays, motion blur and the grade, over the finished picture ─────
  const F = { tC: { value: null }, tD: { value: null }, uInv: { value: new T.Matrix4() }, uWas: { value: new T.Matrix4() }, uBlur: { value: 1 }, uSunAt: { value: new T.Vector3() }, uRays: { value: 1 }, uGrade: { value: 1 }, uTime: U.uTime, uAspect: { value: 1 }, uOut: { value: 0 } };
  const film = shader(/* glsl */`varying vec2 vUv; uniform sampler2D tC, tD; uniform mat4 uInv, uWas; uniform float uBlur, uRays, uGrade, uTime, uAspect, uOut; uniform vec3 uSunAt;
    float rnd(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    vec3 aces(vec3 x){ return clamp((x * (2.51 * x + .03)) / (x * (2.43 * x + .59) + .14), 0., 1.); }
    void main(){
      vec4 c = texture2D(tC, vUv); float z = texture2D(tD, vUv).r, j = rnd(gl_FragCoord.xy + fract(uTime) * 61.);
      if (uBlur > 0.) { vec4 p = uInv * vec4(vec3(vUv, z) * 2. - 1., 1.); p /= p.w; vec4 q = uWas * p; vec2 v = (vUv - (q.xy / q.w * .5 + .5)) * uBlur; float l = length(v); v *= min(1., .055 / max(l, 1e-5));
        if (l > .0008) { vec3 s = c.rgb; float n = 1.; for (int i = 0; i < 9; i++) { vec4 t = texture2D(tC, vUv - v * ((float(i) + j) / 9. - .5)); float w = smoothstep(.5, 1., t.a); s += t.rgb * w; n += w; } c.rgb = mix(c.rgb, s / n, smoothstep(.3, .9, c.a)); } }
      if (uRays * uSunAt.z > 0.) { vec2 d = (uSunAt.xy - vUv) / 14. * .85, u = vUv + d * j; float s = 0., k = 1.; for (int i = 0; i < 14; i++) { u += d; float sky = u.y > 1. ? 1. : step(.99999, texture2D(tD, clamp(u, .001, .999)).r); s += sky * k; k *= .94; }
        vec2 o = (uSunAt.xy - vUv) * vec2(uAspect, 1.); c.rgb += vec3(1., .66, .38) * s / 14. * exp(-dot(o, o) * 1.9) * .40 * uSunAt.z; }
      vec3 x = c.rgb * (uGrade > .5 ? .80 : .62);
      if (uGrade > .5) { x = aces(x * .78); float y = dot(x, vec3(.2126, .7152, .0722)); x = mix(vec3(y), x, 1.14);
        x += mix(vec3(-.016, .004, .030), vec3(.026, .006, -.026), smoothstep(.08, .72, y)); x = mix(x, x * x * (3. - 2. * x), .34);
        vec2 e = vUv - .5; x *= 1. - dot(e, e) * .62; } else x = min(x, vec3(1.));
      x = mix(x, x * vec3(.52, .55, .62), uOut);
      x = mix(x * 12.92, 1.055 * pow(max(x, vec3(0.)), vec3(1. / 2.4)) - .055, step(.0031308, x));
      gl_FragColor = vec4(x + (j - .5) * (uGrade > .5 ? .018 : .004), 1.); }`, F);

  // ───── size and quality ─────
  let level = clamp(opts.level ?? (opts.touch ? 2 : 3), 0, 3), main = null, mirror = null, size = [0, 0];
  function targets() {
    const q = LEVELS[level], d = Math.min(q.dpr, window.devicePixelRatio || 1) * (opts.scale || 1), w = Math.max(2, Math.round(size[0] * d)), h = Math.max(2, Math.round(size[1] * d));
    if (main) { main.depthTexture.dispose(); main.dispose(); mirror.dispose(); }
    gl.setPixelRatio(1); gl.setSize(w, h, false);
    main = new T.WebGLRenderTarget(w, h, { type: T.HalfFloatType, samples: q.samples, depthBuffer: true }); main.depthTexture = new T.DepthTexture(w, h, T.UnsignedIntType);
    mirror = new T.WebGLRenderTarget(Math.max(2, Math.round(w * q.mirror)), Math.max(2, Math.round(h * q.mirror)), { type: T.HalfFloatType, depthBuffer: true });
    F.tC.value = main.texture; F.tD.value = main.depthTexture; U.tMirror.value = mirror.texture;
    if (sun.shadow.mapSize.x !== q.shadow) { sun.shadow.mapSize.set(q.shadow, q.shadow); if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; } }
    puffs.material.uniforms.uH.value = fall.material.uniforms.uH.value = h;
  }
  function resize(w, h) { if (w === size[0] && h === size[1] || !w || !h) return; size = [w, h]; camera.aspect = w / h; F.uAspect.value = w / h; targets(); fresh = true; }
  // Too slow in a race: a step down, until it is fast or at the bottom. If the
  // bottom is no faster than the top was, something else holds the frames back
  // (a phone saving power draws 30 a second): back to the top, and stay unless it gets worse.
  let spent = 0, frames = 0, warm = 20, before = 0, top = 0, capped = false, crawl = 0;
  function pace(dt) {
    if (opts.level !== undefined) return;
    if (dt > 0.1) { if (++crawl > 12) stop(); return; } crawl = 0;       // one long frame says nothing, a dozen in a row do
    if (warm > 0) { warm--; return; }
    spent += dt; if (++frames < 45) return; const avg = spent / frames; spent = frames = 0;
    if (avg < 1 / 48 || capped && avg < 1 / 24) { if (!capped) before = 0; return; }
    const to = (l) => { level = l; warm = 20; targets(); };
    if (level > 0) { if (!before) { before = avg; top = level; } to(level - 1); }
    else if (avg > 1 / 14) stop();
    else if (!capped) { capped = true; if (before && avg > before * 0.88) to(top); }
  }

  // ───── a frame ─────
  const was = new T.Matrix4(), now4 = new T.Matrix4(), cam = { x: 0, look: 0, roll: 0, fov: 60, back: 0 }, aim = new T.Vector3(), V3 = new T.Vector3(), BIAS = new T.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
  let fresh = true, warmed = false, t = 0, wake = 0, lastD = 0;
  const mid = (d) => { const k = Math.max(0, d / ROW), i = Math.floor(k), a = rowAt(i), b = rowAt(i + 1); return (mix(a.cx, b.cx, k - i) - 180) * S; };
  function draw(r, dt) {
    if (dead) return; if (r.racing) pace(dt); if (dead) return;
    gl.info.reset(); t += dt; U.uTime.value = t % 1000; rowAt = r.row;
    if (r.key !== where) { where = r.key; for (const c of chunks) c.at = null; fresh = true; }
    if (Math.abs(r.d - lastD) > 200) fresh = true; lastD = r.d;
    const z = -r.d * S, first = Math.floor((r.d * S - 17) / CH_LEN);
    for (let i = first; i < first + CHUNKS; i++) { const c = chunks[((i % CHUNKS) + CHUNKS) % CHUNKS]; if (c.at !== i) build(c, i); }
    litter(r, first);

    // who flies
    let n = 0; U.uShips.value.forEach((v) => (v.w = 0));
    for (const s of ships) s.g.visible = false;
    if (!warmed) for (const s of ships) { s.g.visible = warmed = true; s.g.position.set(0, 0.4, z - 15); }   // once, unseen, so that the first race doesn't wait for them
    tc.fill(0);
    for (const o of r.ships) { if (n > 3) break; const s = ships[n], c = o.me ? MINE : COLORS[o.n % 4], x = (o.x - 180) * S, oz = -o.d * S, y = 0.42 + Math.sin(t * 2.3 + o.n * 2) * 0.05;
      s.g.visible = true; s.g.position.set(x, y, oz); s.g.rotation.set(-0.03, -o.lean * 0.55, -o.lean * 1.25 + ((o.hull ?? 100) < 35 ? Math.sin(t * 31 + o.n) * 0.07 : 0)); s.mat.color.setRGB(c[0] * 0.85, c[1] * 0.85, c[2] * 0.85); s.c.set(c[0], c[1], c[2]).multiplyScalar(0.9).addScalar(0.06);
      const hurt = clamp(1 - (o.hull ?? 100) / 100, 0, 1); s.mat.own.uHurt.value = hurt;
      for (const f of s.fires) f.scale.set(o.on ? 1.5 : 1, o.on ? 1.5 : 1, (0.8 + 0.25 * Math.sin(t * 40 + n) + r.speed * 0.0012) * (o.on ? 2.3 : 1)); for (const b of s.beams) b.visible = K.beams > 0;
      s.g.scale.setScalar(o.away ? 0.8 : 1); if (o.away) { const k = (c[0] + c[1] + c[2]) / 6; s.mat.color.setRGB(k, k, k); s.c.set(0.06, 0.06, 0.06); } if (o.blink) s.g.visible = false; U.uShips.value[n].set(x, oz, o.lean, 1); U.uShipColor.value[n].copy(s.c).multiplyScalar(o.me && r.lined ? 1.6 : 1);
      const line = o.trail || []; line.forEach((q, i) => { if (i >= TR) return; const px = (q.x - 180) * S, pz = -q.d * S + 1.2, w = 0.10 + 0.34 * i / line.length, k = (n * TR + i) * 2, a = (i / line.length) ** 1.5 * (o.me && r.lined ? 1.3 : 0.75);
        for (let e = 0; e < 2; e++) { const v = (k + e) * 3; tp[v] = px + (e ? w : -w); tp[v + 1] = 0.30; tp[v + 2] = pz; const cc = o.me && r.lined ? [1.2, 1.2, 1.2] : c; tc.set([cc[0], cc[1], cc[2], a], (k + e) * 4); } });
      for (let i = line.length; i < TR; i++) { const k = (n * TR + i) * 2, last = line[line.length - 1]; for (let e = 0; e < 2; e++) tp.set(last ? [(last.x - 180) * S, 0.3, -last.d * S + 1.2] : [x, 0.3, oz], (k + e) * 3); }
      n++; }
    for (; n < 4; n++) for (let i = 0; i < TR * 2; i++) tp.set([0, -50, z], (n * TR * 2 + i) * 3);
    trailGeo.attributes.position.needsUpdate = trailGeo.attributes.aC.needsUpdate = true;

    // smoke from a hurt ship, and fire from one that is nearly done
    if (K.parts) for (const o of r.ships) { const h = o.hull ?? 100; if (h > 70 || o.blink && h > 40) continue; const x = (o.x - 180) * S, oz = -o.d * S, sp = r.speed * S;
      if (Math.random() < dt * mix(50, 12, h / 70)) puff(x + (Math.random() - 0.5) * 0.5, 0.65, oz + 0.5, (Math.random() - 0.5) * 0.8, 1.6 + Math.random(), -sp * 0.55, 0.28 + Math.random() * 0.3, 0.7 + Math.random() * 0.5, 3, 0.9);
      if (h < 38 && Math.random() < dt * 34) puff(x + (Math.random() - 0.5) * 0.6, 0.5, oz + 0.3, (Math.random() - 0.5) * 1.2, 1 + Math.random() * 1.6, -sp * 0.8, 0.10 + Math.random() * 0.12, 0.22 + Math.random() * 0.2, 2, 0.8); }
    // snow off the ships
    wake += dt * (K.parts ? 95 : 0); const emit = Math.min(4, Math.floor(wake)); wake -= Math.floor(wake);
    for (const o of r.ships) for (let i = 0; i < emit; i++) { const x = (o.x - 180) * S, oz = -o.d * S, e = Math.random() < 0.5 ? -1 : 1, sp = r.speed * S; puff(x + e * (0.35 + Math.random() * 0.5), 0.12, oz + 0.9 + Math.random() * 0.8, e * (1.2 + Math.random() * 2.4) - o.lean * 5, 1.2 + Math.random() * 2.6, -sp * (0.25 + Math.random() * 0.3), 0.07 + Math.random() * 0.2, 0.35 + Math.random() * 0.45); }
    for (let i = 0; i < PN; i++) { const p = par[i]; if (p.life <= 0) { look[i * 4] = 0; continue; } p.life -= dt; const f = Math.exp(-p.drag * dt); p.v[0] *= f; p.v[2] *= f; p.v[1] -= (p.kind > 2 ? -0.6 : p.kind > 1 ? 6 : 4.2) * dt;
      pos[i * 3] += p.v[0] * dt; pos[i * 3 + 1] = Math.max(0.03, pos[i * 3 + 1] + p.v[1] * dt); pos[i * 3 + 2] += p.v[2] * dt; const u = Math.max(0, p.life / p.max); look[i * 4] = p.size * (p.kind > 2 ? 2.6 - u * 1.8 : p.kind ? 1 : 1.7 - u * 0.9) * 1.6; look[i * 4 + 1] = (p.kind > 2 ? 0.62 : p.kind ? 1 : 0.34) * Math.min(1, u * 2) * Math.min(1, (1 - u) * 8 + 0.2); look[i * 4 + 2] = p.kind; }
    puffGeo.attributes.position.needsUpdate = puffGeo.attributes.aL.needsUpdate = true; puffs.visible = fall.visible = K.parts > 0;

    // the camera: behind the ship, turned a little into the next bend
    const mx = (r.x - 180) * S, ease = fresh ? 1 : 1 - Math.exp(-dt * 9), slow = fresh ? 1 : 1 - Math.exp(-dt * 3.2);
    cam.x += (mix(mid(r.d + 60), mx, 0.62) - cam.x) * ease; cam.look += (mix(mid(r.d + 330), mx, 0.35) - cam.look) * slow; cam.roll += (-r.lean * 0.10 - cam.roll) * ease; cam.fov += (mix(60, 70, clamp((r.speed - 200) / 260, 0, 1)) + (r.boost ? 7 : 0) - cam.fov) * slow;
    const wide = camera.aspect, hv = wide < 0.8 ? 2 * Math.atan(Math.tan(cam.fov * Math.PI / 360) * 0.8 / wide) * 180 / Math.PI : cam.fov;
    camera.fov = Math.min(82, hv); camera.updateProjectionMatrix();
    let tail = 0; for (const o of r.ships) { const b = (r.d - o.d) * S; if (b < 11) tail = Math.max(tail, b); } cam.back += (Math.min(7, tail) - cam.back) * (1 - Math.exp(-dt * 1.6));
    camera.position.set(cam.x + (r.shake ? (Math.random() - 0.5) * r.shake * 0.06 : 0), 7.3 + (r.shake ? (Math.random() - 0.5) * r.shake * 0.05 : 0) + cam.back * 0.42, z + 11.6 + cam.back * 0.95);
    aim.set(mix(cam.x, cam.look, 0.55), 0, z - 9.5 - (opts.foot() * 9)); camera.up.set(Math.sin(cam.roll), Math.cos(cam.roll), 0); camera.lookAt(aim); camera.updateMatrixWorld();
    fall.material.uniforms.uC.value.copy(camera.position).add(V3.set(0, -2, -20));

    // the switches
    U.uA.value.set(K.noise, K.normal, K.rough, K.ao); U.uB.value.set(K.sky, K.mirror, K.sss, K.beams ? 1 : 0.6);
    scene.environment = K.sky ? env : null; plain.intensity = K.sky ? 0 : 1.9; skyMat.uniforms.uOn.value = K.sky;
    if (r.flash > 0.02) U.uFlash.value.set(r.graze > 0 ? mx - 0.4 : mx + 0.4, z, r.flash * (r.graze > 0 ? 1 : -1)); else U.uFlash.value.z = 0;

    // 6: the sun's shadows, moved in whole steps so that their edges don't crawl
    const step = 72 / sun.shadow.mapSize.x, a = Math.round((cam.x * SX.x + (z - 21) * SX.z) / step) * step, b = Math.round((cam.x * SY.x + (z - 21) * SY.z) / step) * step;
    sun.target.position.copy(SX).multiplyScalar(a).addScaledVector(SY, b); sun.target.position.addScaledVector(SUN, -sun.target.position.y / SUN.y); sun.position.copy(SUN).multiplyScalar(85).add(sun.target.position); sun.target.updateMatrixWorld();
    if (sun.castShadow !== !!K.shadow) sun.castShadow = !!K.shadow; gl.shadowMap.needsUpdate = true;

    // 7: the same scene seen from under the ice
    const floors = (on) => { for (const c of chunks) c.floor.visible = on; };
    if (K.mirror) {
      mirrorCam.copy(camera, false); mirrorCam.position.y *= -1; mirrorCam.up.set(-camera.up.x, camera.up.y, 0); mirrorCam.lookAt(aim.x, -aim.y, aim.z); mirrorCam.updateMatrixWorld(); mirrorCam.projectionMatrix.copy(camera.projectionMatrix); mirrorCam.projectionMatrixInverse.copy(camera.projectionMatrixInverse);
      U.uMirror.value.copy(BIAS).multiply(mirrorCam.projectionMatrix).multiply(mirrorCam.matrixWorldInverse);
      U.tMirror.value = null; floors(false); fall.visible = false; for (const s of ships) for (const b of s.beams) b.visible = false;
      gl.setRenderTarget(mirror); gl.render(scene, mirrorCam); floors(true); fall.visible = K.parts > 0; for (const s of ships) for (const b of s.beams) b.visible = K.beams > 0; U.tMirror.value = mirror.texture;
    }
    gl.setRenderTarget(main); gl.render(scene, camera);

    now4.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse); F.uInv.value.copy(now4).invert(); F.uWas.value.copy(fresh ? now4 : was); was.copy(now4);
    F.uBlur.value = K.blur * clamp(0.0125 / Math.max(dt, 0.002), 0, 1.2); F.uGrade.value = K.grade; F.uRays.value = K.beams; F.uOut.value += ((r.dim ? 1 : 0) - F.uOut.value) * Math.min(1, dt * 4);
    V3.copy(SUN).multiplyScalar(200).add(camera.position); const ahead = V3.clone().sub(camera.position).dot(aim.clone().sub(camera.position)) > 0; V3.project(camera); F.uSunAt.value.set(V3.x * 0.5 + 0.5, V3.y * 0.5 + 0.5, ahead ? 1 : 0);
    pass(film, null); fresh = false;
  }

  const ray = new T.Vector3();
  return {
    K, draw, resize, get level() { return level; }, info: gl.info,
    burst(x, d, n, kind) { const wx = (x - 180) * S, wz = -d * S; for (let i = 0; i < n; i++) { const a = Math.random() * 6.28, v = (kind > 1 ? 9 : 4) * (0.4 + Math.random()), snow = kind > 1 && i % 2; puff(wx, 0.35 + Math.random() * 0.4, wz + Math.random() - 0.5, Math.cos(a) * v, 1.5 + Math.random() * v * 0.7, Math.sin(a) * v - 12, kind > 1 ? 0.10 + Math.random() * 0.22 : 0.05 + Math.random() * 0.05, 0.4 + Math.random() * 0.6, snow ? 0 : kind, 1.2); } },
    /** Where on the screen something is, in parts of its width and height. */
    spot(x, d, up) { ray.set((x - 180) * S, up, -d * S).project(camera); return { x: ray.x * 0.5 + 0.5, y: 0.5 - ray.y * 0.5, seen: ray.z < 1 }; },
    /** How much of the canyon the screen shows across, at the ship's distance. */
    wide(d) { const at = (x) => { ray.set(x, 0.45, -d * S).project(camera); return ray.x * 0.5; }, m = camera.position.x; return 20 / (at(m + 10) - at(m - 10)) / S; },
  };
}
