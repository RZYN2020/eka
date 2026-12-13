# Architecture

Eka is a static Astro publication. The repository has one content source and keeps browser-side JavaScript limited to features that require interaction.

## Main boundaries

- `src/content/writing/`: articles and their presentation metadata. The Feishu
  `Blog` wiki is mirrored into this directory by `scripts/sync-feishu.mjs`; the
  files stay plain Markdown (images in `<slug>/assets/`, no source markers), so
  the directory can be maintained by hand whenever the sync is not running.
- `src/content/pages/`: page prose mirrored from the wiki (today `about.md`);
  the layouts around it stay code.
- `src/generated/`: every artifact the sync produces (`taxonomy.js`, `site.js`).
  Nothing here is hand-edited; `src/config/` contains only hand-written config.
- `scripts/`: sync entry points (`sync-feishu.mjs`, `sync-neodb.mjs`), the Feishu
  client under `scripts/feishu/`, verifiers under `scripts/verify/`, archived
  one-offs under `scripts/archive/`, and shared test helpers under `scripts/lib/`.
- `src/content.config.ts`: the authoritative writing schema.
- `src/layouts/`: page composition; layouts must not contain article-slug special cases.
- `src/components/`: reusable Astro UI. Article decorations live under `components/effects/`.
- `src/features/travel-map/`: map domain, rendering controllers, and motion policy.
- `src/scripts/`: browser composition roots. They assemble feature modules but do not own domain logic.
- `scripts/verify/`: executable repository, content, and runtime contracts, registered in `scripts/verify.mjs`.

## Homepage

`src/config/site.ts` exposes `home.category` for the homepage "Latest writing" list. It defaults to `"Tech"`; set it to `null` to show every category. The topic index and the "All writing" link remain unfiltered.

## Article presentation

Article decoration is declared in frontmatter as a list of effect names and
validated by the content schema:

```yaml
effects: [snow, lushan]
```

`src/config/effects.ts` is the single table (name → layer) that the schema and the
renderer read, and `components/effects/registry.ts` maps names to components. The
two layers are `ambient` (page-level atmosphere, rendered before `<article>`) and
`backdrop` (inside the article visual boundary, behind the text). A new effect
means a row in the table, a component in the registry, documentation, and a
runtime assertion in `scripts/verify/verify-visual-effects.mjs`.

## Travel map

`src/scripts/travel-map.ts` is the composition root. It creates the Leaflet map and connects these modules:

- `coordinates.ts`: coordinate lookup and injection.
- `layers.js`: GeoJSON loading and city/province/world layers.
- `markers.js`: marker grouping and popup rendering.
- `timeline.js`: timeline rendering and map/list selection synchronization.
- `journey-controller.js`: journey state machine and playback.
- `motion.ts`: the single reduced-motion policy.
- `dom.ts`: required-DOM assertions.

Feature state belongs inside controller factories. New module-level mutable state is reserved for the composition root and must have explicit lifecycle cleanup.

## Styling

Global layout, color, and spacing values are defined in `src/styles/tokens.css`. Components may define local custom properties for implementation details, but shared colors and layout widths must resolve from global tokens.

The map currently has one ordered stylesheet, `src/styles/map.css`, because its responsive and Leaflet overrides are tightly coupled. New rules should be added to the relevant documented section and must not use `transition: all`.
