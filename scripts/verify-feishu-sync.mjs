import fs from 'node:fs/promises';
import path from 'node:path';
import matter from 'gray-matter';
import { categories } from '../src/config/taxonomy-data.js';
import {
	formatShanghaiDate,
	imageExtension,
	imageTokens,
	isPlaceholderBody,
	localSlug,
	rewriteFeishuImages,
	resolveSlug,
	stripTitleLine,
	takeMetadataBlock,
	unwrapEkaRaw,
} from './feishu/lib.mjs';
import { parseArticle } from './feishu/render.mjs';
import { resolveSource } from './feishu/source.mjs';

const root = path.resolve('.');
const failures = [];
const fail = (message) => failures.push(message);
const expect = (condition, message) => {
	if (!condition) fail(message);
};

const pathsConfig = JSON.parse(await fs.readFile(path.resolve('scripts/feishu/paths.json'), 'utf8'));
const categoryMap = new Map(categories.map((category) => [category.name, new Set(category.subcategories)]));

// --- paths.json matches the content taxonomy ---------------------------------
for (const [key, entry] of Object.entries(pathsConfig.paths ?? {})) {
	const allowed = categoryMap.get(entry.category);
	if (!allowed) {
		fail(`scripts/feishu/paths.json 的 "${key}" 使用了未知分类 "${entry.category}"。`);
		continue;
	}
	for (const subcategory of entry.subcategories ?? []) {
		if (!allowed.has(subcategory)) {
			fail(`scripts/feishu/paths.json 的 "${key}" 使用了非法子分类 "${subcategory}"。`);
		}
	}
}

// --- slug resolution ---------------------------------------------------------
expect(resolveSlug({ slug: 'My_Post' }, 'Tk123') === 'my-post', 'slug 归一化失败：My_Post 应为 my-post。');
expect(resolveSlug({}, 'AbCdEf') === 'feishu-abcdef', '缺省 slug 应回退为 feishu-<token>。');
expect(resolveSlug({ urlname: 'Legacy Name' }, 'Tk123') === 'legacy-name', 'urlname 别名未生效。');

// --- timestamps --------------------------------------------------------------
expect(
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/.test(formatShanghaiDate('1797091945')),
	'formatShanghaiDate 未输出 +08:00 ISO 时间。',
);

// --- title line + metadata block --------------------------------------------
const exported = [
	'<title>飞书同步探针</title>',
	'',
	'```yaml',
	'slug: spike-post',
	'tags: [Code, Database]',
	'draft: false',
	'```',
	'',
	'# 探针标题',
	'',
	'正文。',
	'',
].join('\n');
expect(stripTitleLine(exported).startsWith('```yaml'), 'stripTitleLine 未剥离 <title> 行。');
const { metadata, body } = takeMetadataBlock(stripTitleLine(exported));
expect(metadata.slug === 'spike-post', 'yaml 代码块里的 slug 未被解析。');
expect(Array.isArray(metadata.tags) && metadata.tags.length === 2, 'yaml 代码块里的 tags 未被解析。');
expect(body.startsWith('# 探针标题'), '元数据块没有从正文中剥离。');

// --- images ------------------------------------------------------------------
const imageBody = '![图](https://feishu.cn/file/D4QebucfqoJ878xbJtqcvXpCngd)';
const tokens = imageTokens(imageBody);
expect(tokens.has('D4QebucfqoJ878xbJtqcvXpCngd'), 'imageTokens 未识别飞书图片地址。');
expect(
	rewriteFeishuImages(imageBody, new Map([['D4QebucfqoJ878xbJtqcvXpCngd', './assets/x.png']])).includes(
		'./assets/x.png',
	),
	'rewriteFeishuImages 未改写为本地相对路径。',
);
expect(rewriteFeishuImages(imageBody, new Map()).includes('feishu.cn/file/'), '未登记的图片不应被改写。');
expect(imageExtension('image/png; charset=binary', new Uint8Array()) === 'png', 'image/png 扩展名映射失败。');
expect(
	imageExtension('application/octet-stream', new Uint8Array([0x89, 0x50, 0x6e, 0x67])) === 'png',
	'PNG 魔数嗅探失败。',
);

// --- parseArticle ------------------------------------------------------------
const node = {
	obj_token: 'XiX1dtNxPoloNAxrhHzcFwHqnhc',
	title: '飞书同步探针',
	obj_create_time: '1797091945',
	obj_edit_time: '1797094448',
};
const article = parseArticle({ markdown: exported, node, ancestors: ['Life'], pathsConfig });
expect(!article.skip, '带正文的文档被误判为跳过。');
expect(article.slug === 'spike-post', 'parseArticle 未使用 yaml 代码块里的 slug。');
expect(article.data.category === 'Life', 'parseArticle 未从父页面推断分类。');
expect(Array.isArray(article.data.tags) && article.data.tags[0] === 'Code', 'parseArticle 未带出 tags。');
expect(!('feishu' in article.data), '生成的 front matter 不应包含 feishu 标记。');
expect(
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/.test(article.data.publishedAt),
	'parseArticle 的 publishedAt 不是 +08:00 ISO。',
);

const blankArticle = parseArticle({
	markdown: '<title>空页面</title>\n\n',
	node: { ...node, title: '空页面' },
	ancestors: ['Life'],
	pathsConfig,
});
expect(blankArticle.skip === true, '空正文页面没有被判为跳过。');

expect(isPlaceholderBody('# 分类页\n', '分类页'), '只有标题的占位页面应被判为占位。');
expect(!isPlaceholderBody('# 标题\n\n正文。\n', '标题'), '有正文的页面不应被判为占位。');
expect(
	!isPlaceholderBody('# 标题\n\n![](https://feishu.cn/file/x)\n', '标题'),
	'只有图片的页面不应被判为占位。',
);
const placeholderArticle = parseArticle({
	markdown: '<title>分类页</title>\n\n# 分类页\n',
	node: { ...node, title: '分类页' },
	ancestors: ['Tech'],
	pathsConfig,
});
expect(placeholderArticle.skip === true, '只有标题的页面没有被判为跳过。');

let missingCategory = false;
try {
	parseArticle({
		markdown: '<title>无分类</title>\n\n正文。\n',
		node: { ...node, title: '无分类' },
		ancestors: [],
		pathsConfig,
	});
} catch {
	missingCategory = true;
}
expect(missingCategory, '根节点下没有分类的文档应当报错。');

const rawWrapped = '正文\n\n```eka-raw\n<div class="gps-route-map"></div>\n```\n\n结尾\n';
expect(
	unwrapEkaRaw(rawWrapped).includes('<div class="gps-route-map"></div>'),
	'eka-raw 代码块没有被原样展开。',
);
expect(!unwrapEkaRaw(rawWrapped).includes('```eka-raw'), 'eka-raw 围栏没有被移除。');
expect(unwrapEkaRaw('```js\nconst a = 1;\n```\n').includes('```js'), '普通代码块不应被改写。');
const markerWrapped = '```text\neka-raw\n<iframe src="/slides/x"></iframe>\n```\n';
expect(
	unwrapEkaRaw(markerWrapped).includes('<iframe src="/slides/x"></iframe>'),
	'eka-raw 首行标记没有被展开。',
);
expect(!unwrapEkaRaw(markerWrapped).includes('```text'), 'eka-raw 首行标记的围栏没有被移除。');

const rendered = matter(matter.stringify('正文。\n', article.data));
expect(rendered.data.category === 'Life', 'gray-matter 往返后 front matter 丢失字段。');

// --- local slug parity with src/lib/content.ts --------------------------------
expect(localSlug('mysql-notes/index.md') === 'mysql-notes', 'localSlug 未剥离 /index。');
expect(
	localSlug('algorithm/leetcode-hot100-12.md') === 'leetcode-hot100-12',
	'localSlug 未剥离 algorithm/ 前缀。',
);
expect(localSlug('bailu/index.md') === 'bailu', 'localSlug 对普通目录式文章处理错误。');

// --- source resolution -------------------------------------------------------
const wikiSource = resolveSource({
	FEISHU_APP_ID: 'cli_x',
	FEISHU_APP_SECRET: 'secret',
	FEISHU_WIKI_ID: '7718451130858769406',
	FEISHU_WIKI_SCOPE_TOKEN: 'EJhbwXvp5iMi3Ckb0sLcWVL1npb',
});
expect(wikiSource.wikiId === '7718451130858769406', 'resolveSource 未读取 FEISHU_WIKI_ID。');
expect(wikiSource.scopeToken === 'EJhbwXvp5iMi3Ckb0sLcWVL1npb', 'resolveSource 未读取同步根 node token。');
let missingSecret = false;
try {
	resolveSource({ FEISHU_APP_ID: 'cli_x', FEISHU_APP_SECRET: 'secret' });
} catch {
	missingSecret = true;
}
expect(missingSecret, '缺少 FEISHU_WIKI_ID 时 resolveSource 应报错。');

// --- repository contracts ----------------------------------------------------
const packageJson = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
expect(
	packageJson.scripts?.['sync:feishu'] === 'node scripts/sync-feishu.mjs',
	'package.json 缺少 sync:feishu 脚本。',
);
expect(!packageJson.devDependencies?.['@elog/cli'], 'package.json 仍依赖 @elog/cli。');

const workflow = await fs
	.readFile(path.join(root, '.github/workflows/feishu-sync.yml'), 'utf8')
	.catch(() => '');
expect(workflow.includes("cron: '0 16 * * *'"), 'feishu-sync.yml 缺少北京时间 00:00 的 cron。');
expect(workflow.includes('workflow_dispatch'), 'feishu-sync.yml 缺少 workflow_dispatch。');
expect(workflow.includes('group: feishu-sync'), 'feishu-sync.yml 缺少 concurrency 锁。');
expect(workflow.includes('pnpm sync:feishu'), 'feishu-sync.yml 未运行 pnpm sync:feishu。');
expect(workflow.includes('secrets.FEISHU_APP_ID'), 'feishu-sync.yml 未注入 FEISHU_APP_ID。');
expect(workflow.includes('FEISHU_SYNC_MODE'), 'feishu-sync.yml 未声明同步模式。');
expect(workflow.includes('pnpm verify:fast'), 'feishu-sync.yml 缺少 verify:fast 门禁。');
expect(workflow.includes('pnpm build'), 'feishu-sync.yml 缺少 build 门禁。');
expect(
	workflow.indexOf('pnpm build') < workflow.indexOf('pnpm verify:fast'),
	'feishu-sync.yml 必须先 build 再 verify:fast（verify 依赖 dist 产物）。',
);

const gitignore = await fs.readFile(path.join(root, '.gitignore'), 'utf8');
expect(gitignore.includes('.elog.env'), '.gitignore 未忽略 .elog.env。');
const envExample = await fs.readFile(path.join(root, '.env.example'), 'utf8');
expect(envExample.includes('FEISHU_APP_ID'), '.env.example 未记录 FEISHU_APP_ID。');

if (failures.length) {
	console.error(`Feishu sync contract violations:\n${failures.join('\n')}`);
	process.exit(1);
}
console.log('Feishu wiki sync contracts are current.');
