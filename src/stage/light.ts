import * as THREE from "three";
import { HDRLoader } from "three/addons/loaders/HDRLoader.js";
import type { Ground, Mood } from "./scene.ts";

type Look = {
  sky: string;
  /** Where the sun or key light stands in the photograph, so that shadows agree with it. */
  sun: [number, number, number];
  color: string;
  power: number;
  environment: number;
  background: number;
  blur: number;
  exposure: number;
  /** Outdoors the horizon is far away: the sky is a sharp picture of its own, and the ground reaches it. */
  open?: true;
  /** What the air looks like at the horizon of the photograph. */
  haze: string;
};
export const moods: Record<Mood, Look> = {
  studio: { sky: "studio", haze: "#8d8a86", sun: [0.556, 0.8, 0.6], color: "#fff4e6", power: 2.6, environment: 0.85, background: 0.2, blur: 0.6, exposure: 0.95 },
  workshop: { sky: "workshop", haze: "#6b5a48", sun: [0.3, 0.9, 0.45], color: "#ffe2bd", power: 2.2, environment: 0.85, background: 0.55, blur: 0.3, exposure: 0.95 },
  day: { sky: "day", haze: "#909ab1", sun: [0.556, 0.74, 0.379], color: "#fff1da", power: 4.6, environment: 0.85, background: 1.5, blur: 0, exposure: 0.82, open: true },
  overcast: { sky: "overcast", haze: "#969491", sun: [0.6, 0.78, 0.1], color: "#f1f4f7", power: 1.1, environment: 0.95, background: 1.3, blur: 0, exposure: 0.85, open: true },
  dusk: { sky: "dusk", haze: "#8f98a6", sun: [0.799, 0.26, 0.598], color: "#ffae6b", power: 4.6, environment: 0.62, background: 1.1, blur: 0, exposure: 0.9, open: true },
  night: { sky: "night", haze: "#9dacbf", sun: [0.777, 0.33, 0.558], color: "#a9c2ef", power: 1.5, environment: 0.32, background: 0.26, blur: 0, exposure: 1.05, open: true },
};
const metres: Record<Exclude<Ground, "none">, number> = { cobbles: 2.2, concrete: 3, forest: 2.4, grass: 2.2, dirt: 6, planks: 2.4, snow: 2.6, rock: 5 };

/** Photographed skies light the scene and stand behind it. One directional light adds the sun's shadows. */
export function lights(scene: THREE.Scene, renderer: THREE.WebGLRenderer) {
  const skies = new Map<string, Promise<{ sky: THREE.Texture; light: THREE.Texture }>>();
  const generator = new THREE.PMREMGenerator(renderer);
  const sky = (name: string, open?: true) => {
    let ready = skies.get(name);
    if (!ready) skies.set(name, ready = Promise.all([new HDRLoader().loadAsync(`stage/sky/${name}.hdr`), open && new THREE.TextureLoader().loadAsync(`stage/sky/${name}.jpg`)]).then(([texture, picture]) => {
      texture.mapping = THREE.EquirectangularReflectionMapping;
      // The directional light already is the sun. Its disc in the photograph would add it twice and leave sparks.
      const data = texture.image.data as Uint16Array, most = THREE.DataUtils.toHalfFloat(24);
      for (let i = 0; i < data.length; i++) if (data[i] > most && data[i] < 0x8000) data[i] = most;
      texture.needsUpdate = true;
      if (picture) {
        picture.mapping = THREE.EquirectangularReflectionMapping;
        picture.colorSpace = THREE.SRGBColorSpace;
      }
      return { sky: picture || texture, light: generator.fromEquirectangular(texture).texture };
    }));
    return ready;
  };
  const sun = new THREE.DirectionalLight();
  sun.castShadow = true;
  sun.shadow.mapSize.set(4096, 4096);
  sun.shadow.bias = -0.0003;
  sun.shadow.radius = 3;
  scene.add(sun, sun.target);
  return {
    async apply(mood: Mood, size: number, centre: THREE.Vector3, haze = 0, turn = 0) {
      const look = moods[mood], angle = THREE.MathUtils.degToRad(turn), way = new THREE.Vector3(...look.sun).normalize().applyAxisAngle(new THREE.Vector3(0, 1, 0), angle);
      sun.color.set(look.color);
      sun.intensity = look.power;
      sun.target.position.copy(centre);
      sun.position.copy(centre).addScaledVector(way, size * 3);
      const frame = sun.shadow.camera;
      frame.left = frame.bottom = -size * 1.2;
      frame.right = frame.top = size * 1.2;
      frame.near = size * 0.1;
      frame.far = size * 6.5;
      frame.updateProjectionMatrix();
      sun.shadow.normalBias = size * 0.0012;
      scene.fog = null;
      if (haze > 0) {
        const fog = new THREE.FogExp2("#ffffff", haze);
        // As bright as the sky behind it, which may be beyond white.
        fog.color.set(look.haze).multiplyScalar(look.background);
        scene.fog = fog;
      }
      const maps = await sky(look.sky, look.open);
      scene.environment = maps.light;
      scene.background = maps.sky;
      // The whole photograph turns, so that its sun stays where the shadows say.
      scene.backgroundRotation.set(0, angle, 0);
      scene.environmentRotation.set(0, angle, 0);
      scene.backgroundBlurriness = look.blur;
      scene.backgroundIntensity = look.background;
      scene.environmentIntensity = look.environment;
      renderer.toneMappingExposure = look.exposure;
    },
  };
}

/** A disc of photographed ground that fades into the sky. Its texture keeps its true size on any disc. */
export function groundDisc() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  const context = canvas.getContext("2d")!;
  const fade = context.createRadialGradient(128, 128, 36, 128, 128, 127);
  fade.addColorStop(0, "#fff");
  fade.addColorStop(0.35, "#c8c8c8");
  fade.addColorStop(1, "#000");
  context.fillStyle = fade;
  context.fillRect(0, 0, 256, 256);
  const alphaMap = new THREE.CanvasTexture(canvas);
  const material = new THREE.MeshStandardMaterial({ alphaMap, transparent: true, metalness: 0, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  // The rim is stretched over the disc and the surface is not, so each needs coordinates of its own.
  const geometry = new THREE.CircleGeometry(1, 128).rotateX(-Math.PI / 2);
  geometry.setAttribute("uv1", geometry.attributes.uv.clone());
  alphaMap.channel = 1;
  const disc = new THREE.Mesh(geometry, material);
  disc.receiveShadow = true;
  disc.renderOrder = -1;
  disc.userData.guide = true;
  const loader = new THREE.TextureLoader(), loaded = new Map<string, Promise<THREE.Texture[]>>();
  return {
    disc,
    async lay(surface: Ground, diameter: number, tint: string) {
      disc.visible = surface !== "none" && diameter > 0;
      if (surface === "none" || !disc.visible) return;
      disc.scale.setScalar(diameter / 2);
      let maps = loaded.get(surface);
      if (!maps) loaded.set(surface, maps = Promise.all(["color", "normal", "arm"].map(async (kind) => {
        const map = await loader.loadAsync(`stage/ground/${surface}-${kind}.jpg`);
        map.wrapS = map.wrapT = THREE.RepeatWrapping;
        map.anisotropy = 16;
        if (kind === "color") map.colorSpace = THREE.SRGBColorSpace;
        return map;
      })));
      const [color, normal, arm] = await maps;
      for (const map of [color, normal, arm]) map.repeat.setScalar(diameter / metres[surface]);
      Object.assign(material, { map: color, normalMap: normal, roughnessMap: arm, aoMap: arm });
      material.color.set(tint);
      material.needsUpdate = true;
    },
  };
}
