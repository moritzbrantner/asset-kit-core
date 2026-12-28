import * as THREE from "three";

export type Measure = { triangles: number; draws: number; materials: string[]; bounds: { min: number[]; max: number[] } };
const round = (values: number[]) => values.map((n) => Math.round(n * 1e4) / 1e4);

/** What an object costs and occupies. Guides count for nothing. */
export function measure(root: THREE.Object3D): Measure {
  let triangles = 0, draws = 0;
  const materials = new Set<string>(), box = new THREE.Box3();
  root.updateMatrixWorld(true);
  (function visit(object: THREE.Object3D) {
    if (!object.visible || object.userData.guide) return;
    const mesh = object as THREE.InstancedMesh;
    if (mesh.isMesh) {
      const count = Math.min(mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count, mesh.geometry.drawRange.count);
      const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      triangles += (count / 3) * (mesh.isInstancedMesh ? mesh.count : 1);
      draws += list.length;
      for (const m of list) materials.add(m.name || m.type);
      if (mesh.isInstancedMesh) mesh.computeBoundingBox();
      else mesh.geometry.computeBoundingBox();
      const own = (mesh.isInstancedMesh ? mesh.boundingBox : mesh.geometry.boundingBox)!;
      if (!own.isEmpty()) box.union(own.clone().applyMatrix4(mesh.matrixWorld));
    }
    for (const child of object.children) visit(child);
  })(root);
  if (box.isEmpty()) box.set(new THREE.Vector3(), new THREE.Vector3());
  return { triangles: Math.round(triangles), draws, materials: [...materials].sort(), bounds: { min: round(box.min.toArray()), max: round(box.max.toArray()) } };
}

/** Surface in square metres for each material. */
export function surfaces(root: THREE.Object3D): Map<string, number> {
  const areas = new Map<string, number>(), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  root.updateMatrixWorld(true);
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh || object.userData.guide || (mesh as THREE.InstancedMesh).isInstancedMesh) return;
    const { index, attributes: { position }, groups } = mesh.geometry, list = [mesh.material].flat(), total = index?.count ?? position.count;
    for (const { start, count, materialIndex } of list.length > 1 ? groups : [{ start: 0, count: total, materialIndex: 0 }]) {
      let area = 0;
      const at = (i: number, out: THREE.Vector3) => out.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(mesh.matrixWorld);
      for (let i = start; i + 2 < Math.min(total, start + count); i += 3) area += at(i + 1, b).sub(at(i, a)).cross(at(i + 2, c).sub(a)).length() / 2;
      const name = list[materialIndex ?? 0].name;
      areas.set(name, (areas.get(name) ?? 0) + area);
    }
  });
  return areas;
}

/** The cells of a grid that a surface passes through, with `cell` metres to a side. */
function cells(root: THREE.Object3D, cell: number): Set<string> {
  const found = new Set<string>(), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), p = new THREE.Vector3();
  root.updateMatrixWorld(true);
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh || object.userData.guide || (mesh as THREE.InstancedMesh).isInstancedMesh) return;
    const { index, attributes: { position } } = mesh.geometry, total = index?.count ?? position.count;
    const at = (i: number, out: THREE.Vector3) => out.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(mesh.matrixWorld);
    for (let i = 0; i + 2 < total; i += 3) {
      at(i, a); at(i + 1, b); at(i + 2, c);
      const n = Math.min(200, Math.max(1, Math.ceil(Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a)) / (cell * 0.5))));
      for (let u = 0; u <= n; u++) for (let v = 0; v <= n - u; v++) {
        p.copy(a).multiplyScalar(1 - (u + v) / n).addScaledVector(b, u / n).addScaledVector(c, v / n).divideScalar(cell).floor();
        found.add(`${p.x},${p.y},${p.z}`);
      }
    }
  });
  return found;
}

/** The share of the places a fine model fills where the coarse one has nothing near. */
function bare(fine: THREE.Object3D, coarse: THREE.Object3D, cell: number) {
  const there = cells(coarse, cell), wanted = cells(fine, cell), near = [-1, 0, 1];
  let missing = 0;
  for (const key of wanted) {
    const [x, y, z] = key.split(",").map(Number);
    if (!near.some((i) => near.some((j) => near.some((k) => there.has(`${x + i},${y + j},${z + k}`))))) missing++;
  }
  return missing / (wanted.size || 1);
}

/** What a coarse level is missing: a side of the outline, most of a material that can be seen from afar, or a part such as a leg. */
export function lost(fine: THREE.Object3D, coarse: THREE.Object3D): string[] {
  const [a, b] = [new THREE.Box3().setFromObject(fine), new THREE.Box3().setFromObject(coarse)], size = a.max.distanceTo(a.min), problems: string[] = [];
  for (const side of ["min", "max"] as const) for (const axis of ["x", "y", "z"] as const) if (Math.abs(a[side][axis] - b[side][axis]) > size * 0.02) problems.push(`its ${side} ${axis} is off by ${Math.abs(a[side][axis] - b[side][axis]).toFixed(2)} m`);
  const before = surfaces(fine), after = surfaces(coarse), whole = [...before.values()].reduce((n, x) => n + x, 0);
  for (const [name, area] of before) if (area > whole * 0.03 && (after.get(name) ?? 0) < area * 0.65) problems.push(`${name || "a material"} keeps ${Math.round((100 * (after.get(name) ?? 0)) / area)} % of its surface`);
  const gone = bare(fine, coarse, size / 28);
  if (gone > 0.01) problems.push(`${(gone * 100).toFixed(1)} % of the places it fills are empty`);
  return problems;
}
