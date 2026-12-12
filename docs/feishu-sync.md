# Feishu wiki sync

Articles can be written in the Feishu knowledge base **Blog** and synced into
`src/content/writing/`. The sync is **one-way**: Feishu is the source of truth and
the repository is its build artifact. Nothing is ever written back to Feishu.

## Pipeline

1. `.github/workflows/feishu-sync.yml` runs at 00:00 Asia/Shanghai or on demand.
2. `scripts/sync-feishu.mjs` reads the wiki node tree with the app identity,
   fetches changed pages as Markdown through the synchronous `docs_ai` fetch
   endpoint, downloads their images, and writes
   `src/content/writing/<slug>/index.md` plus `src/content/writing/<slug>/assets/`.
3. `pnpm verify:fast` and `pnpm build` must pass before the bot commits.
4. The commit triggers the regular Cloudflare Pages Git deployment.

`feishu-sync.json` is the committed manifest: it stores each document's edit
timestamp, slug, path, and content hash, which is what makes the sync incremental
and lets it detect manual edits.

## Writing in Feishu

Everything lives under the 「文章」 page of the Blog wiki. Pages with children act
as folders and are never published; only leaf pages become articles.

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

Category comes from the parent pages (`Tech` → `category: Tech`,
`Tech/Backend` → `subcategories: [Backend]`). Pages directly under 「文章」 have
no category, so they must declare one in the metadata block.

### Metadata block

Metadata is an ordinary code block at the very top of the page. Feishu never
reformats code blocks, so it survives export verbatim and is stripped from the
article body. Insert a code block (language `yaml`) before the body:

````text
```yaml
slug: my-post
tags: [Code, Database]
draft: false
```
````

| Key                                                           | Meaning                                             | Default                          |
| ------------------------------------------------------------- | --------------------------------------------------- | -------------------------------- |
| `slug`                                                        | Article URL and directory name (`/writing/<slug>/`) | `feishu-<document token>`        |
| `tags`                                                        | Flat tags                                           | none                             |
| `draft`                                                       | Keep in the repo but hide from the site             | `false`                          |
| `description`                                                 | Listing summary                                     | first 160 characters of the body |
| `category` / `subcategories`                                  | Override the folder-derived category                | folder                           |
| `publishedAt` / `updatedAt`                                   | Override document timestamps                        | document create/edit time        |
| `toc`, `imageCaptions`, `order`, `legacyUrls`, `presentation` | Same meaning as in `docs/content-model.md`          | site defaults                    |

The whole block is optional. Without it an article still publishes with a
token-based slug and no tags.

### Images

Images inserted into a Feishu page are downloaded into the article's `assets/`
directory and rewritten to `./assets/<token>.<ext>`, so Astro's image pipeline
still optimizes them. Two limits apply:

- a single image must stay under **3 MiB** (compress before publishing);
- deleting an image or a page removes the file on the next sync.

### Pages that are never published

- pages that have child pages (they act as folders);
- pages with an empty body (empty category pages, blank drafts);
- titles listed in `scripts/feishu/paths.json` → `ignoreTitles`.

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
scopes. Page content is readable through that membership; no asynchronous
export task or export permission is involved.

## Safety valves

| Variable               | Effect                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------ |
| `FEISHU_ALLOW_EMPTY=1` | Allow a sync that returns zero documents to delete everything (otherwise it aborts). |
| `FEISHU_ALLOW_DRIFT=1` | Overwrite a synced article that was edited by hand in the repository.                |

Manual edits are detected with the content hash in `feishu-sync.json`. Without
`FEISHU_ALLOW_DRIFT`, a drifted article fails the run instead of being silently
overwritten.

## Stopping or rolling back

Disable the workflow in the Actions tab (or revert its commit). The repository
then behaves like a normal Astro site: synced articles are ordinary Markdown files
that can be edited, moved, or deleted by hand, and the site keeps building.

To take a single article out of Feishu's control permanently:

1. move or delete the page in Feishu, or add its title to `ignoreTitles`;
2. run the sync once so the managed copy is removed or skipped;
3. keep the Markdown you want by copying it to a normal article and deleting the
   generated `feishu:` front matter key.

Re-enabling the workflow later re-syncs everything that is still inside
「文章」; hand edits made while it was off will be reported as drift.

## Troubleshooting

- **`403` while downloading media** — grant the app download permission on the
  knowledge base, or make the app a space member again.
- **分类报错** — move the page under `Tech` / `Human` / `Life` or declare
  `category` in the metadata block.
- **slug 冲突** — two documents resolved to the same slug, or a handwritten
  article owns that directory; set a distinct `slug` in the metadata block.
- **front matter 被手改** — see `FEISHU_ALLOW_DRIFT` above.
