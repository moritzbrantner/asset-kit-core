declare module "gltf-validator" {
  export function validateBytes(bytes: Uint8Array, options?: { externalResourceFunction?: (uri: string) => Promise<Uint8Array>; maxIssues?: number }): Promise<{ issues: { messages: { code: string; message: string; severity: number; pointer?: string }[] } }>;
}
declare module "*.css";
