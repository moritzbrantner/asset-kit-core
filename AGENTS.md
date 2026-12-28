# asset-kit-core

- Shared packaging, checking and showing for asset kits. No kit-specific style, piece or system belongs here.
- Blender recipes, bakes and released bundles stay in asset-tooling. The graph editor stays in procgen-studio.
- Kits pin this repository by commit. Keep `kit.json` (`asset-kit-v1`) and the `ShowScene` contract compatible, or name a new schema.
- `bun run check`, then `bun ../../src/cli.ts all` in `test/fixture/`. Look at the pictures in `test/fixture/dist/shots`, not only at the exit code.
