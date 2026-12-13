import fs from 'node:fs/promises';
import path from 'node:path';
import matter from 'gray-matter';
import {
	formatShanghaiDate,
	toIso,
	imageExtension,
	imageTokens,
	isPlaceholderBody,
	localSlug,
	rewriteFeishuImages,
	rewriteImageAlts,
	rewriteWhiteboards,
	shortenImageAlt,
	resolveSlug,
	stripTitleLine,
	takeMetadataBlock,
	unwrapHtmlBlocks,
	whiteboardTokens,
} from '../feishu/lib.mjs';
import { parseArticle, renderDocPage, renderSiteConfig } from '../feishu/render.mjs';
import { resolveSource } from '../feishu/source.mjs';

const root = path.resolve('.');
const failures = [];
const fail = (message) => failures.push(message);
const expect = (condition, message) => {
	if (!condition) fail(message);
};

const syncConfig = JSON.parse(await fs.readFile(path.resolve('scripts/feishu/config.json'), 'utf8'));
expect(Array.isArray(syncConfig.ignoreTitles), 'scripts/feishu/config.json 缺少 ignoreTitles 数组。');

// --- taxonomy is generated from the wiki tree --------------------------------
const { categories: generatedCategories } = await import('../../src/generated/taxonomy.js');
expect(
	Array.isArray(generatedCategories) && generatedCategories.length > 0,
	'src/generated/taxonomy.js 没有分类。',
);
for (const category of generatedCategories) {
	expect(typeof category.name === 'string' && category.name.trim().length > 0, 'taxonomy 分类名不能为空。');
	expect(
		Array.isArray(category.subcategories),
		`taxonomy 分类 "${category.name}" 的 subcategories 不是数组。`,
	);
	const unique = new Set(category.subcategories);
	expect(unique.size === category.subcategories.length, `taxonomy 分类 "${category.name}" 有重复子分类。`);
}
const taxonomyDataSource = await fs.readFile(path.resolve('src/config/taxonomy-data.js'), 'utf8');
expect(
	taxonomyDataSource.includes('../generated/taxonomy.js'),
	'taxonomy-data.js 没有从 src/generated/taxonomy.js 读取分类。',
);

// --- slug resolution ---------------------------------------------------------
expect(resolveSlug({ slug: 'My_Post' }, 'Tk123') === 'my-post', 'slug 归一化失败：My_Post 应为 my-post。');
expect(resolveSlug({}, 'AbCdEf') === 'feishu-abcdef', '缺省 slug 应回退为 feishu-<token>。');
expect(resolveSlug({ urlname: 'Legacy Name' }, 'Tk123') === 'legacy-name', 'urlname 别名未生效。');

// --- timestamps --------------------------------------------------------------
expect(
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/.test(formatShanghaiDate('1797091945')),
	'formatShanghaiDate 未输出 +08:00 ISO 时间。',
);
expect(toIso('2026-12-13', 't') === '2026-12-13T00:00:00+08:00', 'toIso 不支持 2026-12-13。');
expect(toIso('2026-12-13 09:30', 't') === '2026-12-13T09:30:00+08:00', 'toIso 不支持 2026-12-13 09:30。');
expect(toIso('2026/12/13', 't') === '2026-12-13T00:00:00+08:00', 'toIso 不支持 2026/12/13。');
expect(toIso('2026年12月13日', 't') === '2026-12-13T00:00:00+08:00', 'toIso 不支持中文日期。');
expect(toIso('2024-11-09T07:51:53Z', 't') === '2024-11-09T15:51:53+08:00', 'ISO 时间应统一规范成北京时间。');
expect(
	toIso('2024-11-09T07:51:53.000Z', 't') === '2024-11-09T15:51:53+08:00',
	'带毫秒的 ISO 时间应去掉毫秒。',
);
let invalidTime = false;
try {
	toIso('2026-02-30', 't');
} catch {
	invalidTime = true;
}
expect(invalidTime, 'toIso 应拒绝 2026-02-30。');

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
const article = parseArticle({ markdown: exported, node, ancestors: ['Life'], syncConfig });
expect(!article.skip, '带正文的文档被误判为跳过。');
expect(article.slug === 'spike-post', 'parseArticle 未使用 yaml 代码块里的 slug。');
expect(article.data.category === 'Life', 'parseArticle 未从父页面推断分类。');
expect(Array.isArray(article.data.tags) && article.data.tags[0] === 'Code', 'parseArticle 未带出 tags。');
expect(!('feishu' in article.data), '生成的 front matter 不应包含 feishu 标记。');
expect(
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/.test(article.data.publishedAt),
	'parseArticle 的 publishedAt 不是 +08:00 ISO。',
);

const misplacedMetadata =
	'<title>元数据放错位置</title>\n\n正文。\n\n```yaml\nslug: misplaced\ncategory: Tech\n```\n';
let misplacedRejected = false;
try {
	parseArticle({
		markdown: misplacedMetadata,
		node: { ...node, title: '元数据放错位置' },
		ancestors: ['Tech'],
		syncConfig,
	});
} catch {
	misplacedRejected = true;
}
expect(misplacedRejected, '正文里的元数据块应当报错，而不是当正文发布。');

const blankArticle = parseArticle({
	markdown: '<title>空页面</title>\n\n',
	node: { ...node, title: '空页面' },
	ancestors: ['Life'],
	syncConfig,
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
	syncConfig,
});
expect(placeholderArticle.skip === true, '只有标题的页面没有被判为跳过。');

let missingCategory = false;
try {
	parseArticle({
		markdown: '<title>无分类</title>\n\n正文。\n',
		node: { ...node, title: '无分类' },
		ancestors: [],
		syncConfig,
	});
} catch {
	missingCategory = true;
}
expect(missingCategory, '根节点下没有分类的文档应当报错。');

const htmlFence = '```html\n<iframe src="/slides/x"></iframe>\n```\n';
expect(unwrapHtmlBlocks(htmlFence).includes('<iframe src="/slides/x"></iframe>'), 'html 代码块没有被展开。');
expect(!unwrapHtmlBlocks(htmlFence).includes('```html'), 'html 代码块围栏没有被移除。');
expect(unwrapHtmlBlocks('```js\nconst a = 1;\n```\n').includes('```js'), '普通代码块不应被改写。');
const longFence = '````html\n<div>\n```\n</div>\n````\n';
expect(unwrapHtmlBlocks(longFence).includes('```'), '四反引号围栏的 html 代码块没有被展开。');
expect(!unwrapHtmlBlocks(longFence).includes('````html'), '四反引号围栏没有被移除。');
expect(unwrapHtmlBlocks('```eka-raw\n<div></div>\n```\n').includes('```eka-raw'), 'eka-raw 不再是特殊标记。');

expect(imageTokens('let mut stack = vec![(0, 0)];').size === 0, 'Rust 的 vec![...] 不应被识别成图片。');
const longAlt = [
	'![这张图片展示了把 M-Expression 转换为 S-Expression 的规则 [a] b]（很长）](https://feishu.cn/file/TokA1.png)',
	'![短图注](https://feishu.cn/file/TokA2.png)',
].join('\n');
const rewrittenAlt = rewriteImageAlts(longAlt);
expect(rewrittenAlt.includes('TokA1.png'), '超长/带括号的图片 alt 不应导致图片引用丢失。');
expect(!rewrittenAlt.includes('[a] b]'), '图片 alt 里的方括号应被清理。');
expect(shortenImageAlt('a'.repeat(100)).endsWith('…'), '超长 alt 应被截断。');
expect(shortenImageAlt('短图注') === '短图注', '短 alt 不应被改写。');

const whiteboardBody = '前文\n\n<whiteboard token="J6w1wRPsVhW9bdbY9bec4WS3nse"></whiteboard>\n\n后文\n';
expect(whiteboardTokens(whiteboardBody).size === 1, '未识别画板 token。');
expect(
	rewriteWhiteboards(
		whiteboardBody,
		new Map([['J6w1wRPsVhW9bdbY9bec4WS3nse', './assets/whiteboard-x.png']]),
	).includes('![画板](./assets/whiteboard-x.png)'),
	'画板标签没有被改写成图片。',
);

const docPage = renderDocPage({
	markdown: '<title>Eka</title>\n\n# Eka\n\n第一行  \n第二行\n',
	title: 'Eka',
});
expect(docPage === '# Eka\n\n第一行\n第二行\n', '文档页标题/尾随空格处理错误。');
const mismatchedTitle = renderDocPage({ markdown: '# 其他标题\n\n正文\n', title: 'Eka' });
expect(mismatchedTitle.startsWith('# Eka\n\n# 其他标题'), '文档页标题不匹配时不应吞掉正文标题。');
const bodyOnly = renderDocPage({ markdown: '# 关于\n\n正文\n', title: '关于', includeTitle: false });
expect(bodyOnly === '正文\n', 'heading:false 时文档页应只输出正文。');

const siteConfig = renderSiteConfig('```yaml\ntitle: Eka\nfullTitle: Eka\ndescription: 江雨霏霏\n```\n');
expect(siteConfig.includes("description: '江雨霏霏'"), '站点信息没有正确解析 description。');
expect(siteConfig.startsWith('// Generated by scripts/sync-feishu.mjs'), '站点信息应生成带说明的模块。');
const aboutDoc = renderDocPage({
	markdown: '```yaml\ndescription: 简介\n```\n\n正文\n',
	title: '关于',
	yaml: true,
	includeTitle: false,
});
expect(aboutDoc.startsWith("---\ndescription: '简介'\n---"), '文档页 yaml 未转成 front matter。');
expect(!aboutDoc.includes('description: 简介\n```'), '文档页 yaml 代码块应被移除。');
let siteConfigRejected = false;
try {
	renderSiteConfig('```yaml\ndescription: 只有描述\n```\n');
} catch {
	siteConfigRejected = true;
}
expect(siteConfigRejected, '站点信息缺少字段时应报错。');

const rendered = matter(matter.stringify('正文。\n', article.data));
expect(rendered.data.category === 'Life', 'gray-matter 往返后 front matter 丢失字段。');

// --- local slug parity with src/lib/content.ts --------------------------------
expect(localSlug('mysql-notes/index.md') === 'mysql-notes', 'localSlug 未剥离 /index。');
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
