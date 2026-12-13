# Feishu wiki sync

Articles are written in the Feishu knowledge base **Blog** and mirrored into
`src/content/writing/`. The repository copy is plain Markdown: no source markers,
no state files, no Feishu-specific front matter. If the sync is switched off, the
directory keeps working as an ordinary hand-maintained Astro blog.

## Wiki layout

```text
Blog (wiki space)
├── 首页                    space home
├── 文章/                    every published article (sync zone)
├── 站点管理/                site pages, all synced (sync zone)
│   ├── 站点信息             title / fullTitle / description → src/generated/site.js
│   ├── About（关于）         About prose + meta description → src/content/pages/about.md
│   └── Eka                  README → README.md
├── 参考文档/                never synced (reference zone)
│   ├── 文章模板（写作示例）   copy-paste metadata template
│   └── 博客系统架构           this document's long form
└── 草稿箱/                  never synced (draft zone)
```

The space is split by sync behaviour:

- **sync zone**: 「文章」 is traversed as articles; the pages under 「站点管理」 are
  mapped by `scripts/feishu/config.json`. Everything here must be either an
  article or an explicitly mapped page.
- **reference zone**: 「参考文档」 and 「草稿箱」 are ignored by the sync. Keep
  templates, architecture notes and unfinished drafts there, so 「站点管理」 can
  stay "everything here is mirrored".

`draft: true` inside an article is a temporary "publish nothing" switch, not a
place for unfinished work — those belong in 「草稿箱」.

## Model

`src/content/writing/**` is treated as a mirror of the wiki. One pass of
`scripts/sync-feishu.mjs`:

1. lists the wiki node tree under 「文章」 with the app identity;
2. fetches every leaf page as Markdown (full fetch, no incremental cache);
3. writes `<slug>/index.md` plus `<slug>/assets/` only when the content differs;
4. removes articles that no longer exist in Feishu (`mirror` mode only);
5. validates category, dates, image references and the 3 MiB image budget.

`git diff` is the change detector: unchanged articles are never rewritten, so a
run with no Feishu edits produces no commit.

### What can be authored in Feishu

| Surface                                         | Authoring                     | Notes                                                                                                  |
| ----------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------ |
| Articles                                        | Feishu 「文章」 subtree       | body, images, whiteboards, callouts, Mermaid, per-article metadata                                     |
| Categories / subcategories                      | Feishu page tree              | first-level pages of 「文章」; generated into `src/generated/taxonomy.js`                              |
| `README.md`                                     | Feishu page 「Eka」           | via `config.json` → `pages`; the page title becomes the H1                                             |
| Site title / description (the poem)             | Feishu page 「站点信息」      | `config.json` → `site`; one yaml block (`title`, `fullTitle`, `description`) → `src/generated/site.js` |
| About prose                                     | Feishu page 「About（关于）」 | `pages` entry with `heading: false` → `src/content/pages/about.md`; the About layout stays code        |
| Other repository Markdown                       | Feishu                        | add a `pages` entry (`title`, `nodeToken`, `target`)                                                   |
| Site title / description, nav, layouts, effects | Repository code               | coupled to components, not mirrored                                                                    |
| Media shelf                                     | NeoDB                         | `pnpm sync:neodb`                                                                                      |
| Map, resume, slides                             | Repository / build            | GeoJSON, Typst, static assets                                                                          |

If wording currently lives inside an Astro component but should be editable in
Feishu, extract it into a synced Markdown file first and let the component render
that file; never keep the same copy in both places.

### Modes

| `FEISHU_SYNC_MODE` | Behaviour                                       | Used for                           |
| ------------------ | ----------------------------------------------- | ---------------------------------- |
| `import` (default) | only creates and updates, never deletes         | first migration, local experiments |
| `mirror`           | also deletes articles that Feishu no longer has | steady state                       |

Set `FEISHU_SYNC_MODE=mirror` in the workflow once every article lives in Feishu.

## Writing in Feishu

Only pages under the 「文章」 page are considered. Pages with children act as
folders and are never published; only leaf pages become articles.

```text
Blog
└── 文章
    ├── Tech          ← category page (never published)
    │   ├── Backend   ← subcategory page (never published)
    │   │   └── 我的文章
    │   └── 直接放在 Tech 下的文章
    └── Life
        └── Journal
            └── 骑行日记
```

### Taxonomy is the page tree

The first-level pages under 「文章」 **are** the categories, and a second-level page
with children is a subcategory:

```text
文章
├── Tech                 ← category
│   ├── Backend          ← subcategory (has articles)
│   └── 我的文章          ← article (category Tech)
└── Life
    └── Journal
        └── 骑行日记       ← article (category Life, subcategory Journal)
```

`scripts/sync-feishu.mjs` regenerates `src/generated/taxonomy.js` from that
tree on every run, so adding a page in Feishu adds a category without editing the
repository. Notes:

- a category or subcategory shows up once it contains at least one article;
- renaming a page renames the category (and its `/categories/<slug>/` URL);
- articles directly under 「文章」 have no category and the run fails until they are
  moved into a category page;
- nesting deeper than 「文章/分类/子分类/文章」 is rejected.

### Metadata block

The block must be the **first** content of the document (after the title) and its
code block language must be `yaml`; a yaml code block that looks like metadata but
appears later in the body is rejected by the sync instead of being published as
text.

Metadata is an ordinary `yaml` code block at the very top of the page. Feishu
never reformats code blocks, so it survives export verbatim and is stripped from
the article body:

````text
```yaml
slug: my-post
tags: [Code, Database]
draft: false
```
````

| Key                                                    | Meaning                                             | Default                          |
| ------------------------------------------------------ | --------------------------------------------------- | -------------------------------- |
| `slug`                                                 | Article URL and directory name (`/writing/<slug>/`) | `feishu-<document token>`        |
| `tags`                                                 | Flat tags                                           | none                             |
| `draft`                                                | Keep in the repo but hide from the site             | `false`                          |
| `description`                                          | Listing summary                                     | first 160 characters of the body |
| `category` / `subcategories`                           | Override the folder-derived category                | folder                           |
| `publishedAt` / `updatedAt`                            | Override document timestamps                        | document create/edit time        |
| `order`, `neodbIds`, `imageCaptions`, `toc`, `effects` | Same meaning as in `docs/content-model.md`          | site defaults                    |

The whole block is optional. Without it an article still publishes with a
token-based slug and no tags.

### HTML embeds

Feishu cannot render arbitrary HTML, so site-only markup lives in an **`html`
code block**: the sync removes the fence and keeps the HTML, and the site renders
it.

````text
```html
<iframe src="/slides/number_intuition/index.html" width="100%" height="700px"></iframe>
```
````

Every code block keeps its language: a `js` block stays a code block. Because an
`html` block is always unwrapped, HTML _source_ cannot be shown as code inside an
article.

### Whiteboards and other Feishu-only blocks

A whiteboard has no Markdown representation, so the sync snapshots it: the
`<whiteboard token="…">` export is replaced with `![画板](./assets/whiteboard-<token>.png)`
(a static image, not interactive). The board API only returns a JPEG of the whole
canvas, so the sync trims the empty margins, pads the result and stores a PNG;
the snapshot is cached by whiteboard token. This needs the app scope
`board:whiteboard:node:read`.

Whiteboards fed from Mermaid export as a ```mermaid code block instead of a board
token, so they stay code blocks on the blog (there is no Mermaid renderer).

Two more Feishu blocks are rendered by the site through a rehype transform
(`src/lib/feishu-blocks.js`): a callout becomes an `aside.callout` with its emoji,
and a two-column grid becomes a flex row (stacked on narrow screens). Mermaid code
blocks — what a Mermaid-backed whiteboard exports as — are rendered in the browser
by `src/scripts/mermaid.ts`, which loads the mermaid bundle only on pages that
contain such a block.

Font colours, font sizes, text highlights and cell backgrounds are lost: those
pages should use an html code block or an image when the appearance matters.

### Images

Feishu may attach generated descriptions as image captions; the sync keeps them as
alt text but truncates to 60 characters (and strips brackets) so articles and
`imageCaptions` stay readable. Images are matched only at the start of a line, so
code like Rust `vec![...]` is never mistaken for an image.

Images are downloaded into `<slug>/assets/` and rewritten to
`./assets/<token>.<ext>`, so Astro's image pipeline still optimizes them.

- a single image must stay under **3 MiB** (the sync fails before committing);
- deleting an image or a page removes the file on the next sync.

### Pages that are never published

- pages that have child pages (they act as folders);
- pages whose body is empty or only headings (category pages, empty drafts);
- titles listed in `scripts/feishu/config.json` → `ignoreTitles`.

## Local runs

Create `.elog.env` in the repository root (it is gitignored):

```dotenv
FEISHU_APP_ID=
FEISHU_APP_SECRET=
FEISHU_WIKI_ID=
FEISHU_WIKI_SCOPE_TOKEN=
```

Then run:

```sh
pnpm sync:feishu
pnpm verify:fast
pnpm build
```

The app must be a member of the knowledge base and needs the
`wiki:wiki:readonly` (node tree) and `drive:drive:readonly` (image download)
scopes. Page content is readable through that membership; no asynchronous export
task or export permission is involved.

## Safety rails

| Variable                  | Effect                                                                  |
| ------------------------- | ----------------------------------------------------------------------- |
| `FEISHU_SYNC_MODE=mirror` | enable deletion of articles that Feishu no longer has                   |
| `FEISHU_ALLOW_EMPTY=1`    | allow a run that returns zero documents to empty the directory          |
| `FEISHU_ALLOW_SHRINK=1`   | allow removing more than 25% (and more than 10) of the articles at once |
| `FEISHU_ALLOW_DRIFT=1`    | overwrite or delete a file that has uncommitted local edits             |

Hand-edit protection is git-based: a run refuses to overwrite or delete a file
that is modified in the working tree. Committed changes are treated as part of the
repository and will be replaced by the next mirror run, so do not hand-edit a
mirrored article and expect it to survive.

## Repository pages (README and friends)

Not every repository document is an article. `scripts/feishu/config.json` maps
specific wiki pages to repository files:

```json
{
	"ignoreTitles": [],
	"site": { "nodeToken": "…", "target": "src/generated/site.js" },
	"pages": [
		{ "title": "Eka", "nodeToken": "…", "target": "README.md" },
		{ "title": "About（关于）", "nodeToken": "…", "target": "src/content/pages/about.md", "heading": false }
	]
}
```

For each page entry the sync reads the page, uses its title as the H1 (set
`"heading": false` to write the body only, as the About page does), strips
Feishu's hard-wrap trailing spaces and `\~` escapes, formats the result with the
repository's Prettier config, and writes it to `target` only when it changed.

`site` is a special page whose body must be a single yaml code block with
`title`, `fullTitle` and `description`; it renders `src/generated/site.js`,
which `src/config/site.ts` imports. The poem under the home page title lives there.

Pages must be docx nodes outside 「文章」 (they live at the wiki root) and
`target` must stay inside the repository. Nothing is deleted if a page is
missing; the run fails instead.

`README.md` is therefore edited in the wiki page 「Eka」, not in the repository.

## Automation

`.github/workflows/feishu-sync.yml` runs daily and on demand. Each run does:
sync → `pnpm format:check` → `pnpm build` → `pnpm verify:fast` →
`pnpm verify:runtime` → commit. The browser pass is part of the workflow because
bot commits do not trigger CI, so this is the only place runtime checks run on
synced content.

## Migrating existing articles into Feishu

`scripts/archive/import-articles.mjs` (archived, one-off) imported the repository articles into the wiki.
It keeps `FEISHU_SYNC_MODE=import` semantics (nothing is deleted) and records the
documents it created in `.feishu-import.json` (gitignored) so a re-run is
idempotent.

```sh
node scripts/archive/import-articles.mjs --dry-run       # plan only
node scripts/archive/import-articles.mjs --only mysql-notes
node scripts/archive/import-articles.mjs                 # everything left
```

Two details matter:

- **Images**: Feishu's Markdown import silently drops some external images, so the
  importer replaces every standalone image with a placeholder paragraph, then
  uploads each image through DocxXML (`<img path="…"/>`) and replaces the
  placeholder block. Every document is verified afterwards (image count must
  match), and the bytes round-trip unchanged.
- **Raw HTML**: contiguous HTML blocks (including multi-line tags) are
  automatically wrapped in `html` code blocks so custom embeds survive (see above).

After the import finishes:

1. `pnpm sync:feishu` rewrites every article to the canonical `<slug>/index.md`
   path with Feishu image tokens in `<slug>/assets/`;
2. `FEISHU_SYNC_MODE=mirror FEISHU_ALLOW_SHRINK=1 pnpm sync:feishu` removes the
   legacy paths (for example the old flat `algorithm/<slug>.md` files);
3. verify `pnpm verify:fast && pnpm build`, then switch the workflow to
   `FEISHU_SYNC_MODE=mirror`.

## Stopping or rolling back

Disable the workflow in the Actions tab (or revert its commit). The repository
then behaves like a normal Astro site: every article is plain Markdown that can be
edited, moved, or deleted by hand, and the site keeps building.

Re-enabling the sync later treats the Feishu wiki as authoritative again: articles
that exist only in the repository are removed in `mirror` mode, and edited
articles are overwritten unless they are dirty in the working tree.

## Troubleshooting

- **`403` while downloading media** — the app lost its knowledge base membership
  or download permission.
- **分类报错** — move the page under `Tech` / `Human` / `Life`, or declare
  `category` in the metadata block.
- **slug 冲突** — two pages resolved to the same slug; set a distinct `slug`.
- **"工作区里有未提交的修改"** — commit or revert the file, or set
  `FEISHU_ALLOW_DRIFT=1` when you really want Feishu to win.
- **一次删除太多** — the shrink guard fired; review the diff and set
  `FEISHU_ALLOW_SHRINK=1` only after confirming.
