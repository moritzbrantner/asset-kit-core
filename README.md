# asset-kit-core

What every asset kit repository shares, so that a kit contains only its own style, systems and pieces.

- **Pinned sources.** Fetch asset-tooling bundles or other kits by SHA-256 and publish or reuse their pieces.
- **GLB without a browser.** `writeGlb` bakes three.js objects, skins, instances, clips and custom attributes such as `_WIND`. `readGlb` reads them back with their images intact. The kit's files need no extension beyond KTX2 textures. Only the page's copy is packed with `EXT_meshopt_compression`, to a third or half of its size.
- **One manifest.** `kit.json` lists every piece with its levels, cost, bounds, collision, clips, licence and origin.
- **Checks.** Hashes, budgets, licences, level order and the Khronos glTF validator.
- **A showcase.** Scenes with controls, a timeline that can be scrubbed, light moods, a searchable catalogue and a GLB download, on GitHub Pages.
- **One workflow.** It checks, builds, photographs every scene in Chromium, deploys the page and publishes `kit-v<N>` when the kit changed.

[asset-tooling](https://github.com/moritzbrantner/asset-tooling) still owns Blender recipes, baking and the releases it publishes. [procgen-studio](https://github.com/moritzbrantner/procgen-studio) owns the graph editor. This package only packages, checks and shows.

## Start a kit

Start from [steampunk-kit](https://github.com/moritzbrantner/steampunk-kit), the reference kit: `kit.config.ts` says what the kit contains, and `site/main.ts` lists its scenes. ([`test/fixture/`](test/fixture/) is only the smallest thing the tests can build.) Then depend on this repository by commit:

```json
"dependencies": {
  "@moritzbrantner/asset-kit-core": "git+https://github.com/moritzbrantner/asset-kit-core.git#<commit>",
  "three": "0.188.0"
}
```

```sh
bunx asset-kit build   # dist/kit: kit.json, models, textures
bunx asset-kit check
bunx asset-kit site    # dist/site
bunx asset-kit shots   # dist/shots, one picture per scene
bunx asset-kit serve
```

The kit's only workflow calls [`kit.yml`](.github/workflows/kit.yml):

```yaml
on:
  pull_request:
  push: { branches: [main] }
jobs:
  kit:
    permissions: { contents: write, pages: write, id-token: write }
    uses: moritzbrantner/asset-kit-core/.github/workflows/kit.yml@<commit>
```

## Rules for a scene

`build` returns an object and, if it moves, `sample(time)`. Derive the pose from `time` alone. The visitor can then scrub, reverse or jump, a picture of a moment is repeatable, and the same function can bake a clip for a game engine. Keep steam, sparks and other effects as functions of time too.

Objects with `userData.guide = true` are drawn in the showcase and left out of exports and costs. The address keeps every control, so a view can be shared as a link. Add `still=1&t=2.5` to freeze it.

## Use a kit in a game

Pin `https://github.com/moritzbrantner/<kit>/releases/download/kit-v<N>/<kit>.tar` with the hash beside it. Units are metres, +Y is up. Files refer to shared textures by relative path, so keep the folders as they are.

## Credits

The skies and ground surfaces in `assets/` come from [Poly Haven](https://polyhaven.com) and are CC0. Skies: Studio Small 08, Industrial Workshop Foundry, Kloofendal 48d Partly Cloudy, Overcast Soil, Industrial Sunset, Kloppenheim 02. Surfaces: Cobblestone Floor 08, Concrete Floor Worn 001, Brown Mud Leaves 01, Leafy Grass, Dirt Aerial 03, Wood Planks Dirt, Snow 02, Aerial Rocks 02. Below the horizon, each outdoor sky was replaced with haze. Contact shading is [N8AO](https://github.com/N8python/n8ao) (CC0).
