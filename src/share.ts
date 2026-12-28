// Move a GLB's images into content-addressed files beside it, so that pieces with the same
// finish download and keep each texture once.
import { sha256 } from "./sources.ts";

const extension: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/ktx2": "ktx2", "image/webp": "webp" };
type Json = {
  images?: { bufferView?: number; mimeType?: string; uri?: string; name?: string }[];
  bufferViews?: { byteOffset?: number; byteLength: number; buffer: number }[];
  accessors?: { bufferView?: number }[];
  buffers?: { byteLength: number }[];
};

export function shareImages(glb: Uint8Array, prefix: string): { glb: Uint8Array; images: Map<string, Uint8Array> } {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const length = view.getUint32(12, true);
  const document = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + length))) as Json;
  const images = new Map<string, Uint8Array>();
  if (!document.images?.some((i) => i.bufferView !== undefined)) return { glb, images };
  const binary = glb.subarray(28 + length);
  const moved = new Set<number>();
  for (const image of document.images) {
    if (image.bufferView === undefined) continue;
    const { byteOffset = 0, byteLength } = document.bufferViews![image.bufferView];
    const bytes = binary.slice(byteOffset, byteOffset + byteLength);
    const file = `${sha256(bytes).slice(0, 24)}.${extension[image.mimeType ?? ""] ?? "bin"}`;
    images.set(file, bytes);
    moved.add(image.bufferView);
    delete image.bufferView;
    image.uri = prefix + file;
  }
  const kept: Uint8Array[] = [], index = new Map<number, number>();
  let size = 0;
  const views = document.bufferViews!.flatMap((item, i) => {
    if (moved.has(i)) return [];
    const { byteOffset = 0, byteLength } = item;
    index.set(i, index.size);
    const row = new Uint8Array(Math.ceil(byteLength / 4) * 4);
    row.set(binary.subarray(byteOffset, byteOffset + byteLength));
    kept.push(row);
    const next = { ...item, byteOffset: size };
    size += row.length;
    return [next];
  });
  document.bufferViews = views;
  for (const accessor of document.accessors ?? []) if (accessor.bufferView !== undefined) accessor.bufferView = index.get(accessor.bufferView);
  document.buffers = [{ byteLength: size }];
  let text = JSON.stringify(document);
  while (new TextEncoder().encode(text).length % 4) text += " ";
  const json = new TextEncoder().encode(text);
  const result = new Uint8Array(28 + json.length + size), out = new DataView(result.buffer);
  out.setUint32(0, 0x46546c67, true);
  out.setUint32(4, 2, true);
  out.setUint32(8, result.length, true);
  out.setUint32(12, json.length, true);
  out.setUint32(16, 0x4e4f534a, true);
  result.set(json, 20);
  out.setUint32(20 + json.length, size, true);
  out.setUint32(24 + json.length, 0x004e4942, true);
  let at = 28 + json.length;
  for (const row of kept) {
    result.set(row, at);
    at += row.length;
  }
  return { glb: result, images };
}
