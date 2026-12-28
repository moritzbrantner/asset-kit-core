import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { compressGlb } from "./compress.ts";
import type { Kit, KitManifest } from "./kit.ts";
import { sha256 } from "./sources.ts";

/**
 * Pack the geometry of the page's own copy with meshopt, to a third or half of its size. The kit itself stays plain,
 * because the games that load it read glTF without that extension.
 */
export async function packGeometry(kit: string) {
  const file = join(kit, "kit.json"), manifest = await Bun.file(file).json() as KitManifest;
  for (const piece of manifest.pieces) if (piece.origin.kind === "made") for (const level of piece.files) {
    const bytes = await compressGlb(new Uint8Array(await readFile(join(kit, level.path))));
    // Very small files grow. They stay as they are.
    if (bytes.length >= level.bytes) continue;
    await writeFile(join(kit, level.path), bytes);
    Object.assign(level, { bytes: bytes.length, sha256: sha256(bytes) });
  }
  await writeFile(file, `${JSON.stringify(manifest, null, 1)}\n`);
}

/** Skies and floors for the stage: every sky, because visitors choose the light, and the floors the kit asks for. */
export async function copyStage(to: string, grounds?: Kit["grounds"]) {
  const wanted = grounds && new Set<string>(["concrete", ...grounds]);
  await cp(join(import.meta.dir, "../assets"), to, { recursive: true, filter: (path) => !wanted || basename(dirname(path)) !== "ground" || wanted.has(basename(path).split("-")[0]) });
}

/** Bundle the kit's `site/index.html` and put the built kit and the texture decoder beside it. */
export async function buildSite(root: string, grounds?: Kit["grounds"]) {
  const out = join(root, "dist/site");
  await rm(out, { recursive: true, force: true });
  const result = await Bun.build({ entrypoints: [join(root, "site/index.html")], outdir: out, minify: true, target: "browser", publicPath: "./" });
  if (!result.success) throw new AggregateError(result.logs, "The site did not bundle");
  await cp(join(root, "dist/kit"), join(out, "kit"), { recursive: true });
  await packGeometry(join(out, "kit"));
  await mkdir(join(out, "basis"), { recursive: true });
  const three = dirname(Bun.resolveSync("three/package.json", root));
  for (const file of ["basis_transcoder.js", "basis_transcoder.wasm"]) await cp(join(three, "examples/jsm/libs/basis", file), join(out, "basis", file));
  await copyStage(join(out, "stage"), grounds);
  return out;
}

export function serveSite(root: string, port = 0) {
  const base = join(root, "dist/site");
  return Bun.serve({
    port, hostname: "127.0.0.1",
    async fetch(request) {
      const path = decodeURIComponent(new URL(request.url).pathname);
      const file = Bun.file(join(base, path.endsWith("/") ? `${path}index.html` : path));
      return (await file.exists()) ? new Response(file) : new Response("Not found", { status: 404 });
    },
  });
}

export type Shot = { scene: string; file: string; problem?: string; facts: Record<string, string | number> };

/** Open every scene in a real browser, keep a picture, and fail on an error or an empty frame. */
export async function shootSite(kit: Kit, root: string, options: { only?: string[]; query?: string; width?: number; height?: number; out?: string } = {}): Promise<Shot[]> {
  const { chromium } = await import("playwright");
  const server = serveSite(root);
  const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
  const out = options.out ?? join(root, "dist/shots");
  await mkdir(out, { recursive: true });
  const shots: Shot[] = [];
  try {
    const page = await browser.newPage({ viewport: { width: options.width ?? 1440, height: options.height ?? 860 } });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    const visit = async (id: string, query: string) => {
      await page.goto("about:blank");
      await page.goto(`${server.url}index.html#/${id}?still=1${query ? `&${query}` : ""}`);
      await page.waitForFunction(() => window.kitStage?.ready, undefined, { timeout: 120_000 });
    };
    await visit("", "");
    const scenes = (await page.evaluate(() => window.kitStage.scenes)).filter((s) => !options.only?.length || options.only.includes(s.id));
    for (const { id } of scenes) {
      errors.length = 0;
      await visit(id, options.query ?? "");
      const { spread, error, facts } = await page.evaluate(() => ({ spread: window.kitStage.spread(), error: window.kitStage.error, facts: window.kitStage.facts }));
      const file = join(out, `${id}.png`);
      await page.screenshot({ path: file });
      const problem = error ?? errors[0] ?? (spread < 4 ? `The picture is nearly uniform (${spread.toFixed(1)})` : undefined);
      shots.push({ scene: id, file, facts, ...(problem ? { problem } : {}) });
    }
  } finally {
    await browser.close();
    await server.stop(true);
  }
  if (!shots.length) throw new Error(`${kit.name}: no such scene`);
  return shots;
}
