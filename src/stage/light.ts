import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import type { Mood } from "./scene.ts";

type Look = { zenith: string; horizon: string; low: string; sun: string; power: number; fill: number; at: [number, number, number]; environment: number; exposure: number };
export const moods: Record<Mood, Look> = {
  studio: { zenith: "#4d5358", horizon: "#7c8182", low: "#595d5e", sun: "#fff1df", power: 3.4, fill: 0.5, at: [5, 8, 6], environment: 0.62, exposure: 1 },
  day: { zenith: "#3f76ad", horizon: "#c8dbe2", low: "#8b9a8d", sun: "#fff0d2", power: 4.4, fill: 1.1, at: [6, 9, 4], environment: 0.38, exposure: 0.95 },
  overcast: { zenith: "#8b979e", horizon: "#c3c9c8", low: "#82877f", sun: "#eef2f4", power: 1.6, fill: 1.9, at: [2, 10, 3], environment: 0.5, exposure: 1 },
  dusk: { zenith: "#27324f", horizon: "#e29462", low: "#4b3f42", sun: "#ffad69", power: 4.2, fill: 0.7, at: [8, 3.1, 3], environment: 0.28, exposure: 1.02 },
  night: { zenith: "#070c18", horizon: "#1d2b40", low: "#10161f", sun: "#a9c3ec", power: 1.15, fill: 0.34, at: [-5, 7, 4], environment: 0.13, exposure: 1.12 },
};

/** One sky, one sun with shadows, one soft fill. Every scene and mood shares them. */
export function lights(scene: THREE.Scene, renderer: THREE.WebGLRenderer) {
  const generator = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  scene.environment = generator.fromScene(room, 0.04).texture;
  generator.dispose();
  const uniforms = { zenith: { value: new THREE.Color() }, horizon: { value: new THREE.Color() }, low: { value: new THREE.Color() }, sun: { value: new THREE.Vector3() }, glow: { value: new THREE.Color() } };
  const sky = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, depthTest: false, uniforms,
    vertexShader: "varying vec3 way; void main(){ way = position; vec4 p = projectionMatrix * mat4(mat3(viewMatrix)) * vec4(position, 1.); gl_Position = p.xyww; }",
    fragmentShader: `uniform vec3 zenith, horizon, low, sun, glow; varying vec3 way;
      void main(){ vec3 d = normalize(way);
        vec3 c = d.y > 0. ? mix(horizon, zenith, pow(d.y, .55)) : mix(horizon, low, pow(-d.y, .35));
        c += glow * (pow(max(dot(d, sun), 0.), 6.) * .16 + pow(max(dot(d, sun), 0.), 90.) * .35);
        gl_FragColor = vec4(c * (1. + (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - .5) * .022), 1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  }));
  sky.frustumCulled = false;
  sky.renderOrder = -1000;
  const sun = new THREE.DirectionalLight();
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.0002;
  sun.shadow.normalBias = 0.02;
  const fill = new THREE.HemisphereLight();
  scene.add(sky, sun, sun.target, fill);
  return {
    apply(mood: Mood, size: number, centre: THREE.Vector3) {
      const look = moods[mood];
      const way = new THREE.Vector3(...look.at).normalize();
      uniforms.zenith.value.set(look.zenith);
      uniforms.horizon.value.set(look.horizon);
      uniforms.low.value.set(look.low);
      uniforms.glow.value.set(look.sun);
      uniforms.sun.value.copy(way);
      sun.color.set(look.sun);
      sun.intensity = look.power;
      sun.target.position.copy(centre);
      sun.position.copy(centre).addScaledVector(way, size * 2.5);
      const frame = sun.shadow.camera;
      frame.left = frame.bottom = -size * 1.15;
      frame.right = frame.top = size * 1.15;
      frame.near = size * 0.2;
      frame.far = size * 5;
      frame.updateProjectionMatrix();
      sun.shadow.needsUpdate = true;
      fill.color.set(look.zenith).lerp(new THREE.Color("#ffffff"), 0.35);
      fill.groundColor.set(look.low);
      fill.intensity = look.fill;
      scene.environmentIntensity = look.environment;
      renderer.toneMappingExposure = look.exposure;
    },
  };
}
