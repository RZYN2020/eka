## Development

When starting the dev server, use background mode:

```
pnpm exec astro dev --background
```

Manage the background server with `astro dev stop`, `astro dev status`, and `astro dev logs`.

## Project map

- Read `docs/architecture.md` before structural work.
- Read `docs/visual-effects.md` before changing the reader, snowfall, or article backdrops.
- Read `docs/testing.md` to select the required verification scope.
- Article-specific visuals are content metadata; do not add slug checks to layouts.
- `src/scripts/travel-map.ts` is a composition root. Put map behavior in `src/features/travel-map/`.
- Synced content lives in `src/content/writing/`, `src/content/pages/` and `src/generated/`; everything else under `src/` is code. Verifiers live in `scripts/verify/` and are registered in `scripts/verify.mjs`.
- Preserve reduced-motion, mobile visibility, reading-column clearance, and article-boundary contracts.

Run `pnpm format`, `pnpm lint`, and `pnpm check` before the runtime verification required by the change.

## Feishu is the content source

Articles, the taxonomy tree and `README.md` are **mirrored from the Feishu wiki**;
the repository is an artifact for them. Everything else is normal code.

### Ownership

| Surface                                                                                                                           | Owned by             | Where                                                                             |
| --------------------------------------------------------------------------------------------------------------------------------- | -------------------- | --------------------------------------------------------------------------------- |
| Article body, title, images, whiteboards, per-article metadata (`slug`, `tags`, `order`, `draft`, `effects`, `neodbIds`, dates …) | Feishu               | wiki `Blog` → 「文章」 subtree                                                    |
| Categories / subcategories                                                                                                        | Feishu (page tree)   | 「文章」 first-level pages, generated into `src/generated/taxonomy.js`            |
| `README.md`                                                                                                                       | Feishu               | wiki page 「Eka」, mapped by `scripts/feishu/config.json` → `pages`               |
| Site `title` / `fullTitle` / description (the poem)                                                                               | Feishu               | wiki page 「站点信息」 → `src/generated/site.js` (`site` in config.json)          |
| About prose                                                                                                                       | Feishu               | wiki page 「About（关于）」 → `src/content/pages/about.md`; the layout stays code |
| Layout, components, effects, styles, nav, site URL, home category                                                                 | Code                 | `src/layouts`, `src/components`, `src/config/site.ts` …                           |
| Media shelf                                                                                                                       | NeoDB                | `src/data/neodb/shelf.json` (daily sync)                                          |
| Map, resume, slides, shared assets                                                                                                | Code / build         | `src/data/travel.js`, `public/`, `resume/`                                        |
| Templates, architecture notes, drafts                                                                                             | Feishu, never synced | wiki 「参考文档」 and 「草稿箱」                                                  |

Do **not** hand-edit `src/content/writing/`, `README.md` or
`src/generated/taxonomy.js`; the next sync overwrites them (or aborts when
the file has uncommitted local changes). Edit the Feishu page instead.

### How the sync works

- `pnpm sync:feishu` runs `scripts/sync-feishu.mjs` in mirror mode locally; the
  `Sync Feishu` workflow runs it daily at 00:00 Asia/Shanghai and on demand.
- Articles are fetched from the wiki 「文章」 subtree, parsed (title, optional
  `yaml` metadata block, HTML code blocks, whiteboards, images), materialised
  into `src/content/writing/<slug>/`, diffed, then written/deleted.
- `scripts/feishu/config.json` holds `ignoreTitles` and `pages` (wiki page →
  repository file, e.g. 「Eka」 → `README.md`). Add a `pages` entry when another
  repository document should be authored in Feishu.
- Safety rails: 0-article abort, bulk-deletion abort, git-dirty protection, slug
  uniqueness, metadata-block guard, image budget, sticky `updatedAt`.
- After syncing, the workflow runs `format:check`, `build`, `verify:fast` and
  `verify:runtime` before committing; bot commits do not trigger CI.

### Dual changes (Feishu + code)

Some changes need both sides, for example:

- wording plus a layout tweak: edit the Feishu page **and** the Astro code, run
  `pnpm sync:feishu`, then commit the content and code together;
- new per-article capability (new metadata field, new effect, new embed): add the
  schema/component in code, document it in `docs/`, and update the Feishu template
  page 「文章模板（写作示例）」;
- new synced document: create the wiki page outside 「文章」, add a `pages` entry,
  run the sync and commit the rendered file.

When in doubt: content and metadata go to Feishu, behaviour and rendering go to
code, and a single commit should contain both halves of a coupled change.

### Commands

```sh
FEISHU_SYNC_MODE=mirror pnpm sync:feishu   # needs .elog.env
gh workflow run feishu-sync.yml --repo RZYN2020/eka
```

Read `docs/feishu-sync.md` for the full contract (formats, compatibility
boundaries, troubleshooting).

## Documentation

Full documentation: https://docs.astro.build

Consult these guides before working on related tasks:

- [Adding pages, dynamic routes, or middleware](https://docs.astro.build/en/guides/routing/)
- [Working with Astro components](https://docs.astro.build/en/basics/astro-components/)
- [Using React, Vue, Svelte, or other framework components](https://docs.astro.build/en/guides/framework-components/)
- [Adding or managing content](https://docs.astro.build/en/guides/content-collections/)
- [Adding styles or using Tailwind](https://docs.astro.build/en/guides/styling/)
- [Supporting multiple languages](https://docs.astro.build/en/guides/internationalization/)
