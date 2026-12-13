# Eka

Eka 的个人内容出版网站。四个旧站被合并为一个 Astro 项目：

- `Writing`：全部文章
- `Categories`：父子两层的主要分类
- `Tags`：跨分类的主题与文章形态标签
- `About`：Media、人生足迹与中文简历入口
- `Media`：NeoDB 书影音记录
- `/map/`：人生足迹
- `/resume/resume.pdf`：Typst 生成的中文 PDF 简历

## Local development

Node.js 22+ and pnpm are required.

```sh
pnpm install
pnpm exec astro dev --background
```

Use `pnpm exec astro dev status`, `pnpm exec astro dev logs`, and `pnpm exec astro dev stop` to manage the background server.

文章、站点信息、About 正文和本 README 的唯一编辑源都是飞书知识库（见下文「飞书知识库同步」）；`src/content/writing/`、`src/content/pages/` 与 `src/generated/` 都是同步产物。如果停用同步，仓库仍然是一个普通的 Astro Markdown 博客，可以直接手写文章，只是需要自行维护分类与站点配置文件。历史站点迁移已经完成。

## 博客历史

| 时间                    | 站点                       | 说明                                                                                                             |
| ----------------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| 2021-03-06 ~ 2021-08-18 | Hexo + NexT                | 第一个博客，从零开始搭建                                                                                         |
| 2021-08-18 ~ 2023-04-21 | Hexo + Keep                | 更换主题，写作量显著增加                                                                                         |
| 2023-04-21 ~ 2024-11-01 | Hugo + Diary               | 从 Hexo 迁到 Hugo                                                                                                |
| 2024-11-01 ~ 2025-05-11 | Hugo + PaperMod            | 更换为 PaperMod 主题                                                                                             |
| 2025-05-11 ~ 2026-07-26 | Hugo + LoveIt              | 更换为 LoveIt 主题                                                                                               |
| 2026-07-26 ~ 2026-12-13 | **自建 Astro**             | 四个旧站合并为本仓库：Writing、Categories、Tags、About/Media、人生足迹与简历                                     |
| 2026-12-13 起           | **飞书知识库为唯一内容源** | 文章在飞书知识库 `Blog` 的「文章」下撰写，`scripts/sync-feishu.mjs` 单向镜像到本仓库，再由 Cloudflare Pages 发布 |

## 目录结构

飞书知识库按"是否同步"分区。

同步区（会进入仓库）：

- `文章/`：所有发布文章；`draft: true` 的文章会进仓库但站内隐藏
- `站点管理/`：站点信息、About、README，全部同步到仓库

非同步区（只留在飞书）：

- `参考文档/`：文章模板、系统架构说明
- `草稿箱/`：未完成或不想发布的文档

仓库：

- `src/content/writing/`：文章正文与图片（同步产物）
- `src/content/pages/`：页面正文，如 About（同步产物）
- `src/generated/`：`taxonomy.js`、`site.js`（同步产物，勿手改）
- `src/config/`：手写配置（站点结构、特效、重定向）
- `scripts/verify/`：内容、构建与浏览器校验脚本

## Validation

```sh
pnpm format:check
pnpm lint
pnpm check
pnpm build
pnpm verify
```

`pnpm verify` 已包含内容模型、内部链接、构建产物和真实浏览器地图验证；
`pnpm verify:fast` 只运行不依赖构建产物的快速检查，`pnpm verify:runtime`
只运行构建产物与浏览器检查，`pnpm check:map` 可用于只重跑地图验证。

项目结构、文章视觉效果和验证范围分别记录在 `docs/architecture.md`、`docs/visual-effects.md` 和 `docs/testing.md`。

仓库对文章图片和地图数据设有体积预算。GeoJSON 源文件更新后运行
`pnpm optimize:geojson` 再提交；一次性文案和样式调整以提交记录为准，
`docs/specs/` 只保留需要长期追溯的设计决策或复杂功能方案。

简历 PDF 已编译并提交为 `public/resume/resume.pdf`，由 Astro 构建复制为
`dist/resume/resume.pdf`；修改简历内容后运行 `pnpm resume:build` 重新生成并提交。

## NeoDB

复制 `.env.example` 为 `.env`，填入只读的 `NEODB_ACCESS_TOKEN`，然后同步公开书架：

```sh
pnpm sync:neodb
```

同步会读取所有分页和书架状态，但只把 NeoDB 中公开可见的条目写入
`src/data/neodb/shelf.json`。密钥不会进入该文件或最终网站。

GitHub Actions 会在每天北京时间 04:20 运行同一同步，并在数据变化时提交
`shelf.json`。仓库需要配置只读的 `NEODB_ACCESS_TOKEN` Actions secret；
提交会触发 Cloudflare Pages 的 Git 部署。

## 飞书知识库同步

文章也可以写在飞书知识库 `Blog` 的「文章」页面下，由
`scripts/sync-feishu.mjs` 单向同步到 `src/content/writing/`：飞书是唯一内容源，
仓库里的文章是产物，不会被写回飞书。

```sh
pnpm sync:feishu
```

写作约定（yaml 代码块元数据、目录即分类、图片本地化、3 MiB 预算）和回退方式
见 `docs/feishu-sync.md`。定时任务 `.github/workflows/feishu-sync.yml` 每天
北京时间 00:00 运行，提交后照常触发 Cloudflare Pages 部署；同步失败或仓库里的
同步文章被手改时会报错而不是覆盖。

本 README 本身也由飞书页面「Eka」同步而来：想改说明，请直接编辑这个页面；同步目标由 `scripts/feishu/config.json` 的 `pages` 配置决定。

## Terminal Easter egg

Cloudflare Pages Functions 会为终端客户端提供纯文本首页：

```sh
curl https://yongzhen.space
curl https://yongzhen.space/terminal
```

`curl`、`wget`、HTTPie 和 `xh` 访问首页时会收到由构建自动生成的 ASCII
名片和最新三篇文章。浏览器首页不受影响；`/terminal` 是不依赖 User-Agent
的显式入口。

在浏览器中按下 `F12` 也会打开同一张名片：页面短暂显示开发者提示，并在
开发者工具的 Console 中输出 ASCII 名片和最新文章。

## Cloudflare Pages

The content site remains static. A Pages middleware only routes terminal requests to
the generated `terminal.txt`; no database, secrets, or Astro Cloudflare adapter are
required.

Recommended Git deployment settings:

| Setting                | Value        |
| ---------------------- | ------------ |
| Production branch      | `main`       |
| Build command          | `pnpm build` |
| Build output directory | `dist`       |
| Node.js                | `22`         |

Use a feature branch for the first Cloudflare preview. Promote it to `main` only after visual and link validation.
