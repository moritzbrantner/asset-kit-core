// Machines are assembled from hundreds of small meshes. A game wants as few as possible: one per material
// for everything that moves together. `fuse` does that, and welds equal vertices on the way.
import { MeshoptSimplifier } from "meshoptimizer";
import * as THREE from "three";
import { clone } from "three/addons/utils/SkeletonUtils.js";

type Bag = { material: THREE.Material; names: string[]; items: { geometry: THREE.BufferGeometry; matrix: THREE.Matrix4; start: number; count: number }[]; shadow: boolean };

/** A new tree with one mesh per material under the root and under every node named in `keep`. Guides are carried over as they are. */
export function fuse(root: THREE.Object3D, keep: Iterable<string> = []): THREE.Group {
  const kept = new Set(keep), result = new THREE.Group();
  root.updateMatrixWorld(true);
  function anchor(source: THREE.Object3D, target: THREE.Object3D) {
    const bags = new Map<string, Bag>(), home = source.matrixWorld.clone().invert();
    const put = (mesh: THREE.Mesh, matrix: THREE.Matrix4) => {
      const list = [mesh.material].flat(), { geometry } = mesh, total = geometry.index?.count ?? geometry.attributes.position.count;
      const names = Object.keys(geometry.attributes).sort();
      for (const { start, count, materialIndex } of geometry.groups.length && list.length > 1 ? geometry.groups : [{ start: 0, count: total, materialIndex: 0 }]) {
        const material = list[materialIndex ?? 0], key = `${material.uuid}/${names.map((n) => `${n}${geometry.attributes[n].itemSize}`)}`;
        let bag = bags.get(key);
        if (!bag) bags.set(key, bag = { material, names, items: [], shadow: mesh.castShadow });
        bag.items.push({ geometry, matrix, start, count: Math.min(count, total - start) });
      }
    };
    (function visit(object: THREE.Object3D) {
      if (!object.visible) return;
      const own = new THREE.Matrix4().multiplyMatrices(home, object.matrixWorld);
      const whole = object.userData.guide || (object as THREE.SkinnedMesh).isSkinnedMesh || (object as THREE.Light).isLight;
      if (object !== source && (kept.has(object.name) || whole)) {
        let copy: THREE.Object3D;
        if (whole) {
          // Leave the original where it is: the caller may still animate it.
          copy = object.clone();
          own.decompose(copy.position, copy.quaternion, copy.scale);
        } else {
          copy = new THREE.Group();
          copy.name = object.name;
          own.decompose(copy.position, copy.quaternion, copy.scale);
          anchor(object, copy);
        }
        target.add(copy);
        return;
      }
      const mesh = object as THREE.InstancedMesh;
      if (mesh.isMesh) {
        if (mesh.isInstancedMesh) for (let i = 0; i < mesh.count; i++) {
          const one = new THREE.Matrix4();
          mesh.getMatrixAt(i, one);
          if (one.determinant()) put(mesh, one.premultiply(own));
        } else put(mesh, own);
      }
      for (const child of object.children) visit(child);
    })(source);
    for (const { material, names, items } of bags.values()) {
      const mesh = new THREE.Mesh(join(names, items), material);
      mesh.name = `${source.name || "root"}:${material.name || "surface"}`;
      target.add(mesh);
    }
  }
  result.name = root.name;
  result.position.copy(root.position);
  result.quaternion.copy(root.quaternion);
  result.scale.copy(root.scale);
  Object.assign(result.userData, root.userData);
  anchor(root, result);
  return result;
}

function join(names: string[], items: Bag["items"]) {
  const total = items.reduce((n, i) => n + i.count, 0);
  const first = items[0].geometry.attributes;
  // Bytes stay bytes if every part has them. Anything mixed becomes floating point.
  const lists = names.map((name) => {
    const { itemSize } = first[name], same = items.every((i) => i.geometry.attributes[name].array.constructor === first[name].array.constructor && i.geometry.attributes[name].normalized === first[name].normalized);
    const plain = same && !(first[name] as unknown as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute && !["position", "normal", "tangent"].includes(name);
    const Kind = (plain ? first[name].array.constructor : Float32Array) as new (n: number) => THREE.TypedArray;
    return { name, itemSize, plain, normalized: plain && first[name].normalized, array: new Kind(total * itemSize) };
  });
  const index = new Uint32Array(total), v = new THREE.Vector3(), turn = new THREE.Matrix3(), seen = new Map<string, number>();
  let vertices = 0, corner = 0;
  const row: number[] = [];
  for (const { geometry, matrix, start, count } of items) {
    turn.getNormalMatrix(matrix);
    const mirrored = matrix.determinant() < 0, near = new Map<number, number>();
    for (let k = 0; k < count; k++) {
      const j = start + (mirrored ? k - (k % 3) + [0, 2, 1][k % 3] : k), from = geometry.index ? geometry.index.getX(j) : j;
      const known = near.get(from);
      if (known !== undefined) {
        index[corner++] = known;
        continue;
      }
      row.length = 0;
      for (const { name, itemSize, plain } of lists) {
        const attribute = geometry.attributes[name];
        if (name === "position") v.fromBufferAttribute(attribute, from).applyMatrix4(matrix);
        else if (name === "normal") v.fromBufferAttribute(attribute, from).applyMatrix3(turn).normalize();
        else if (name === "tangent") v.fromBufferAttribute(attribute, from).transformDirection(matrix);
        else {
          for (let c = 0; c < itemSize; c++) row.push(plain ? attribute.array[from * itemSize + c] : attribute.getComponent(from, c));
          continue;
        }
        row.push(v.x, v.y, v.z);
        if (itemSize === 4) row.push(attribute.getW(from) * (mirrored ? -1 : 1));
      }
      const key = row.map((n) => Math.round(n * 1e5)).join();
      let at = seen.get(key);
      if (at === undefined) {
        seen.set(key, at = vertices++);
        let c = 0;
        for (const { itemSize, array } of lists) for (let s = 0; s < itemSize; s++) array[at * itemSize + s] = row[c++];
      }
      near.set(from, at);
      index[corner++] = at;
    }
  }
  // Cutting tools leave triangles without any area. They draw nothing and have no normal, so they go.
  const at = lists.find((l) => l.name === "position")!.array, p = (i: number, out: THREE.Vector3) => out.fromArray(at as unknown as number[], i * 3);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  let kept = 0;
  for (let i = 0; i < corner; i += 3) {
    const [x, y, z] = [index[i], index[i + 1], index[i + 2]];
    p(x, a);
    if (p(y, b).sub(a).cross(p(z, c).sub(a)).lengthSq() < 1e-20) continue;
    index[kept++] = x;
    index[kept++] = y;
    index[kept++] = z;
  }
  const order = new Map<number, number>();
  for (let i = 0; i < kept; i++) {
    let to = order.get(index[i]);
    if (to === undefined) order.set(index[i], to = order.size);
    index[i] = to;
  }
  for (const list of lists) {
    const next = new (list.array.constructor as new (n: number) => THREE.TypedArray)(order.size * list.itemSize);
    for (const [from, to] of order) for (let s = 0; s < list.itemSize; s++) next[to * list.itemSize + s] = list.array[from * list.itemSize + s];
    list.array = next;
  }
  vertices = order.size;
  const geometry = new THREE.BufferGeometry();
  for (const { name, itemSize, normalized, array } of lists) geometry.setAttribute(name, new THREE.BufferAttribute(array.slice(0, vertices * itemSize), itemSize, normalized));
  const used = index.subarray(0, kept);
  geometry.setIndex(new THREE.BufferAttribute(vertices > 65535 ? Uint32Array.from(used) : Uint16Array.from(used), 1));
  return geometry;
}

/** A copy with about `share` of the triangles, for use from a distance. Small loose parts vanish first. */
export async function reduce(root: THREE.Object3D, share: number, error = 0.02): Promise<THREE.Object3D> {
  await MeshoptSimplifier.ready;
  const made = new Map<THREE.BufferGeometry, THREE.BufferGeometry>(), result = clone(root);
  const drop: THREE.Object3D[] = [];
  const { min, max } = new THREE.Box3().setFromObject(root), size = max.distanceTo(min);
  result.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh || object.userData.guide) return;
    let next = made.get(mesh.geometry);
    if (!next) {
      const source = mesh.geometry, position = source.attributes.position, points = new Float32Array(position.count * 3);
      for (let i = 0; i < position.count; i++) points.set([position.getX(i), position.getY(i), position.getZ(i)], i * 3);
      const index = source.index ? Uint32Array.from(source.index.array) : Uint32Array.from({ length: position.count }, (_, i) => i);
      source.computeBoundingBox();
      // The error is a share of the whole piece, not of this mesh.
      const own = source.boundingBox!.min.distanceTo(source.boundingBox!.max) || 1, target = Math.max(3, Math.floor((index.length * share) / 3) * 3);
      const [less] = MeshoptSimplifier.simplify(index, points, 3, target, Math.min(1, (error * size) / own), ["Prune"]);
      next = new THREE.BufferGeometry();
      // Keep only the vertices that are still in use.
      const order = new Map<number, number>(), compact = Array.from(less, (i) => { let at = order.get(i); if (at === undefined) order.set(i, at = order.size); return at; });
      for (const [name, attribute] of Object.entries(source.attributes)) {
        const array = new (attribute.array.constructor as new (n: number) => THREE.TypedArray)(order.size * attribute.itemSize);
        for (const [from, to] of order) for (let c = 0; c < attribute.itemSize; c++) array[to * attribute.itemSize + c] = attribute.array[from * attribute.itemSize + c];
        next.setAttribute(name, new THREE.BufferAttribute(array, attribute.itemSize, attribute.normalized));
      }
      next.setIndex(new THREE.BufferAttribute(order.size > 65535 ? Uint32Array.from(compact) : Uint16Array.from(compact), 1));
      made.set(source, next);
    }
    if (next.index!.count) mesh.geometry = next;
    else drop.push(mesh);
  });
  for (const mesh of drop) mesh.removeFromParent();
  return result;
}

/** `fuse` for a machine that is running: its nodes stay the same objects, so whatever poses them goes on working. */
export function settle<T extends THREE.Object3D>(root: T, keep: Iterable<string> = []): T {
  const kept = new Set(keep), fused = fuse(root, kept), meshes: THREE.Object3D[] = [];
  const anchors = new Map<string, THREE.Object3D>();
  fused.traverse((o) => { if (kept.has(o.name)) anchors.set(o.name, o); });
  root.traverse((o) => { if ((o as THREE.Mesh).isMesh && !o.userData.guide && !(o as THREE.SkinnedMesh).isSkinnedMesh) meshes.push(o); });
  const stay = (o: THREE.Object3D): boolean => o.children.some((c) => (kept.has(c.name) || c.userData.guide) || stay(c));
  for (const mesh of meshes) if (!stay(mesh)) mesh.removeFromParent();
  const own = (o: THREE.Object3D) => o.children.filter((c) => (c as THREE.Mesh).isMesh && !c.userData.guide);
  const targets: [THREE.Object3D, THREE.Object3D][] = [[root, fused]];
  root.traverse((o) => { const from = anchors.get(o.name); if (from && o !== root) targets.push([o, from]); });
  for (const [to, from] of targets) for (const mesh of own(from)) to.add(mesh);
  return root;
}
