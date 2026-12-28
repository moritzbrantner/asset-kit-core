#!/usr/bin/env bun
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { buildKit, checkKit } from "./build.ts";
import type { Kit } from "./kit.ts";
import { buildSite, serveSite, shootSite } from "./site.ts";
import { sha256 } from "./sources.ts";

const help = `asset-kit <command>

  build            make the pieces and copy the published sources into dist/kit
  check            verify hashes, budgets, licences and every made GLB
  site             bundle site/index.html with the built kit into dist/site
  shots [scene…]   photograph scenes in Chromium; fails on an error or an empty picture
                   --query "seed=4&light=dusk"  --width 1440  --height 860  --out DIR
  serve [port]     serve dist/site
  pack             write dist/<name>.tar and its .sha256 for a release
  all              build, check, site, shots and pack`;

const { positionals, values } = parseArgs({ args: Bun.argv.slice(2), allowPositionals: true, options: { query: { type: "string" }, width: { type: "string" }, height: { type: "string" }, out: { type: "string" }, help: { type: "boolean", short: "h" } } });
const [command, ...rest] = positionals;
if (!command || values.help) {
  console.log(help);
  process.exit(command ? 0 : 2);
}
const root = process.cwd();
if (!existsSync(join(root, "kit.config.ts"))) throw new Error("Run this in a kit repository, beside kit.config.ts");
const kit = (await import(join(root, "kit.config.ts"))).default as Kit;

async function check() {
  const problems = await checkKit(kit, root);
  for (const problem of problems) console.error(problem);
  if (problems.length) process.exit(1);
  console.log(`${kit.name}: every file, budget and licence is in order`);
}
async function shots() {
  const result = await shootSite(kit, root, { only: command === "shots" ? rest : [], query: values.query, width: Number(values.width) || undefined, height: Number(values.height) || undefined, out: values.out ? resolve(values.out) : undefined });
  for (const shot of result) console.log(`${shot.problem ? "FAILED" : "ok"}  ${shot.scene}  ${shot.file}${shot.problem ? `\n        ${shot.problem}` : ""}`);
  if (result.some((s) => s.problem)) process.exit(1);
}
async function pack() {
  const file = join(root, "dist", `${kit.name}.tar`);
  // Sorted names and fixed owners and times: the same kit gives the same archive.
  const run = Bun.spawnSync(["tar", "--sort=name", "--mtime=@0", "--owner=0", "--group=0", "--numeric-owner", "-cf", file, "-C", join(root, "dist/kit"), "."]);
  if (run.exitCode) throw new Error(run.stderr.toString());
  const hash = sha256(await readFile(file));
  await writeFile(`${file}.sha256`, `${hash}  ${kit.name}.tar\n`);
  console.log(`${file}\n${hash}`);
}

switch (command) {
  case "build": await buildKit(kit, root); break;
  case "check": await check(); break;
  case "site": console.log(await buildSite(root, kit.grounds)); break;
  case "shots": await shots(); break;
  case "serve": console.log(String(serveSite(root, Number(rest[0]) || 4800).url)); break;
  case "pack": await pack(); break;
  case "all":
    await buildKit(kit, root);
    await check();
    await buildSite(root, kit.grounds);
    await shots();
    await pack();
    break;
  default:
    console.error(`Unknown command ${command}\n\n${help}`);
    process.exit(2);
}
