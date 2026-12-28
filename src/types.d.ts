declare module "gltf-validator" {
  export function validateBytes(bytes: Uint8Array, options?: { externalResourceFunction?: (uri: string) => Promise<Uint8Array>; maxIssues?: number }): Promise<{ issues: { messages: { code: string; message: string; severity: number; pointer?: string }[] } }>;
}
declare module "*.css";
declare module "n8ao" {
  import type { Camera, Scene } from "three";
  import { Pass } from "three/addons/postprocessing/Pass.js";
  export class N8AOPass extends Pass {
    constructor(scene: Scene, camera: Camera, width: number, height: number);
    configuration: { aoRadius: number; distanceFalloff: number; intensity: number; gammaCorrection: boolean; halfRes: boolean; accumulate: boolean };
    setQualityMode(mode: "Performance" | "Low" | "Medium" | "High" | "Ultra"): void;
  }
}
