import type * as THREE from "three";

/** A pinned archive the kit builds on: an asset-tooling bundle or another kit's release. */
export type Source = {
  /** Folder name under `.kit/sources` and the prefix in provenance. */
  name: string;
  url: string;
  /** SHA-256 of the archive. A changed download stops the build. */
  sha256: string;
  license: string;
  credit: string;
  /** Keys to publish with this kit. Leave out for a source that is only read. `*` publishes everything. */
  publish?: "*" | string[];
  /** Family shown in the catalogue, by key prefix or for the whole source. */
  family?: string | Record<string, string>;
};

export type Box = { min: number[]; max: number[]; id?: string };
/** `none` says that a character walks through. Leaving it out is an error for a solid piece. */
export type Collision = "none" | { boxes: Box[] } | { hull: number[][] } | { mesh: { vertices: number[][]; triangles: number[][] } };

/** A piece the kit's own code makes. */
export type MadePiece = {
  key: string;
  title: string;
  family: string;
  tags?: string[];
  license?: string;
  credit?: string;
  model: THREE.Object3D;
  clips?: THREE.AnimationClip[];
  /** Coarser models in order, each with the distance in metres from which to use it. */
  levels?: { model: THREE.Object3D; distance: number }[];
  /** Make coarser levels from the model: the share of its triangles to keep, and the distance from which to use each. */
  reduce?: { share: number; distance: number }[];
  /** Nodes that a game moves itself. Everything else that stands still is joined into one mesh per material. */
  keep?: string[];
  /** Leave the model's meshes as they are. */
  separate?: boolean;
  collision: Collision;
  /** Anything a game needs beside the mesh: sockets, ratios, wind, timings. */
  data?: Record<string, unknown>;
};

export type LevelFile = { level: string; path: string; bytes: number; sha256: string; triangles: number; materials: number; distance?: number };
export type Piece = {
  key: string;
  title: string;
  family: string;
  tags: string[];
  files: LevelFile[];
  clips: { name: string; seconds: number }[];
  bounds: { min: number[]; max: number[] };
  collision: Collision;
  data?: Record<string, unknown>;
  origin: { kind: "made" | "source"; source?: string; license: string; credit: string };
};
export type KitManifest = {
  schema: "asset-kit-v1";
  name: string;
  title: string;
  revision: string;
  units: "metre";
  up: "+Y";
  handedness: "right";
  pieces: Piece[];
  /** Files that several pieces refer to by relative path, such as textures. */
  shared: { path: string; bytes: number; sha256: string }[];
  sources: Omit<Source, "publish" | "family">[];
};

export type BuildContext = {
  root: string;
  /** Read one level of a piece from a source as three.js objects. */
  load(source: string, key: string, level?: string): Promise<{ scene: THREE.Group; clips: THREE.AnimationClip[] }>;
  keys(source: string): string[];
  /** The source's descriptor entry for a key, if it has one. */
  describe(source: string, key: string): Record<string, unknown> | undefined;
};

export type Kit = {
  /** Repository name, for example `steampunk-kit`. */
  name: string;
  title: string;
  sources?: Source[];
  pieces?(context: BuildContext): Promise<MadePiece[]> | AsyncIterable<MadePiece>;
  budget: { /** per made piece at full detail */ triangles: number; materials: number; /** whole kit */ megabytes: number };
  /** Ground surfaces the showcase lays, at up to 2.5 MB each. Without this list the page carries all of them. The catalogue's concrete always comes along. */
  grounds?: ("cobbles" | "concrete" | "forest" | "grass" | "dirt" | "planks" | "snow" | "rock")[];
};
export const defineKit = (kit: Kit) => kit;

const token = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;
export function checkManifest(kit: KitManifest, budget?: Kit["budget"]): string[] {
  const problems: string[] = [], seen = new Set<string>();
  if (kit.schema !== "asset-kit-v1") problems.push(`Unknown schema ${kit.schema}`);
  if (!kit.pieces.length) problems.push("The kit has no pieces");
  let total = kit.shared.reduce((n, f) => n + f.bytes, 0);
  for (const piece of kit.pieces) {
    const say = (text: string) => problems.push(`${piece.key}: ${text}`);
    if (!token.test(piece.key)) say("a key uses lower case letters, digits, dots and hyphens");
    if (seen.has(piece.key)) say("listed twice");
    seen.add(piece.key);
    if (!piece.files.length) say("has no files");
    if (!piece.origin.license || !piece.origin.credit) say("has no licence or credit");
    if (piece.bounds.max.every((n, i) => n - piece.bounds.min[i] <= 0)) say("is empty");
    piece.files.forEach((file, i) => {
      total += file.bytes;
      // A second set of far levels, such as `lod2.baked`, starts its own count.
      const set = file.level.split(".")[1], previous = piece.files.slice(0, i).findLast((f) => f.level.split(".")[1] === set);
      if (previous && file.triangles > previous.triangles) say(`${file.level} has more triangles than ${previous.level}`);
    });
    if (budget && piece.origin.kind === "made") {
      const full = piece.files[0];
      if (full?.triangles > budget.triangles) say(`${full.triangles} triangles, the budget is ${budget.triangles}`);
      if (full?.materials > budget.materials) say(`${full.materials} materials, the budget is ${budget.materials}`);
    }
  }
  if (budget && total > budget.megabytes * 1e6) problems.push(`The kit is ${(total / 1e6).toFixed(1)} MB, the budget is ${budget.megabytes} MB`);
  return problems;
}
