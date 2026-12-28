import * as THREE from "three";

export function windmill(blades: number) {
  const wood = new THREE.MeshStandardMaterial({ name: "wood", color: "#8b5e3c", roughness: 0.8 });
  const cloth = new THREE.MeshStandardMaterial({ name: "cloth", color: "#e8dcc2", side: THREE.DoubleSide });
  const object = new THREE.Group();
  object.name = "windmill";
  object.add(new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.5, 3, 8).translate(0, 1.5, 0), wood));
  const rotor = new THREE.Group();
  rotor.name = "rotor";
  rotor.position.set(0, 2.8, 0.5);
  for (let i = 0; i < blades; i++) {
    const blade = new THREE.Mesh(new THREE.PlaneGeometry(0.4, 1.8).translate(0, 1.1, 0), cloth);
    blade.name = `blade-${i}`;
    blade.rotation.z = (i / blades) * Math.PI * 2;
    rotor.add(blade);
  }
  object.add(rotor);
  const times = [0, 1, 2, 3, 4], turn = new THREE.Quaternion(), axis = new THREE.Vector3(0, 0, 1);
  const track = new THREE.QuaternionKeyframeTrack("rotor.quaternion", times, times.flatMap((t) => turn.setFromAxisAngle(axis, (t / 4) * Math.PI * 2).toArray()));
  return { object, rotor, clips: [new THREE.AnimationClip("turn", 4, [track])] };
}
