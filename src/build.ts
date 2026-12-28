/// <reference path="./types.d.ts" />
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { validateBytes } from "gltf-validator";
import type * as THREE from "three";
import { compressGlb, expandGlb } from "./compress.ts";
import { fuse, reduce } from "./fuse.ts";
import { writeGlb } from "./glb.ts";
import { checkManifest, type Collision, type Kit, type KitManifest, type LevelFile, type Piece } from "./kit.ts";
import { measure } from "./measure.ts";
import { shareImages } from "./share.ts";
import { buildContext, dependencies, openSource, type OpenSource, sha256 } from "./sources.ts";

const title = (key: string) => key.split(".").at(-1)!.replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase());

function revision(root: string) {
  const run = Bun.spawnSync(["git", "-C", root, "rev-parse", "HEAD"]);
  return run.exitCode ? "unversioned" : run.stdout.toString().trim();
}

function familyOf(open: OpenSource, key: string) {
  const { family, name } = open.source;
  if (typeof family === "string") return family;
  const hit = Object.entries(family ?? {}).filter(([prefix]) => key.includes(prefix)).sort((a, b) => b[0].length - a[0].length)[0];
  return hit?.[1] ?? title(name);
}

/** asset-tooling describes a solid piece in one of a few ways. Translate them into one. */
function collisionOf(entry: Record<string, any> | undefined): Collision {
  if (!entry) return "none";
  if (entry.origin?.kind) return entry.collision;
  if (entry.collisionMesh?.vertices) return entry.collisionMesh.convex ? { hull: entry.collisionMesh.vertices } : { mesh: { vertices: entry.collisionMesh.vertices, triangles: entry.collisionMesh.triangles } };
  const boxes = entry.collisionProxies ?? entry.collision?.boxes ?? (Array.isArray(entry.collision) ? entry.collision : undefined);
  if (Array.isArray(boxes) && boxes.length) {
    const read = boxes.flatMap((b: any) => {
      if (Array.isArray(b.min) && Array.isArray(b.max)) return [{ min: b.min, max: b.max }];
      const centre = b.center ?? b.centre, half = b.halfExtents ?? b.half ?? b.size?.map((n: number) => n / 2);
      return Array.isArray(centre) && Array.isArray(half) ? [{ min: centre.map((n: number, i: number) => n - half[i]), max: centre.map((n: number, i: number) => n + half[i]) }] : [];
    });
    if (read.length) return { boxes: read };
  }
  return "none";
}

export async function buildKit(kit: Kit, root: string, log: (text: string) => void = console.log): Promise<KitManifest> {
  const out = join(root, "dist/kit");
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  const sources: OpenSource[] = [];
  for (const source of kit.sources ?? []) sources.push(await openSource(source, root));
  const pieces: Piece[] = [], shared = new Map<string, { path: string; bytes: number; sha256: string }>();
  async function save(path: string, bytes: Uint8Array) {
    await mkdir(dirname(join(out, path)), { recursive: true });
    await writeFile(join(out, path), bytes);
    return { path, bytes: bytes.length, sha256: sha256(bytes) };
  }

  for await (const made of (await kit.pieces?.(buildContext(sources, root))) ?? []) {
    const moved = [...made.keep ?? [], ...(made.clips ?? []).flatMap((c) => c.tracks.map((t) => t.name.slice(0, t.name.lastIndexOf("."))))].filter((name) => name !== made.model.name);
    const model = made.separate ? made.model : fuse(made.model, moved);
    const levels = [{ model: model as THREE.Object3D, distance: 0 }, ...made.levels ?? []];
    for (const { share, distance } of made.reduce ?? []) levels.push({ model: await reduce(model, share, share < 0.15 ? 0.06 : 0.02), distance });
    const files: LevelFile[] = [];
    for (const [i, { model, distance }] of levels.entries()) {
      // A coarse level may have merged the nodes a clip moves. It then ships without that clip.
      const clips = (made.clips ?? []).filter((clip) => !i || clip.tracks.every((t) => model.getObjectByName(t.name.slice(0, t.name.lastIndexOf(".")))));
      const packed = shareImages(await writeGlb(model, { clips, extras: i ? undefined : made.data }), "../../textures/");
      for (const [name, bytes] of packed.images) if (!shared.has(name)) shared.set(name, await save(`textures/${name}`, bytes));
      const cost = measure(model);
      files.push({ level: `lod${i}`, ...await save(`models/${made.key}/lod${i}.glb`, kit.compress ? await compressGlb(packed.glb) : packed.glb), triangles: cost.triangles, materials: cost.materials.length, ...(i ? { distance } : {}) });
    }
    pieces.push({
      key: made.key, title: made.title, family: made.family, tags: made.tags ?? [], files,
      clips: (made.clips ?? []).map((c) => ({ name: c.name, seconds: Math.round(c.duration * 1000) / 1000 })),
      bounds: measure(made.model).bounds, collision: made.collision, ...(made.data ? { data: made.data } : {}),
      origin: { kind: "made", license: made.license ?? "MIT", credit: made.credit ?? "Moritz Brantner" },
    });
  }
  const own = pieces.length;

  for (const open of sources) {
    const { source, entries, descriptors, directory } = open;
    if (!source.publish) continue;
    const wanted = source.publish === "*" ? undefined : new Set(source.publish);
    for (const key of wanted ?? []) if (!entries.some((e) => e.key === key)) throw new Error(`${source.name} has no ${key}`);
    const { load } = buildContext([open], root);
    for (const [key, levels] of Map.groupBy(entries.filter((e) => !wanted || wanted.has(e.key)), (e) => e.key)) {
      const entry = descriptors.get(key) as Record<string, any> | undefined;
      const files: LevelFile[] = [];
      for (const level of levels) {
        // A file keeps its place in the archive, because its textures and buffers are relative to it.
        const base = `sources/${source.name}/`;
        for (const path of await dependencies(directory, level.path)) {
          if (!shared.has(base + path)) shared.set(base + path, await save(base + path, await readFile(join(directory, path))));
        }
        const saved = await save(base + level.path, await readFile(join(directory, level.path)));
        const described = Array.isArray(entry?.lods?.levels ?? entry?.lods) ? (entry!.lods.levels ?? entry!.lods).find((l: any) => (l.variant ?? l.level) === level.level) : undefined;
        const distance = level.distance ?? described?.minDistance ?? described?.fromDistance;
        files.push({ level: level.level, ...saved, triangles: level.triangles ?? 0, materials: 0, ...(typeof distance === "number" ? { distance } : {}) });
      }
      const first = await load(source.name, key, levels[0].level);
      const cost = measure(first.scene);
      files[0].triangles ||= cost.triangles;
      files[0].materials = cost.materials.length;
      pieces.push({
        key, title: typeof entry?.title === "string" ? entry.title : title(key), family: familyOf(open, key), tags: [], files,
        clips: first.clips.map((c) => ({ name: c.name, seconds: Math.round(c.duration * 1000) / 1000 })),
        bounds: cost.bounds, collision: collisionOf(entry), ...(entry && !entry.origin?.kind ? { data: entry } : {}),
        origin: { kind: "source", source: source.name, license: source.license, credit: source.credit },
      });
    }
  }
  const manifest: KitManifest = {
    schema: "asset-kit-v1", name: kit.name, title: kit.title, revision: revision(root), units: "metre", up: "+Y", handedness: "right",
    pieces, shared: [...shared.values()].sort((a, b) => (a.path < b.path ? -1 : 1)),
    sources: (kit.sources ?? []).map(({ publish: _, family: __, ...rest }) => rest),
  };
  await writeFile(join(out, "kit.json"), JSON.stringify(manifest, null, 1) + "\n");
  const bytes = pieces.flatMap((p) => p.files).reduce((n, f) => n + f.bytes, 0) + manifest.shared.reduce((n, f) => n + f.bytes, 0);
  log(`${kit.name}: ${own} made and ${pieces.length - own} sourced pieces, ${(bytes / 1e6).toFixed(1)} MB in dist/kit`);
  return manifest;
}

/** Validate what `build` wrote: hashes, budgets, and each made file against the glTF specification. */
export async function checkKit(kit: Kit, root: string): Promise<string[]> {
  const out = join(root, "dist/kit");
  const manifest = await Bun.file(join(out, "kit.json")).json() as KitManifest;
  const problems = checkManifest(manifest, kit.budget);
  for (const file of [...manifest.shared, ...manifest.pieces.flatMap((p) => p.files)]) {
    const bytes = await readFile(join(out, file.path)).catch(() => undefined);
    if (!bytes) problems.push(`${file.path} is missing`);
    else if (sha256(bytes) !== file.sha256) problems.push(`${file.path} differs from its hash`);
  }
  for (const piece of manifest.pieces) {
    if (piece.origin.kind !== "made") continue;
    for (const file of piece.files) {
      const path = join(out, file.path);
      const report = await validateBytes(await expandGlb(new Uint8Array(await readFile(path))), {
        externalResourceFunction: async (uri: string) => new Uint8Array(await readFile(join(dirname(path), decodeURIComponent(uri)))),
        maxIssues: 20,
      });
      for (const issue of report.issues.messages) if (issue.severity === 0) problems.push(`${file.path}: ${issue.code} ${issue.message} (${issue.pointer ?? ""})`);
    }
  }
  return problems;
}
