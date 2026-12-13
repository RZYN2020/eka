# Content model

All published content belongs to one `writing` collection. Category and tags are separate taxonomy dimensions.

## Category

Each article has one top-level category and zero or more subcategories:

```text
Tech
├── AI
├── System
├── Backend
├── Application
└── Algorithm

Human
├── Sociology
└── Economics

Life
├── Instinct
└── Journal
```

## Tags

Tags are flat and can connect articles across categories. The Tags index presents them in two groups:

- Topics: subject tags such as `LLM`, `Compiler`, or `Database`.
- Forms: `Book`, `Code`, `CheatSheet`, `Reflection`, `Summary`, `Interview`, `Knowledge`, and `Share`.

## Frontmatter

```yaml
title: ''
description: ''
publishedAt: 2026-01-01
updatedAt:
category: Tech
subcategories:
  - AI
tags:
  - LLM
order: 999
draft: false
toc: true
imageCaptions: false
neodbIds: []
effects: []
```

Only `title` and `category` are required. Dates accept human formats
(`2026-01-01`, `2026-01-01 09:30`, `2026/01/01`, `2026年1月1日`) and are stored as
`YYYY-MM-DDTHH:mm:ss+08:00` (Asia/Shanghai, no milliseconds). Dates are optional so continuously maintained and imported algorithm articles use the same model.
The table of contents appears automatically when an article has at least three level-two or level-three headings. Set `toc: false` to disable it for an individual article.

Set `imageCaptions: true` to show concise captions derived from an article's image alt text. Leave it disabled when the alt text is only decorative or is not suitable as a visible caption.

`neodbIds` links an article to public NeoDB shelf entries: the article footer
renders an「关联书影音」card for each id, and the Media page lists a
「阅读笔记」backlink on the matching card. Ids are the UUIDs in NeoDB item URLs
(`https://neodb.social/book/<uuid>`); ids outside the public shelf are skipped
with a build warning.

`effects` is optional and accepts only registered decorative effects (`snow`,
`lushan`). Each effect declares the layer it renders in (`ambient` or
`backdrop`); most articles should omit it. See `docs/visual-effects.md` before
adding a new value.
