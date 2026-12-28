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
