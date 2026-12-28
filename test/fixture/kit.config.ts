import * as THREE from "three";
import { defineKit } from "../../src/index.ts";
import { windmill } from "./windmill.ts";

export default defineKit({
  name: "example-kit",
  title: "Example",
  compress: true, budget: { triangles: 2000, materials: 3, megabytes: 1 },
  async pieces() {
    const { object, clips } = windmill(4);
    const far = new THREE.Mesh(new THREE.BoxGeometry(1, 3, 1).translate(0, 1.5, 0), new THREE.MeshStandardMaterial({ name: "wood", color: "#8b5e3c" }));
    return [{ key: "windmill", title: "Windmill", family: "Machines", model: object, clips, levels: [{ model: far, distance: 60 }], collision: { boxes: [{ min: [-0.5, 0, -0.5], max: [0.5, 3, 0.5] }] }, data: { blades: 4 } }];
  },
});
