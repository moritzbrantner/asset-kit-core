import { expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as THREE from "three";
import kit from "./fixture/kit.config.ts";
import { windmill } from "./fixture/windmill.ts";
import { compressGlb, expandGlb } from "../src/compress.ts";
import { buildKit, checkKit, coarser, frames, sameMotion } from "../src/build.ts";
import { checkManifest, fuse, lost, measure, reduce, random, readGlb, writeGlb } from "../src/index.ts";
import { copyStage, packGeometry } from "../src/site.ts";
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

/** A round arm with an upper and a lower bone, bent by a clip. */
function arm() {
  const geometry = new THREE.CylinderGeometry(0.1, 0.1, 2, 12, 16).translate(0, 1, 0), { position } = geometry.attributes, n = position.count;
  const joints = new Uint8Array(n * 4), weights = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) { const w = THREE.MathUtils.smoothstep(position.getY(i), 0.7, 1.3); joints.set([0, 1, 0, 0], i * 4); weights.set([1 - w, w, 0, 0], i * 4); }
  geometry.setAttribute("skinIndex", new THREE.BufferAttribute(joints, 4));
  geometry.setAttribute("skinWeight", new THREE.BufferAttribute(weights, 4));
  const [upper, lower] = ["upper", "lower"].map((name) => Object.assign(new THREE.Bone(), { name })), root = new THREE.Group(), mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshStandardMaterial({ name: "hide" }));
  root.name = "arm"; mesh.name = "skin"; lower.position.y = 1; upper.add(lower); root.add(upper, mesh);
  root.updateMatrixWorld(true);
  mesh.bind(new THREE.Skeleton([upper, lower]));
  const bend = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 1.2);
  return { root, clip: new THREE.AnimationClip("bend", 1, [new THREE.QuaternionKeyframeTrack("lower.quaternion", [0, 1], [0, 0, 0, 1, ...bend.toArray()])]) };
}
/** Where the points of a skin are at one moment of a clip. */
function posed(root: THREE.Object3D, clip: THREE.AnimationClip, time: number) {
  const mixer = new THREE.AnimationMixer(root), points: THREE.Vector3[] = [];
  mixer.clipAction(clip).play();
  mixer.setTime(time);
  root.updateMatrixWorld(true);
  root.traverse((o) => { const mesh = o as THREE.SkinnedMesh; if (mesh.isSkinnedMesh) for (let i = 0; i < mesh.geometry.attributes.position.count; i++) points.push(mesh.getVertexPosition(i, new THREE.Vector3()).applyMatrix4(mesh.matrixWorld)); });
  return points;
}

test("a skin follows its bones the same way after a trip through GLB, also in a coarser level", async () => {
  const { root, clip } = arm(), bytes = await writeGlb(root, { clips: [clip] }), read = await readGlb(bytes);
  for (const time of [0, 0.5, 0.9]) {
    const before = posed(root, clip, time), after = posed(read.scene, read.clips[0], time);
    expect(after.length).toBe(before.length);
    for (const [i, p] of before.entries()) expect(after[i].distanceTo(p)).toBeLessThan(1e-5);
    if (time > 0.4) expect(Math.max(...after.map((p) => p.z))).toBeGreaterThan(0.4);
  }
  const less = await reduce(read.scene, 0.4, 0.2), top = posed(less, read.clips[0], 0.9);
  expect(measure(less).triangles).toBeLessThan(measure(root).triangles * 0.6);
  expect(Math.max(...top.map((p) => p.z))).toBeGreaterThan(0.4);
  root.getObjectByName("lower")!.visible = false;
  expect(writeGlb(root)).rejects.toThrow("lower");
});

test("fusing keeps the shape, the moving nodes and mirrored faces, and leaves one mesh per material", async () => {
  const red = new THREE.MeshStandardMaterial({ name: "red" }), blue = new THREE.MeshStandardMaterial({ name: "blue" });
  const root = new THREE.Group(), arm = new THREE.Group(), ball = new THREE.SphereGeometry(0.5, 32, 24);
  arm.name = "arm";
  arm.position.y = 3;
  arm.add(new THREE.Mesh(ball, red), new THREE.Mesh(ball, red).translateX(2));
  const mirrored = new THREE.Mesh(ball, blue);
  mirrored.scale.x = -1;
  root.add(arm, mirrored, new THREE.Mesh(ball, blue).translateX(-2), new THREE.Mesh(ball, red).translateZ(2));
  const fused = fuse(root, ["arm"]), before = measure(root), after = measure(fused);
  // A sphere has empty triangles at its poles in some builders. Nothing else may go.
  expect(after).toMatchObject({ bounds: before.bounds, draws: 3 });
  expect(after.triangles).toBeGreaterThan(before.triangles * 0.95);
  expect(fused.getObjectByName("arm")!.position.y).toBe(3);
  fused.traverse((o) => {
    const { geometry } = o as THREE.Mesh;
    if (!geometry) return;
    // Every face still looks the way its normals say.
    const [a, b, c, n] = Array.from({ length: 4 }, () => new THREE.Vector3());
    for (let i = 0; i < geometry.index!.count; i += 3) {
      const [x, y, z] = [0, 1, 2].map((k) => geometry.index!.getX(i + k));
      a.fromBufferAttribute(geometry.attributes.position, x); b.fromBufferAttribute(geometry.attributes.position, y).sub(a); c.fromBufferAttribute(geometry.attributes.position, z).sub(a);
      if (b.cross(c).length() > 1e-6) expect(b.dot(n.fromBufferAttribute(geometry.attributes.normal, x))).toBeGreaterThan(0);
    }
  });
  const coarse = measure(await reduce(fused, 0.25));
  expect(coarse.triangles).toBeLessThan(before.triangles * 0.4);
  coarse.bounds.max.forEach((n, i) => expect(Math.abs(n - before.bounds.max[i])).toBeLessThan(0.1));
});

test("a part that swings inside a fixed frame still does after fusing", () => {
  const root = new THREE.Group(), side = new THREE.Group(), arm = new THREE.Mesh(new THREE.BoxGeometry(1, 0.1, 0.1), new THREE.MeshStandardMaterial());
  side.position.set(3, 0, 0);
  side.rotation.y = Math.PI;
  arm.name = "arm";
  root.add(side.add(arm));
  const half = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 1);
  const clip = new THREE.AnimationClip("swing", 1, [new THREE.QuaternionKeyframeTrack("arm.quaternion", [0, 1], [0, 0, 0, 1, ...half.toArray()])]);
  expect(() => sameMotion(root, fuse(root, ["arm"]), clip, "arm")).toThrow("moves differently");
  sameMotion(root, fuse(root, ["arm", ...frames(root, [clip])]), clip, "arm");
});

test("a coarse level keeps thin legs and round wheels", async () => {
  const metal = new THREE.MeshStandardMaterial({ name: "metal" }), wood = new THREE.MeshStandardMaterial({ name: "wood" }), root = new THREE.Group();
  root.add(new THREE.Mesh(new THREE.TorusGeometry(1, 0.1, 24, 96), wood).translateY(3));
  for (const x of [-0.6, 0.6]) root.add(new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 2, 24, 8), metal).translateX(x).translateY(1));
  const fine = fuse(root);
  expect(lost(fine, await reduce(fine, 0.004, 0.06)).length).toBeGreaterThan(0);
  const coarse = await coarser(fine, 0.004, 120);
  expect(lost(fine, coarse)).toEqual([]);
  expect(measure(coarse).triangles).toBeLessThan(measure(fine).triangles * 0.4);
});

test("a missing leg is noticed although its metal is found elsewhere", () => {
  const metal = new THREE.MeshStandardMaterial({ name: "metal" }), table = (legs: number[]) => {
    const root = new THREE.Group();
    root.add(new THREE.Mesh(new THREE.BoxGeometry(2, 0.1, 1), metal).translateY(1));
    for (const x of legs) root.add(new THREE.Mesh(new THREE.BoxGeometry(0.05, 1, 0.05), metal).translateX(x).translateY(0.5));
    return root;
  };
  expect(lost(table([-0.9, 0, 0.9]), table([-0.9, 0.9]))).toEqual([expect.stringContaining("empty")]);
  expect(lost(table([-0.9, 0.9]), table([-0.9, 0.9]))).toEqual([]);
});

test("packed geometry comes back within a hair of what went in", async () => {
  const geometry = new THREE.TorusKnotGeometry(1, 0.3, 200, 24);
  geometry.setAttribute("_wind", new THREE.BufferAttribute(new Uint8Array(geometry.attributes.position.count * 4).map((_, i) => i % 251), 4, true));
  const { clips } = windmill(4), root = new THREE.Group().add(windmill(4).object, new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: new THREE.Color(1.4, 1, 1) })));
  const plain = await writeGlb(root, { clips }), small = await compressGlb(plain), back = await readGlb(await expandGlb(small)), before = await readGlb(plain);
  expect(small.length).toBeLessThan(plain.length * 0.5);
  expect(measure(back.scene).triangles).toBe(measure(before.scene).triangles);
  expect(back.clips[0].duration).toBeCloseTo(4);
  const meshes = (o: THREE.Object3D) => { const list: THREE.Mesh[] = []; o.traverse((n) => (n as THREE.Mesh).isMesh && list.push(n as THREE.Mesh)); return list; };
  const [a, b] = [before.scene, back.scene].map((s) => meshes(s).at(-1)!.geometry);
  let worst = 0;
  for (let i = 0; i < a.attributes.position.array.length; i++) worst = Math.max(worst, Math.abs(a.attributes.position.array[i] - b.attributes.position.array[i]));
  expect(worst).toBeLessThan(0.0006);
  expect([...b.attributes._wind.array]).toEqual([...a.attributes._wind.array]);
});

test("a page carries only the floors its scenes lay", async () => {
  const to = await mkdtemp(join(tmpdir(), "stage-"));
  await copyStage(to, ["grass"]);
  expect([...new Set((await readdir(join(to, "ground"))).map((f) => f.split("-")[0]))].sort()).toEqual(["concrete", "grass"]);
  expect((await readdir(join(to, "sky"))).length).toBeGreaterThan(5);
  await rm(to, { recursive: true });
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
    // The kit a game loads stays plain. Only the page's copy is packed.
    const ball = { key: "ball", title: "Ball", family: "Test", model: new THREE.Mesh(new THREE.SphereGeometry(1, 48, 32), new THREE.MeshStandardMaterial({ name: "ball" })), collision: "none" as const };
    const built = await buildKit({ ...kit, pieces: async () => [ball] }, root, () => {}), out = join(root, "dist/kit"), file = join(out, built.pieces[0].files[0].path);
    expect(new TextDecoder().decode(await readFile(file))).not.toContain("EXT_meshopt_compression");
    await packGeometry(out);
    const packed = (await Bun.file(join(out, "kit.json")).json()).pieces[0].files[0], bytes = await readFile(file);
    expect(new TextDecoder().decode(bytes)).toContain("EXT_meshopt_compression");
    expect([packed.bytes, packed.sha256]).toEqual([bytes.length, sha256(bytes)]);
    expect(packed.bytes).toBeLessThan(built.pieces[0].files[0].bytes);
    await expect(fetchSource({ ...source, name: "bad", sha256: "0".repeat(64) }, root)).rejects.toThrow("the pin says");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
