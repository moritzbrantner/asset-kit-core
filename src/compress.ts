// Make the geometry in a GLB small with EXT_meshopt_compression, and plain again for tools that do not know it.
// Numbers stay floats, so nothing but the decoder is needed. Rounding them first is what makes them pack well.
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { MeshoptEncoder } from "meshoptimizer";

const NAME = "EXT_meshopt_compression";
type View = { buffer: number; byteOffset?: number; byteLength: number; byteStride?: number; target?: number; extensions?: Record<string, { buffer: number; byteOffset: number; byteLength: number; byteStride: number; count: number; mode: string }> };
type Accessor = { bufferView?: number; byteOffset?: number; componentType: number; count: number; type: string; min?: number[]; max?: number[] };
type Json = { accessors?: Accessor[]; bufferViews?: View[]; images?: { bufferView?: number }[]; buffers?: { byteLength: number; extensions?: object }[]; meshes?: { primitives: { attributes: Record<string, number>; indices?: number; mode?: number }[] }[]; extensionsUsed?: string[]; extensionsRequired?: string[] };
const bytesOf: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const partsOf: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };

function open(glb: Uint8Array) {
  const length = new DataView(glb.buffer, glb.byteOffset, glb.byteLength).getUint32(12, true);
  return { json: JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + length))) as Json, binary: glb.subarray(28 + length) };
}
function close(json: Json, rows: Uint8Array[]) {
  let text = JSON.stringify(json);
  while (new TextEncoder().encode(text).length % 4) text += " ";
  const head = new TextEncoder().encode(text), size = rows.reduce((n, r) => n + r.length, 0);
  const result = new Uint8Array(28 + head.length + size), out = new DataView(result.buffer);
  [0x46546c67, 2, result.length, head.length, 0x4e4f534a].forEach((n, i) => out.setUint32(i * 4, n, true));
  result.set(head, 20);
  out.setUint32(20 + head.length, size, true);
  out.setUint32(24 + head.length, 0x004e4942, true);
  let at = 28 + head.length;
  for (const row of rows) { result.set(row, at); at += row.length; }
  return result;
}
/** Collects rows of bytes that start at multiples of four. */
function store() {
  const rows: Uint8Array[] = [];
  let size = 0;
  return {
    rows, get size() { return size; },
    add(bytes: Uint8Array) {
      const row = new Uint8Array(Math.ceil(bytes.length / 4) * 4), at = size;
      row.set(bytes); rows.push(row); size += row.length;
      return at;
    },
  };
}
/** Steps no eye can see: about a sixteen-bit grid over the shape, a tenth of a degree, a quarter of a texel. */
function step(semantic: string, extent: number) {
  if (semantic === "POSITION") return 2 ** Math.min(-10, Math.ceil(Math.log2(extent / 65536)));
  if (semantic === "NORMAL" || semantic === "TANGENT") return 2 ** -9;
  return semantic.startsWith("TEXCOORD") ? 2 ** -13 : 0;
}

export async function compressGlb(glb: Uint8Array): Promise<Uint8Array> {
  await MeshoptEncoder.ready;
  const { json, binary } = open(glb), views = json.bufferViews ?? [], accessors = json.accessors ?? [];
  const role = new Map<number, string>();
  for (const { primitives } of json.meshes ?? []) for (const p of primitives) {
    for (const [name, i] of Object.entries(p.attributes)) role.set(i, name);
    if (p.indices !== undefined && (p.mode ?? 4) === 4) role.set(p.indices, "indices");
  }
  if (!role.size) return glb;
  const data = store(), next: View[] = [];
  let plain = 0;
  for (const [i, accessor] of accessors.entries()) {
    if (accessor.bufferView === undefined) continue;
    const view = views[accessor.bufferView], unit = bytesOf[accessor.componentType], parts = partsOf[accessor.type], width = unit * parts, from = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0), stride = view.byteStride ?? width, semantic = role.get(i);
    const packed = semantic && semantic !== "indices" ? Math.ceil(width / 4) * 4 : width, bytes = new Uint8Array(accessor.count * packed);
    for (let k = 0; k < accessor.count; k++) bytes.set(binary.subarray(from + k * stride, from + k * stride + width), k * packed);
    accessor.bufferView = next.length;
    delete accessor.byteOffset;
    if (!semantic) { next.push({ buffer: 0, byteOffset: data.add(bytes), byteLength: bytes.length }); continue; }
    if (accessor.componentType === 5126) {
      const values = new Float32Array(bytes.buffer), extent = accessor.min && accessor.max ? Math.max(...accessor.max.map((n, k) => n - accessor.min![k])) : 1, grid = step(semantic, extent || 1);
      if (grid) for (let k = 0; k < values.length; k++) values[k] = Math.round(values[k] / grid) * grid;
      if (accessor.min && accessor.max) for (let c = 0; c < parts; c++) {
        let low = Infinity, high = -Infinity;
        for (let k = c; k < values.length; k += parts) { low = Math.min(low, values[k]); high = Math.max(high, values[k]); }
        accessor.min[c] = low; accessor.max[c] = high;
      }
    }
    const mode = semantic === "indices" ? "TRIANGLES" : "ATTRIBUTES", small = MeshoptEncoder.encodeGltfBuffer(bytes, accessor.count, packed, mode, 0);
    next.push({ buffer: 1, byteOffset: plain, byteLength: bytes.length, ...(mode === "ATTRIBUTES" ? { byteStride: packed } : {}), target: mode === "ATTRIBUTES" ? 34962 : 34963, extensions: { [NAME]: { buffer: 0, byteOffset: data.add(small), byteLength: small.length, byteStride: packed, count: accessor.count, mode } } });
    plain += Math.ceil(bytes.length / 4) * 4;
  }
  for (const image of json.images ?? []) if (image.bufferView !== undefined) {
    const { byteOffset = 0, byteLength } = views[image.bufferView];
    image.bufferView = next.push({ buffer: 0, byteOffset: data.add(binary.subarray(byteOffset, byteOffset + byteLength)), byteLength }) - 1;
  }
  json.bufferViews = next;
  json.buffers = [{ byteLength: data.size }, { byteLength: plain, extensions: { [NAME]: { fallback: true } } }];
  json.extensionsUsed = [...new Set([...json.extensionsUsed ?? [], NAME])];
  json.extensionsRequired = [...new Set([...json.extensionsRequired ?? [], NAME])];
  return close(json, data.rows);
}

/** The same file without the extension, for example to validate it. */
export async function expandGlb(glb: Uint8Array): Promise<Uint8Array> {
  const { json, binary } = open(glb);
  if (!json.extensionsUsed?.includes(NAME)) return glb;
  await MeshoptDecoder.ready;
  const data = store();
  json.bufferViews = json.bufferViews!.map(({ extensions, ...view }) => {
    const packed = extensions?.[NAME];
    let bytes = binary.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength);
    if (packed) MeshoptDecoder.decodeGltfBuffer(bytes = new Uint8Array(packed.count * packed.byteStride), packed.count, packed.byteStride, binary.subarray(packed.byteOffset, packed.byteOffset + packed.byteLength), packed.mode, undefined as never);
    return { ...view, buffer: 0, byteOffset: data.add(bytes) };
  });
  json.buffers = [{ byteLength: data.size }];
  for (const list of ["extensionsUsed", "extensionsRequired"] as const) {
    json[list] = json[list]?.filter((name) => name !== NAME);
    if (!json[list]?.length) delete json[list];
  }
  return close(json, data.rows);
}
