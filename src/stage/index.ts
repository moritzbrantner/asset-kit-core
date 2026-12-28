import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { KTX2Loader } from "three/addons/loaders/KTX2Loader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { clone } from "three/addons/utils/SkeletonUtils.js";
import { writeGlb } from "../glb.ts";
import type { KitManifest } from "../kit.ts";
import { measure } from "../measure.ts";
import { catalogue, pieceList } from "./catalogue.ts";
import { controlPanel, element, parse } from "./controls.ts";
import { lights, moods } from "./light.ts";
import type { Built, Mood, Showcase, ShowScene, Stage, Values } from "./scene.ts";
import "./stage.css";

export * from "./scene.ts";
export { element } from "./controls.ts";

type Probe = { ready: boolean; error?: string; scenes: { id: string; title: string }[]; facts: Record<string, string | number>; spread(): number };
declare global {
  interface Window { kitStage: Probe }
}

/** Fades the ground into the sky, so that no hard edge says where the stage ends. */
function rim() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  const context = canvas.getContext("2d")!;
  const fade = context.createRadialGradient(128, 128, 50, 128, 128, 127);
  fade.addColorStop(0, "#fff");
  fade.addColorStop(1, "#000");
  context.fillStyle = fade;
  context.fillRect(0, 0, 256, 256);
  return new THREE.CanvasTexture(canvas);
}

export async function showcase(options: Showcase) {
  const probe: Probe = window.kitStage = { ready: false, scenes: [], facts: {}, spread: () => 0 };
  const { theme } = options;
  for (const [key, value] of Object.entries(theme)) document.documentElement.style.setProperty(`--${key}`, value);
  document.title = `${options.title} · asset kit`;

  const canvas = element("canvas", { ariaLabel: "3D view. Drag to turn, scroll to zoom." });
  const heading = element("h2"), prose = element("p", { className: "prose" }), panel = element("div", { className: "controls" }), facts = element("dl");
  const status = element("p", { className: "status", role: "status" });
  const nav = element("nav", { ariaLabel: "Scenes" });
  const play = element("button", { type: "button" }, "Pause"), scrub = element("input", { type: "range", min: "0", step: "0.01", ariaLabel: "Time" }), clock = element("output");
  const timeline = element("div", { className: "timeline" }, play, scrub, clock);
  const download = element("button", { type: "button", className: "download" }, "Download scene as GLB");
  const light = element("select", { ariaLabel: "Light" }, ...(Object.keys(moods) as Mood[]).map((m) => element("option", { value: m }, m[0].toUpperCase() + m.slice(1))));
  document.body.replaceChildren(
    element("header", {},
      element("a", { className: "brand", href: "#" }, element("strong", {}, options.title), element("span", {}, options.tagline)),
      nav,
      element("footer", {}, element("a", { href: options.repository }, "Source and kit files"), element("a", { href: "kit/kit.json" }, "kit.json"))),
    element("main", {}, canvas, status, timeline),
    element("aside", {}, heading, prose, panel, element("div", { className: "control choice" }, element("span", { className: "name" }, "Light"), light), facts, download),
  );

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance", preserveDrawingBuffer: true });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38, 1, 0.05, 400);
  const orbit = new OrbitControls(camera, canvas);
  orbit.enableDamping = true;
  orbit.maxPolarAngle = Math.PI * 0.53;
  const lighting = lights(scene, renderer);
  const ground = new THREE.Mesh(new THREE.CircleGeometry(1, 96).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ roughness: 0.95, alphaMap: rim(), transparent: true, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }));
  ground.receiveShadow = true;
  ground.renderOrder = -1;
  scene.add(ground);
  const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4 }));
  const bloom = new UnrealBloomPass(new THREE.Vector2(4, 4), 0, 0.5, 1);
  composer.addPass(new RenderPass(scene, camera));
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  const manifest = await fetch("kit/kit.json").then((r) => {
    if (!r.ok) throw new Error(`kit.json: ${r.status}`);
    return r.json() as Promise<KitManifest>;
  });
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).setKTX2Loader(new KTX2Loader().setTranscoderPath("basis/").detectSupport(renderer));
  const files = new Map<string, Promise<{ scene: THREE.Group; animations: THREE.AnimationClip[] }>>();
  const stage: Stage = {
    kit: manifest, renderer,
    piece(key) {
      const found = manifest.pieces.find((p) => p.key === key);
      if (!found) throw new Error(`The kit has no piece ${key}`);
      return found;
    },
    async load(key, level = "lod0") {
      const piece = stage.piece(key);
      const { path } = piece.files.find((f) => f.level === level) ?? piece.files[0];
      let file = files.get(path);
      if (!file) files.set(path, file = loader.loadAsync(`kit/${path}`));
      const { scene, animations } = await file;
      return { scene: clone(scene) as THREE.Group, clips: animations };
    },
  };
  const scenes: ShowScene[] = [...options.scenes, ...(options.catalogue === false ? [] : [catalogue(manifest.pieces)])];
  probe.scenes = scenes.map(({ id, title }) => ({ id, title }));

  let current: ShowScene, values: Values, built: Built | undefined, mood: Mood = "studio", generation = 0, time = 0, playing = true, last = 0, refit = true;
  const still = () => new URLSearchParams(location.hash.split("?")[1]).get("still") === "1";

  function address() {
    const query = new URLSearchParams();
    for (const c of current.controls ?? []) if (values[c.key] !== c.value) query.set(c.key, typeof values[c.key] === "boolean" ? (values[c.key] ? "1" : "0") : String(values[c.key]));
    if (mood !== (current.mood ?? "studio")) query.set("light", mood);
    history.replaceState(null, "", `#/${current.id}${query.size ? `?${query}` : ""}`);
  }
  function showFacts() {
    if (!built) return;
    const cost = measure(built.object);
    probe.facts = { ...built.facts?.(), ...(current.id === "pieces" ? {} : { Triangles: cost.triangles.toLocaleString("en"), "Draw calls": cost.draws }) };
    facts.replaceChildren(...Object.entries(probe.facts).flatMap(([k, v]) => [element("dt", {}, k), element("dd", {}, String(v))]));
  }
  function frame() {
    const { min, max } = measure(built!.object).bounds;
    const box = new THREE.Box3(new THREE.Vector3(...min), new THREE.Vector3(...max));
    const ball = box.getBoundingSphere(new THREE.Sphere());
    const size = Math.max(ball.radius, 0.05);
    lighting.apply(mood, size, ball.center);
    const disc = current.ground ?? Math.max(12, size * 5);
    ground.visible = disc > 0;
    ground.scale.setScalar(Math.max(disc / 2, 0.001));
    (ground.material as THREE.MeshStandardMaterial).color.set(current.groundColor ?? "#8b8a80");
    camera.near = size / 200;
    camera.far = Math.max(size * 60, disc * 2);
    orbit.minDistance = size * 0.08;
    orbit.maxDistance = size * 9;
    if (refit) {
      camera.fov = current.camera?.fov ?? 38;
      if (current.camera) {
        orbit.target.fromArray(current.camera.target);
        camera.position.fromArray(current.camera.position);
        // A narrow screen needs more distance to keep the same width in view.
        if (camera.aspect < 1.2) camera.position.sub(orbit.target).multiplyScalar(Math.min(2.2, 1.2 / camera.aspect)).add(orbit.target);
      } else {
        const angle = THREE.MathUtils.degToRad(camera.fov) / 2;
        const distance = (size / Math.sin(Math.min(angle, Math.atan(Math.tan(angle) * camera.aspect)))) * 1.04;
        orbit.target.copy(ball.center);
        camera.position.copy(ball.center).addScaledVector(new THREE.Vector3(0.62, 0.42, 0.9).normalize(), distance);
      }
      refit = false;
    }
    camera.updateProjectionMatrix();
    orbit.update();
  }
  function draw() {
    bloom.strength = current.bloom ?? 0;
    bloom.enabled = bloom.strength > 0;
    composer.render();
  }
  async function build() {
    const mine = ++generation;
    probe.ready = false;
    status.textContent = "Building…";
    try {
      const next = await current.build(stage, values);
      if (mine !== generation) return next.dispose?.();
      if (built) {
        scene.remove(built.object);
        built.dispose?.();
      }
      built = next;
      built.object.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (mesh.isMesh && !o.userData.guide && !(mesh.material as THREE.Material).transparent) mesh.castShadow = mesh.receiveShadow = true;
      });
      scene.add(built.object);
      built.sample?.(time, camera);
      frame();
      showFacts();
      status.textContent = "";
      delete probe.error;
      draw();
      await renderer.compileAsync(scene, camera).catch(() => {});
      draw();
      probe.ready = mine === generation;
    } catch (error) {
      if (mine !== generation) return;
      console.error(error);
      probe.error = status.textContent = error instanceof Error ? error.message : String(error);
      probe.ready = true;
    }
  }
  function open() {
    const [path, query = ""] = location.hash.replace(/^#\/?/, "").split("?");
    const wanted = new URLSearchParams(query);
    const next = scenes.find((s) => s.id === path) ?? scenes[0];
    refit = next !== current || refit;
    current = next;
    values = Object.fromEntries((current.controls ?? []).map((c) => [c.key, parse(c, wanted.get(c.key))]));
    const asked = wanted.get("light") as Mood | null;
    mood = asked && moods[asked] ? asked : current.mood ?? "studio";
    light.value = mood;
    time = Number(wanted.get("t") ?? current.start ?? 0) || 0;
    playing = !still() && !matchMedia("(prefers-reduced-motion: reduce)").matches;
    heading.textContent = current.title;
    prose.textContent = current.text;
    for (const link of nav.querySelectorAll("a")) link.toggleAttribute("aria-current", link.hash === `#/${current.id}`);
    timeline.hidden = !current.duration;
    scrub.max = String(current.duration ?? 1);
    scrub.value = String(time);
    let wait: ReturnType<typeof setTimeout> | undefined;
    const rows = controlPanel(current.controls ?? [], values, (control, value) => {
      values[control.key] = value;
      address();
      if (control.live && built?.set) {
        built.set(values);
        built.sample?.(time, camera);
        showFacts();
      } else {
        clearTimeout(wait);
        wait = setTimeout(build, control.type === "range" ? 90 : 0);
      }
    });
    if (current.id === "pieces") {
      const level = (current.controls![1] as { value: string }).value;
      rows[0] = pieceList(manifest.pieces, String(values.piece), (key) => { values.piece = key; values.level = level; address(); refit = true; void build(); });
    }
    panel.replaceChildren(...rows);
    void build();
  }

  const groups = Map.groupBy(scenes, (s) => s.group ?? "See it work");
  nav.replaceChildren(...[...groups].map(([group, items]) => element("section", {}, element("h3", {}, group), ...items.map((s) => element("a", { href: `#/${s.id}` }, s.title)))));
  addEventListener("hashchange", open);
  light.onchange = () => { mood = light.value as Mood; address(); if (built) frame(); };
  play.onclick = () => { playing = !playing; };
  scrub.oninput = () => { playing = false; time = scrub.valueAsNumber; };
  download.onclick = async () => {
    if (!built) return;
    download.disabled = true;
    try {
      const bytes = await writeGlb(built.object, { clips: built.clips });
      const link = element("a", { href: URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "model/gltf-binary" })), download: `${current.id}.glb` });
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 5000);
    } catch (error) {
      status.textContent = `This view cannot be saved here: ${error instanceof Error ? error.message : error}. Use the files in the kit instead.`;
    }
    download.disabled = false;
  };
  const caster = new THREE.Raycaster();
  let pressed: [number, number] | undefined;
  canvas.addEventListener("pointerdown", (e) => { pressed = [e.clientX, e.clientY]; });
  canvas.addEventListener("pointerup", (e) => {
    if (!built?.pick || !pressed || Math.hypot(e.clientX - pressed[0], e.clientY - pressed[1]) > 4) return;
    const { left, top, width, height } = canvas.getBoundingClientRect();
    caster.setFromCamera(new THREE.Vector2(((e.clientX - left) / width) * 2 - 1, 1 - ((e.clientY - top) / height) * 2), camera);
    const hit = caster.intersectObject(built.object, true)[0];
    if (hit && built.pick(hit)) showFacts();
  });
  const size = () => {
    const { clientWidth: w, clientHeight: h } = canvas.parentElement!;
    renderer.setPixelRatio(still() ? 1 : Math.min(devicePixelRatio, 2));
    renderer.setSize(w, h, false);
    composer.setPixelRatio(renderer.getPixelRatio());
    composer.setSize(w, h);
    camera.aspect = w / Math.max(h, 1);
    camera.updateProjectionMatrix();
    if (built) draw();
  };
  new ResizeObserver(size).observe(canvas.parentElement!);
  size();
  probe.spread = () => {
    // How much the picture varies: a blank or single-colour frame gives almost nothing.
    draw();
    const small = document.createElement("canvas");
    small.width = small.height = 48;
    const context = small.getContext("2d", { willReadFrequently: true })!;
    context.drawImage(canvas, 0, 0, 48, 48);
    const { data } = context.getImageData(0, 0, 48, 48);
    let sum = 0, squares = 0;
    for (let i = 0; i < data.length; i += 4) { const v = data[i] * 0.3 + data[i + 1] * 0.59 + data[i + 2] * 0.11; sum += v; squares += v * v; }
    const n = data.length / 4;
    return Math.sqrt(squares / n - (sum / n) ** 2);
  };
  renderer.setAnimationLoop((now) => {
    const passed = Math.min((now - last) / 1000, 0.1);
    last = now;
    if (!built) return;
    if (current.duration) {
      if (playing) time = (time + passed) % current.duration;
      play.textContent = playing ? "Pause" : "Play";
      if (playing) scrub.value = String(time);
      clock.value = `${time.toFixed(1)} s`;
    } else if (playing) time += passed;
    if (still()) return;
    built.sample?.(time, camera);
    orbit.update();
    draw();
  });
  open();
}
