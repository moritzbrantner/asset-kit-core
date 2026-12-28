// Fetch pinned archives once, and read pieces out of the two layouts they come in:
// asset-tooling's `gltf-resources-v1` bundles (manifest.json) and released kits (kit.json).
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { readGlb } from "./glb.ts";
import type { BuildContext, KitManifest, Source } from "./kit.ts";

export const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

type BundleAsset = { key: string; variant: string; path: string; attachments?: { name?: string; path: string }[]; observations?: { triangles?: number; animations?: unknown[] }; resources?: { path: string; sha256: string; byteLength: number }[] };
export type SourceEntry = { key: string; level: string; path: string; triangles?: number; distance?: number; resources: string[] };
export type OpenSource = { source: Source; directory: string; entries: SourceEntry[]; descriptors: Map<string, Record<string, unknown>> };

export async function fetchSource(source: Source, root: string): Promise<string> {
  const directory = join(root, ".kit/sources", `${source.name}-${source.sha256.slice(0, 12)}`);
  if (existsSync(join(directory, ".complete"))) return directory;
  const response = source.url.startsWith("file:") ? new Response(Bun.file(new URL(source.url))) : await fetch(source.url, { signal: AbortSignal.timeout(300_000) });
  if (!response.ok) throw new Error(`${source.name}: ${response.status} for ${source.url}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const actual = sha256(bytes);
  if (actual !== source.sha256) throw new Error(`${source.name}: the archive has SHA-256 ${actual}, the pin says ${source.sha256}`);
  const stage = `${directory}.${process.pid}`;
  await rm(stage, { recursive: true, force: true });
  await mkdir(stage, { recursive: true });
  const archive = `${stage}.tar`;
  await writeFile(archive, bytes);
  const unpacked = Bun.spawnSync(["tar", "-xf", archive, "-C", stage]);
  await rm(archive);
  if (unpacked.exitCode) throw new Error(`${source.name}: ${unpacked.stderr}`);
  await writeFile(join(stage, ".complete"), "");
  await rm(directory, { recursive: true, force: true });
  await rename(stage, directory);
  return directory;
}

/** Bundles sometimes sit one folder down inside their archive. */
async function contentRoot(directory: string) {
  for (const file of ["kit.json", "manifest.json"]) if (existsSync(join(directory, file))) return directory;
  for (const name of await readdir(directory)) {
    const inner = join(directory, name);
    if (existsSync(join(inner, "kit.json")) || existsSync(join(inner, "manifest.json"))) return inner;
  }
  throw new Error(`No kit.json or manifest.json in ${directory}`);
}

const levelOrder = (name: string) => (/^lod(\d+)$/.exec(name) ? Number(name.slice(3)) : name === "default" ? 0 : name === "impostor" ? 99 : 50);

export async function openSource(source: Source, root: string): Promise<OpenSource> {
  const directory = await contentRoot(await fetchSource(source, root));
  const descriptors = new Map<string, Record<string, unknown>>();
  if (existsSync(join(directory, "kit.json"))) {
    const kit = await Bun.file(join(directory, "kit.json")).json() as KitManifest;
    for (const piece of kit.pieces) descriptors.set(piece.key, piece as unknown as Record<string, unknown>);
    return { source, directory, descriptors, entries: kit.pieces.flatMap((p) => p.files.map((f) => ({ key: p.key, level: f.level, path: f.path, triangles: f.triangles, distance: f.distance, resources: [] }))) };
  }
  const manifest = await Bun.file(join(directory, "manifest.json")).json() as { assets: BundleAsset[] };
  for (const path of new Set(manifest.assets.flatMap((a) => (a.attachments ?? []).map((x) => x.path)))) {
    const text = await readFile(join(directory, path), "utf8").catch(() => "");
    try {
      const value = JSON.parse(text);
      if (Array.isArray(value.assets)) for (const item of value.assets) if (item.key) descriptors.set(item.key, item);
    } catch { /* an attachment in another format */ }
  }
  const entries = manifest.assets.filter((a) => /\.gl(tf|b)$/.test(a.path)).map((a) => ({ key: a.key, level: a.variant === "default" ? "lod0" : a.variant, path: a.path, triangles: a.observations?.triangles, resources: (a.resources ?? []).map((r) => r.path) }));
  entries.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : levelOrder(a.level) - levelOrder(b.level)));
  return { source, directory, entries, descriptors };
}

/** Everything one glTF file refers to, as paths relative to the source. */
export async function dependencies(directory: string, path: string): Promise<string[]> {
  const bytes = await readFile(join(directory, path));
  const text = path.endsWith(".glb") ? bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString() : bytes.toString();
  const document = JSON.parse(text) as { buffers?: { uri?: string }[]; images?: { uri?: string }[] };
  return [...document.buffers ?? [], ...document.images ?? []].flatMap(({ uri }) => {
    if (!uri || uri.startsWith("data:")) return [];
    const target = resolve(directory, dirname(path), decodeURIComponent(uri));
    const inside = relative(resolve(directory), target);
    if (inside.startsWith("..")) throw new Error(`${path} refers outside its archive`);
    return [inside.split(sep).join("/")];
  });
}

export function buildContext(sources: OpenSource[], root: string): BuildContext {
  const open = (name: string) => {
    const found = sources.find((s) => s.source.name === name);
    if (!found) throw new Error(`Unknown source ${name}`);
    return found;
  };
  return {
    root,
    keys: (name) => [...new Set(open(name).entries.map((e) => e.key))],
    describe: (name, key) => open(name).descriptors.get(key),
    async load(name, key, level = "lod0") {
      const { directory, entries } = open(name);
      const entry = entries.find((e) => e.key === key && e.level === level);
      if (!entry) throw new Error(`${name} has no ${key} at ${level}`);
      await MeshoptDecoder.ready;
      const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.decoder": MeshoptDecoder });
      const document = await io.read(join(directory, entry.path));
      for (const extension of document.getRoot().listExtensionsUsed()) if (extension.extensionName.endsWith("meshopt_compression")) extension.dispose();
      return await readGlb(await io.writeBinary(document));
    },
  };
}
