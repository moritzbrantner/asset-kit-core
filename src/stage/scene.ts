import type * as THREE from "three";
import type { KitManifest, Piece } from "../kit.ts";

export type Value = number | string | boolean;
export type Values = Record<string, Value>;
export type Control = { key: string; label: string; hint?: string; /** Applied through `set` without building the scene again. */ live?: boolean } & (
  | { type: "range"; min: number; max: number; step?: number; value: number; unit?: string }
  | { type: "choice"; options: (string | { value: string; label: string })[]; value: string }
  | { type: "toggle"; value: boolean }
  /** A whole number with a button that draws another. */
  | { type: "seed"; value: number }
);
export type Mood = "studio" | "workshop" | "day" | "overcast" | "dusk" | "night";

/** Photographed ground surfaces that come with the stage. */
export type Ground = "none" | "cobbles" | "concrete" | "forest" | "grass" | "dirt" | "planks" | "snow" | "rock";

/** What a scene gives back once it is built. */
export type Built = {
  object: THREE.Object3D;
  /** Pose everything for a moment. `time` can jump or run backwards, so derive the pose from it and keep no state. */
  sample?(time: number, camera: THREE.Camera): void;
  /** Take a changed live control. */
  set?(values: Values): void;
  /** Numbers worth reading beside the picture. */
  facts?(): Record<string, string | number>;
  /** Clips to write when the visitor downloads the scene as GLB. */
  clips?: THREE.AnimationClip[];
  /** A pointer press on the object. Return true to have the facts shown again. */
  pick?(hit: THREE.Intersection): boolean | void;
  dispose?(): void;
  /** A view for what was built, when the subject changes size with a control. It replaces the scene's own. */
  camera?: View;
};
export type View = { position: [number, number, number]; target: [number, number, number]; fov?: number };
export type Stage = {
  kit: KitManifest;
  piece(key: string): Piece;
  /** A fresh copy of one level of a piece, with its clips. */
  load(key: string, level?: string): Promise<{ scene: THREE.Group; clips: THREE.AnimationClip[] }>;
  renderer: THREE.WebGLRenderer;
};
export type ShowScene = {
  id: string;
  title: string;
  /** One or two sentences on what to try and why it matters. */
  text: string;
  group?: string;
  controls?: Control[];
  mood?: Mood;
  /** Seconds in one loop. A scene with a duration gets a timeline. */
  duration?: number;
  /** Time shown first, for a picture that says something before anything moves. */
  start?: number;
  camera?: View;
  /** What the subject stands on. A scene that brings its own terrain says `none`. */
  ground?: Ground;
  /** Diameter of the ground in metres. */
  groundSize?: number;
  /** Multiplies the ground's colour. */
  groundTint?: string;
  bloom?: number;
  /** Thickness of the air per metre, for landscapes: 0.012 greys a hill at sixty metres. */
  haze?: number;
  /** Degrees by which the sky turns with its sun, seen from above against the clock, so that a view gets its light from the side. */
  turnSky?: number;
  build(stage: Stage, values: Values): Promise<Built> | Built;
};
export type Theme = { accent: string; ink: string; paper: string; display?: string; body?: string };
export type Showcase = {
  title: string;
  tagline: string;
  repository: string;
  theme: Theme;
  scenes: ShowScene[];
  /** Leave the catalogue out, for a kit whose scenes show every piece. */
  catalogue?: false;
};

export const number = (values: Values, key: string) => Number(values[key]);
export const text = (values: Values, key: string) => String(values[key]);
export const flag = (values: Values, key: string) => values[key] === true;
