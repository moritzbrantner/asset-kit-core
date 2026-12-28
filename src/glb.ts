// Write and read GLB without a browser, a canvas or a FileReader, so that a kit can bake
// what its systems grow, route or assemble and hand it to any engine.
import { Accessor, Document, type GLTF, Logger, type Material as GltfMaterial, type Mesh as GltfMesh, type Node as GltfNode, type Skin, type Texture as GltfTexture, WebIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS, KHRMaterialsEmissiveStrength, KHRTextureBasisu } from "@gltf-transform/extensions";
import * as THREE from "three";

export type ImageBytes = { bytes: Uint8Array; mimeType: string };

/** Objects a consumer cannot use (sprites, points, lines, guides) stay out of an export. */
const exported = (object: THREE.Object3D) => object.visible && !object.userData.guide;

const attributeNames: Record<string, string> = {
  position: "POSITION",
  normal: "NORMAL",
  tangent: "TANGENT",
  uv: "TEXCOORD_0",
  uv1: "TEXCOORD_1",
  color: "COLOR_0",
  skinIndex: "JOINTS_0",
  skinWeight: "WEIGHTS_0",
};
const sizes: Record<number, GLTF.AccessorType> = { 1: "SCALAR", 2: "VEC2", 3: "VEC3", 4: "VEC4", 16: "MAT4" };
const semantic = (name: string) => attributeNames[name] ?? (name.startsWith("_") ? name.toUpperCase() : `_${name.toUpperCase()}`);

function io() {
  return new WebIO().setLogger(new Logger(Logger.Verbosity.SILENT)).registerExtensions(ALL_EXTENSIONS);
}

async function imageOf(texture: THREE.Texture): Promise<ImageBytes> {
  const kept = texture.userData.image as ImageBytes | undefined;
  if (kept) return kept;
  const source = texture.image as (CanvasImageSource & { width: number; height: number; data?: Uint8Array }) | undefined;
  if (source && typeof OffscreenCanvas !== "undefined" && !(texture as THREE.CompressedTexture).isCompressedTexture) {
    const canvas = new OffscreenCanvas(source.width, source.height);
    const context = canvas.getContext("2d")!;
    if (source.data) context.putImageData(new ImageData(new Uint8ClampedArray(source.data), source.width, source.height), 0, 0);
    else context.drawImage(source, 0, 0);
    const blob = await canvas.convertToBlob({ type: "image/png" });
    return { bytes: new Uint8Array(await blob.arrayBuffer()), mimeType: "image/png" };
  }
  throw new Error(`Texture ${texture.name || texture.uuid} has no source bytes to export`);
}

/** Bake an object tree and its clips into one self-contained GLB. */
export async function writeGlb(root: THREE.Object3D, options: { clips?: THREE.AnimationClip[]; extras?: Record<string, unknown> } = {}) {
  const document = new Document();
  document.setLogger(new Logger(Logger.Verbosity.SILENT));
  document.getRoot().getAsset().generator = "asset-kit-core";
  const buffer = document.createBuffer();
  const accessors = new Map<THREE.BufferAttribute | THREE.InterleavedBufferAttribute, Accessor>();
  const materials = new Map<THREE.Material, GltfMaterial>();
  const textures = new Map<THREE.Texture, GltfTexture>();
  const meshes = new Map<string, GltfMesh>();
  const nodes = new Map<string, GltfNode>();
  const placed = new Map<THREE.Object3D, GltfNode>(), skinned: [THREE.SkinnedMesh, GltfNode][] = [];
  let emissive: KHRMaterialsEmissiveStrength | undefined;

  function accessor(attribute: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, name: string) {
    let result = accessors.get(attribute);
    if (result) return result;
    let { itemSize } = attribute;
    let array = attribute.array as Accessor["getArray"] extends () => infer T ? NonNullable<T> : never;
    if ((attribute as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute || !sizes[itemSize]) {
      const copy = new Float32Array(attribute.count * itemSize);
      for (let i = 0; i < attribute.count; i++) for (let j = 0; j < itemSize; j++) copy[i * itemSize + j] = attribute.getComponent(i, j);
      array = copy;
    }
    // glTF pads three-byte rows. Four normalized bytes keep the row aligned without padding.
    if (itemSize === 3 && !(array instanceof Float32Array)) {
      const copy = new Float32Array(attribute.count * 3);
      for (let i = 0; i < attribute.count; i++) for (let j = 0; j < 3; j++) copy[i * 3 + j] = attribute.getComponent(i, j);
      array = copy;
      itemSize = 3;
    }
    // A viewer can brighten a vertex beyond white, a glTF file cannot.
    if (name === "color" && array instanceof Float32Array && array.some((n) => n > 1)) array = array.map((n) => Math.min(1, n));
    result = document.createAccessor(name).setType(sizes[itemSize]).setArray(array).setNormalized(attribute.normalized && !(array instanceof Float32Array)).setBuffer(buffer);
    accessors.set(attribute, result);
    return result;
  }

  async function texture(source: THREE.Texture | null) {
    if (!source) return null;
    let result = textures.get(source);
    if (!result) {
      const image = await imageOf(source);
      if (image.mimeType === "image/ktx2") document.createExtension(KHRTextureBasisu).setRequired(true);
      result = document.createTexture(source.name).setImage(image.bytes as Uint8Array<ArrayBuffer>).setMimeType(image.mimeType);
      textures.set(source, result);
    }
    return result;
  }

  async function material(source: THREE.Material) {
    let result = materials.get(source);
    if (result) return result;
    const m = source as THREE.MeshStandardMaterial;
    result = document.createMaterial(m.name)
      .setBaseColorFactor([m.color?.r ?? 1, m.color?.g ?? 1, m.color?.b ?? 1, m.opacity].map((n) => Math.min(1, n)) as [number, number, number, number])
      .setMetallicFactor(m.metalness ?? 0)
      .setRoughnessFactor(m.roughness ?? 1)
      .setDoubleSided(m.side === THREE.DoubleSide)
      .setAlphaMode(m.alphaTest > 0 ? "MASK" : m.transparent ? "BLEND" : "OPAQUE")
      .setBaseColorTexture(await texture(m.map ?? null))
      .setNormalTexture(await texture(m.normalMap ?? null))
      .setMetallicRoughnessTexture(await texture(m.roughnessMap ?? null))
      .setOcclusionTexture(await texture(m.aoMap ?? null))
      .setEmissiveTexture(await texture(m.emissiveMap ?? null));
    if (m.alphaTest > 0) result.setAlphaCutoff(m.alphaTest);
    if (m.normalScale) result.setNormalScale(m.normalScale.x);
    for (const [map, info] of [[m.map, result.getBaseColorTextureInfo()], [m.normalMap, result.getNormalTextureInfo()], [m.roughnessMap, result.getMetallicRoughnessTextureInfo()], [m.aoMap, result.getOcclusionTextureInfo()], [m.emissiveMap, result.getEmissiveTextureInfo()]] as const) {
      if (map && info) info.setTexCoord(map.channel).setWrapS(map.wrapS === THREE.RepeatWrapping ? 10497 : 33071).setWrapT(map.wrapT === THREE.RepeatWrapping ? 10497 : 33071);
    }
    if (m.emissive && m.emissive.getHex() && m.emissiveIntensity > 0) {
      const peak = Math.max(m.emissive.r, m.emissive.g, m.emissive.b) * m.emissiveIntensity;
      const scale = m.emissiveIntensity / Math.max(1, peak);
      result.setEmissiveFactor([m.emissive.r * scale, m.emissive.g * scale, m.emissive.b * scale]);
      if (peak > 1) {
        emissive ??= document.createExtension(KHRMaterialsEmissiveStrength);
        result.setExtension("KHR_materials_emissive_strength", emissive.createEmissiveStrength().setEmissiveStrength(peak));
      }
    }
    materials.set(source, result);
    return result;
  }

  async function mesh(source: THREE.Mesh) {
    const list = Array.isArray(source.material) ? source.material : [source.material];
    const key = [source.geometry.uuid, ...list.map((m) => m.uuid)].join();
    let result = meshes.get(key);
    if (result) return result;
    result = document.createMesh(source.geometry.name || source.name);
    const { geometry } = source;
    const total = geometry.index?.count ?? geometry.attributes.position.count;
    const groups = geometry.groups.length && list.length > 1 ? geometry.groups : [{ start: 0, count: total, materialIndex: 0 }];
    for (const group of groups) {
      const count = Math.min(group.count, total - group.start);
      if (!(count > 0)) continue;
      const large = geometry.attributes.position.count > 65535;
      const indices = new (large ? Uint32Array : Uint16Array)(count);
      for (let i = 0; i < count; i++) indices[i] = geometry.index ? geometry.index.getX(group.start + i) : group.start + i;
      const primitive = document.createPrimitive()
        .setIndices(document.createAccessor().setType("SCALAR").setArray(indices).setBuffer(buffer))
        .setMaterial(await material(list[group.materialIndex ?? 0]));
      for (const [name, attribute] of Object.entries(geometry.attributes)) primitive.setAttribute(semantic(name), accessor(attribute as THREE.BufferAttribute, name));
      result.addPrimitive(primitive);
    }
    meshes.set(key, result);
    return result;
  }

  async function node(source: THREE.Object3D): Promise<GltfNode> {
    const result = document.createNode(source.name).setTranslation(source.position.toArray()).setScale(source.scale.toArray());
    const q = source.quaternion.clone().normalize();
    result.setRotation([q.x, q.y, q.z, q.w]);
    if (source.userData.extras) result.setExtras(source.userData.extras);
    if (source.name) nodes.set(source.name, result);
    placed.set(source, result);
    const instanced = source as THREE.InstancedMesh;
    if (instanced.isInstancedMesh) {
      const shared = await mesh(instanced);
      const matrix = new THREE.Matrix4(), at = new THREE.Vector3(), turn = new THREE.Quaternion(), size = new THREE.Vector3();
      for (let i = 0; i < instanced.count; i++) {
        instanced.getMatrixAt(i, matrix);
        matrix.decompose(at, turn, size);
        if (size.lengthSq() === 0) continue;
        result.addChild(document.createNode(`${source.name || "instance"}-${i}`).setTranslation(at.toArray()).setRotation([turn.x, turn.y, turn.z, turn.w]).setScale(size.toArray()).setMesh(shared));
      }
    } else if ((source as THREE.Mesh).isMesh) {
      result.setMesh(await mesh(source as THREE.Mesh));
      if ((source as THREE.SkinnedMesh).isSkinnedMesh) skinned.push([source as THREE.SkinnedMesh, result]);
    }
    for (const child of source.children) if (exported(child)) result.addChild(await node(child));
    return result;
  }

  const scene = document.createScene(root.name || "scene").addChild(await node(root));
  document.getRoot().setDefaultScene(scene);
  // Meshes on the same skeleton share one skin. A joint that is hidden or lies outside the exported tree cannot be written.
  const skins = new Map<string, Skin>();
  for (const [source, target] of skinned) {
    const { skeleton, bindMatrix } = source, key = `${skeleton.uuid}/${bindMatrix.elements}`;
    let skin = skins.get(key);
    if (!skin) {
      const inverse = new Float32Array(skeleton.bones.length * 16), one = new THREE.Matrix4();
      skin = document.createSkin(source.name);
      for (const [i, bone] of skeleton.bones.entries()) {
        const joint = placed.get(bone);
        if (!joint) throw new Error(`${source.name || "A skinned mesh"} hangs on the bone ${bone.name}, which is not exported with it`);
        skin.addJoint(joint);
        one.multiplyMatrices(skeleton.boneInverses[i], bindMatrix).toArray(inverse, i * 16);
        // The last row of a bind matrix has to be exactly 0 0 0 1.
        for (const [k, n] of [[3, 0], [7, 0], [11, 0], [15, 1]]) inverse[i * 16 + k] = n;
      }
      skin.setInverseBindMatrices(document.createAccessor().setType("MAT4").setArray(inverse).setBuffer(buffer));
      skins.set(key, skin);
    }
    target.setSkin(skin);
  }
  if (options.extras) scene.setExtras(options.extras);
  const paths = { position: "translation", quaternion: "rotation", scale: "scale" } as const;
  for (const clip of options.clips ?? []) {
    const animation = document.createAnimation(clip.name);
    for (const track of clip.tracks) {
      const dot = track.name.lastIndexOf(".");
      const target = nodes.get(track.name.slice(0, dot));
      const path = paths[track.name.slice(dot + 1) as keyof typeof paths];
      if (!target || !path) throw new Error(`Clip ${clip.name}: no exported node for track ${track.name}`);
      const step = track.getInterpolation() === THREE.InterpolateDiscrete;
      const sampler = document.createAnimationSampler()
        .setInput(document.createAccessor().setType("SCALAR").setArray(new Float32Array(track.times)).setBuffer(buffer))
        .setOutput(document.createAccessor().setType(path === "rotation" ? "VEC4" : "VEC3").setArray(new Float32Array(track.values)).setBuffer(buffer))
        .setInterpolation(step ? "STEP" : "LINEAR");
      animation.addSampler(sampler).addChannel(document.createAnimationChannel().setTargetNode(target).setTargetPath(path).setSampler(sampler));
    }
  }
  return await io().writeBinary(document);
}

const threeNames = Object.fromEntries(Object.entries(attributeNames).map(([three, gltf]) => [gltf, three]));

/** Read a GLB into three.js objects, with its skins. Images stay encoded in `texture.userData.image`, so they can be written again. */
export async function readGlb(bytes: Uint8Array): Promise<{ scene: THREE.Group; clips: THREE.AnimationClip[] }> {
  const document = await io().readBinary(bytes as Uint8Array<ArrayBuffer>);
  const materials = new Map<GltfMaterial | null, THREE.MeshStandardMaterial>();
  const textures = new Map<string, THREE.Texture>();
  const attributes = new Map<Accessor, THREE.BufferAttribute>();
  const geometries = new Map<object, THREE.BufferGeometry>();

  function texture(source: GltfTexture | null, info: { getTexCoord(): number; getWrapS(): number; getWrapT(): number } | null, colour: boolean) {
    if (!source) return null;
    const channel = info?.getTexCoord() ?? 0;
    const key = `${document.getRoot().listTextures().indexOf(source)}/${channel}/${colour}`;
    let result = textures.get(key);
    if (!result) {
      result = new THREE.Texture();
      result.name = source.getName();
      result.flipY = false;
      result.channel = channel;
      if (colour) result.colorSpace = THREE.SRGBColorSpace;
      if (info?.getWrapS() === 10497) result.wrapS = THREE.RepeatWrapping;
      if (info?.getWrapT() === 10497) result.wrapT = THREE.RepeatWrapping;
      result.userData.image = { bytes: source.getImage()!, mimeType: source.getMimeType() } satisfies ImageBytes;
      textures.set(key, result);
    }
    return result;
  }
  function material(source: GltfMaterial | null) {
    let result = materials.get(source);
    if (result) return result;
    result = new THREE.MeshStandardMaterial({ name: source?.getName() ?? "", roughness: 1, metalness: source ? 1 : 0 });
    if (source) {
      const [r, g, b, a] = source.getBaseColorFactor();
      result.color.setRGB(r, g, b);
      result.opacity = a;
      result.roughness = source.getRoughnessFactor();
      result.metalness = source.getMetallicFactor();
      result.side = source.getDoubleSided() ? THREE.DoubleSide : THREE.FrontSide;
      result.alphaTest = source.getAlphaMode() === "MASK" ? source.getAlphaCutoff() : 0;
      result.transparent = source.getAlphaMode() === "BLEND";
      result.map = texture(source.getBaseColorTexture(), source.getBaseColorTextureInfo(), true);
      result.normalMap = texture(source.getNormalTexture(), source.getNormalTextureInfo(), false);
      result.roughnessMap = result.metalnessMap = texture(source.getMetallicRoughnessTexture(), source.getMetallicRoughnessTextureInfo(), false);
      result.aoMap = texture(source.getOcclusionTexture(), source.getOcclusionTextureInfo(), false);
      result.emissiveMap = texture(source.getEmissiveTexture(), source.getEmissiveTextureInfo(), true);
      result.normalScale.setScalar(source.getNormalScale());
      const [er, eg, eb] = source.getEmissiveFactor();
      result.emissive.setRGB(er, eg, eb);
      const strength = source.getExtension<import("@gltf-transform/extensions").EmissiveStrength>("KHR_materials_emissive_strength");
      result.emissiveIntensity = strength?.getEmissiveStrength() ?? 1;
    }
    materials.set(source, result);
    return result;
  }
  function attribute(source: Accessor) {
    let result = attributes.get(source);
    if (!result) attributes.set(source, result = new THREE.BufferAttribute(source.getArray()!.slice() as THREE.TypedArray, source.getElementSize(), source.getNormalized()));
    return result;
  }
  const joints = new Set(document.getRoot().listSkins().flatMap((skin) => skin.listJoints()));
  const placed = new Map<GltfNode, THREE.Object3D>(), skinned: [THREE.SkinnedMesh, Skin][] = [];
  function node(source: GltfNode): THREE.Object3D {
    const result = joints.has(source) ? new THREE.Bone() : new THREE.Group(), skin = source.getSkin();
    placed.set(source, result);
    result.name = source.getName();
    result.position.fromArray(source.getTranslation());
    result.quaternion.fromArray(source.getRotation());
    result.scale.fromArray(source.getScale());
    if (Object.keys(source.getExtras()).length) result.userData.extras = source.getExtras();
    for (const [index, primitive] of (source.getMesh()?.listPrimitives() ?? []).entries()) {
      let geometry = geometries.get(primitive);
      if (!geometry) {
        geometry = new THREE.BufferGeometry();
        for (const name of primitive.listSemantics()) geometry.setAttribute(threeNames[name] ?? name.toLowerCase(), attribute(primitive.getAttribute(name)!));
        const indices = primitive.getIndices();
        if (indices) geometry.setIndex(attribute(indices));
        geometries.set(primitive, geometry);
      }
      const surface = material(primitive.getMaterial());
      if (geometry.attributes.color) surface.vertexColors = true;
      const mesh = skin ? new THREE.SkinnedMesh(geometry, surface) : new THREE.Mesh(geometry, surface);
      if (skin) skinned.push([mesh as unknown as THREE.SkinnedMesh, skin]);
      mesh.name = `${source.getName()}:${index}`;
      result.add(mesh);
    }
    for (const child of source.listChildren()) result.add(node(child));
    return result;
  }

  const scene = new THREE.Group();
  const root = document.getRoot();
  const source = root.getDefaultScene() ?? root.listScenes()[0];
  for (const child of source?.listChildren() ?? []) scene.add(node(child));
  const skeletons = new Map<Skin, THREE.Skeleton>();
  for (const [mesh, skin] of skinned) {
    let skeleton = skeletons.get(skin);
    if (!skeleton) {
      const inverse = skin.getInverseBindMatrices()?.getArray();
      skeletons.set(skin, skeleton = new THREE.Skeleton(skin.listJoints().map((j) => placed.get(j) as THREE.Bone), skin.listJoints().map((_, i) => (inverse ? new THREE.Matrix4().fromArray(inverse, i * 16) : new THREE.Matrix4()))));
    }
    mesh.bind(skeleton, new THREE.Matrix4());
  }
  const clips = root.listAnimations().map((animation) => new THREE.AnimationClip(animation.getName(), -1, animation.listChannels().flatMap((channel) => {
    const target = channel.getTargetNode()?.getName(), sampler = channel.getSampler()!;
    const times = sampler.getInput()!.getArray()!, values = sampler.getOutput()!.getArray()!;
    if (!target) return [];
    const mode = sampler.getInterpolation() === "STEP" ? THREE.InterpolateDiscrete : THREE.InterpolateLinear;
    switch (channel.getTargetPath()) {
      case "rotation": return [new THREE.QuaternionKeyframeTrack(`${target}.quaternion`, [...times], [...values], mode)];
      case "translation": return [new THREE.VectorKeyframeTrack(`${target}.position`, [...times], [...values], mode)];
      case "scale": return [new THREE.VectorKeyframeTrack(`${target}.scale`, [...times], [...values], mode)];
      default: return [];
    }
  })));
  return { scene, clips };
}
