import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as THREE from "three";
import kit from "./fixture/kit.config.ts";
import { windmill } from "./fixture/windmill.ts";
import { buildKit, checkKit } from "../src/build.ts";
import { checkManifest, measure, random, readGlb, writeGlb } from "../src/index.ts";
import { shareImages } from "../src/share.ts";
import { fetchSource, openSource, sha256 } from "../src/sources.ts";

const png = Uint8Array.fromBase64("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==");

test("a model keeps its tree, materials, cost and motion through GLB", async () => {
  const { object, clips } = windmill(4);
  const { scene, clips: back } = await readGlb(await writeGlb(object, { clips }));
  const before = measure(object), after = measure(scene);
  expect(after.triangles).toBe(before.triangles);
  expect(after.materials).toEqual(before.materials);
  after.bounds.min.forEach((n, i) => expect(n).toBeCloseTo(before.bounds.min[i], 3));
  expect(back[0].duration).toBeCloseTo(4);
  const mixer = new THREE.AnimationMixer(scene);
  mixer.clipAction(back[0]).play();
  mixer.setTime(1);
  expect(Math.abs(scene.getObjectByName("rotor")!.quaternion.z)).toBeCloseTo(Math.SQRT1_2, 3);
});

test("instances, custom attributes, normalized colours and hidden guides", async () => {
  const geometry = new THREE.BoxGeometry();
  const { count } = geometry.attributes.position;
  geometry.setAttribute("_wind", new THREE.BufferAttribute(new Uint8Array(count * 4).fill(128), 4, true));
  geometry.setAttribute("color", new THREE.BufferAttribute(new Uint8Array(count * 3).fill(255), 3, true));
  const many = new THREE.InstancedMesh(geometry, new THREE.MeshStandardMaterial({ name: "leaf" }), 3);
  for (let i = 0; i < 3; i++) many.setMatrixAt(i, new THREE.Matrix4().makeTranslation(i * 2, 0, 0));
  const guide = new THREE.Mesh(new THREE.SphereGeometry(20), new THREE.MeshStandardMaterial());
  guide.userData.guide = true;
  const { scene } = await readGlb(await writeGlb(new THREE.Group().add(many, guide)));
  expect(measure(scene)).toMatchObject({ triangles: 36, bounds: { min: [-0.5, -0.5, -0.5], max: [4.5, 0.5, 0.5] } });
  let wind: THREE.BufferAttribute | undefined;
  scene.traverse((o) => { wind ??= (o as THREE.Mesh).geometry?.attributes._wind as THREE.BufferAttribute; });
  expect(wind!.getX(0)).toBeCloseTo(128 / 255);
});

test("shared images leave the GLB and keep their bytes", async () => {
  const map = new THREE.Texture();
  map.userData.image = { bytes: png, mimeType: "image/png" };
  const glb = await writeGlb(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ map })));
  const shared = shareImages(glb, "../textures/");
  expect([...shared.images.values()]).toEqual([png]);
  expect(new TextDecoder().decode(shared.glb)).toContain("../textures/");
  expect(new DataView(shared.glb.buffer).getUint32(8, true)).toBe(shared.glb.length);
});

test("seeded streams repeat and do not follow each other", () => {
  const a = random(4), b = random(4);
  const first = Array.from({ length: 2000 }, () => a());
  expect(first).toEqual(Array.from({ length: 2000 }, () => b()));
  expect(first.reduce((n, v) => n + v) / 2000).toBeCloseTo(0.5, 1);
  expect(random(4).fork("x")()).not.toBe(random(4).fork("y")());
});

test("the example kit builds, checks and can be a source for another kit", async () => {
  const root = await mkdtemp(join(tmpdir(), "kit-"));
  try {
    const manifest = await buildKit(kit, root, () => {});
    expect(await checkKit(kit, root)).toEqual([]);
    expect(manifest.pieces[0]).toMatchObject({ key: "windmill", clips: [{ name: "turn", seconds: 4 }], files: [{ level: "lod0" }, { level: "lod1", distance: 60 }] });
    expect(checkManifest(manifest, { triangles: 10, materials: 1, megabytes: 0.0001 })).toHaveLength(3);
    const tar = join(root, "example.tar");
    Bun.spawnSync(["tar", "-cf", tar, "-C", join(root, "dist/kit"), "."]);
    const source = { name: "example", url: `file://${tar}`, sha256: sha256(await readFile(tar)), license: "MIT", credit: "Test", publish: "*" as const };
    expect((await openSource(source, root)).entries).toHaveLength(2);
    const again = await buildKit({ ...kit, name: "second", pieces: undefined, sources: [source] }, root, () => {});
    expect(again.pieces[0]).toMatchObject({ key: "windmill", origin: { kind: "source", source: "example" }, collision: { boxes: [{ max: [0.5, 3, 0.5] }] } });
    expect(await checkKit({ ...kit, sources: [source] }, root)).toEqual([]);
    await expect(fetchSource({ ...source, name: "bad", sha256: "0".repeat(64) }, root)).rejects.toThrow("the pin says");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
