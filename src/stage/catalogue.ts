import * as THREE from "three";
import type { Collision, Piece } from "../kit.ts";
import { element } from "./controls.ts";
import { flag, type ShowScene, text } from "./scene.ts";

function guide(collision: Collision) {
  const group = new THREE.Group();
  group.userData.guide = true;
  if (collision === "none") return group;
  const line = new THREE.LineBasicMaterial({ color: "#ff8a3c" });
  if ("boxes" in collision) for (const { min, max } of collision.boxes) {
    const size = max.map((n, i) => n - min[i]) as [number, number, number];
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(...size)), line);
    edges.position.fromArray(min.map((n, i) => (n + max[i]) / 2));
    group.add(edges);
  } else {
    const points = "hull" in collision ? collision.hull : collision.mesh.vertices;
    const geometry = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(points.flat(), 3));
    if ("mesh" in collision) {
      geometry.setIndex(collision.mesh.triangles.flat());
      group.add(new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 5), line));
    } else group.add(new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(...new THREE.Box3().setFromPoints(points.map((p) => new THREE.Vector3(...p))).getSize(new THREE.Vector3()).toArray())), line).translateOnAxis(new THREE.Vector3(0, 1, 0), new THREE.Box3().setFromPoints(points.map((p) => new THREE.Vector3(...p))).getCenter(new THREE.Vector3()).y));
  }
  return group;
}

/** The searchable list of pieces. It is the one scene every kit has. */
export function catalogue(pieces: Piece[]): ShowScene {
  const clips = pieces.some((p) => p.clips.length);
  return {
    id: "pieces",
    title: "Every piece",
    text: "Search the kit, compare levels of detail and collision, and download a piece. The files here are packed for the web, and the release holds them plain for games.",
    group: "Catalogue",
    ground: "none",
    mood: "studio",
    controls: [
      { key: "piece", label: "Piece", type: "choice", options: pieces.map((p) => ({ value: p.key, label: p.title })), value: pieces[0]?.key ?? "" },
      { key: "level", label: "Level of detail", type: "choice", options: [...new Set(pieces.flatMap((p) => p.files.map((f) => f.level)))], value: "lod0" },
      { key: "collision", label: "Show collision", type: "toggle", value: false },
      { key: "wire", label: "Show wireframe", type: "toggle", value: false },
    ],
    ...(clips ? { duration: 12 } : {}),
    async build(stage, values) {
      const piece = stage.piece(text(values, "piece"));
      const file = piece.files.find((f) => f.level === values.level) ?? piece.files[0];
      const { scene, clips } = await stage.load(piece.key, file.level);
      if (flag(values, "wire")) scene.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (mesh.isMesh) mesh.material = new THREE.MeshBasicMaterial({ color: "#f3e3c3", wireframe: true });
      });
      const object = new THREE.Group().add(scene);
      if (flag(values, "collision")) object.add(guide(piece.collision));
      const mixer = clips.length ? new THREE.AnimationMixer(scene) : undefined;
      if (mixer) mixer.clipAction(clips[0]).play();
      const size = piece.bounds.max.map((n, i) => n - piece.bounds.min[i]);
      return {
        object, clips,
        sample: mixer ? (time) => { mixer.setTime(time); } : undefined,
        facts: () => ({
          Key: piece.key,
          Size: `${size.map((n) => n.toFixed(2)).join(" × ")} m`,
          [`Triangles, ${file.level}`]: file.triangles.toLocaleString("en"),
          Levels: piece.files.length,
          File: `${(file.bytes / 1024).toFixed(0)} KiB before shared textures`,
          Collision: piece.collision === "none" ? "Walk-through" : "boxes" in piece.collision ? `${piece.collision.boxes.length} boxes` : "hull" in piece.collision ? "Convex hull" : `${piece.collision.mesh.triangles.length} triangles`,
          ...(piece.clips.length ? { Clips: piece.clips.length } : {}),
          Licence: `${piece.origin.license} · ${piece.origin.credit}`,
        }),
      };
    },
  };
}

/** Replaces the long select with a search box and buttons by family. */
export function pieceList(pieces: Piece[], current: string, choose: (key: string) => void) {
  const list = element("div", { className: "pieces" });
  const search = element("input", { type: "search", placeholder: `Search ${pieces.length} pieces`, ariaLabel: "Search pieces" });
  function fill() {
    const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
    const found = pieces.filter((p) => words.every((w) => `${p.key} ${p.title} ${p.family} ${p.tags.join(" ")}`.toLowerCase().includes(w)));
    list.replaceChildren(...[...Map.groupBy(found, (p) => p.family)].sort(([a], [b]) => a.localeCompare(b)).map(([family, items]) => {
      const box = element("details", { open: words.length > 0 || items.some((p) => p.key === current) }, element("summary", {}, family, element("small", {}, String(items.length))));
      box.append(...items.map((p) => element("button", { type: "button", ariaPressed: String(p.key === current), onclick: () => { current = p.key; fill(); choose(p.key); } }, p.title)));
      return box;
    }), ...(found.length ? [] : [element("p", {}, "No piece matches. Try a shorter word.")]));
  }
  search.oninput = fill;
  fill();
  return element("div", { className: "control" }, search, list);
}
