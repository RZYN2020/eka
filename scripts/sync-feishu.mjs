import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import { categories } from '../src/config/taxonomy-data.js';
import { createFeishuClient } from './feishu/api.mjs';
import { localSlug } from './feishu/lib.mjs';
import { materializeArticle, parseArticle } from './feishu/render.mjs';
import { loadLocalEnv, resolveSource } from './feishu/source.mjs';

const CONTENT_DIR = path.resolve('src/content/writing');
const CONTENT_RELATIVE = 'src/content/writing';
const PATHS_CONFIG_FILE = new URL('./feishu/paths.json', import.meta.url);
const ASSETS_DIR = 'assets';
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const FETCH_CONCURRENCY = 2;
const FETCH_DELAY_MS = 250;
const SHRINK_RATIO = 0.25;
const SHRINK_MIN = 10;
const IMAGE_REFERENCE_PATTERN = /!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;
const IMAGE_EXTENSIONS = new Set(['.avif', '.gif', '.jpeg', '.jpg', '.png', '.svg', '.webp']);
const CATEGORY_MAP = new Map(categories.map((category) => [category.name, new Set(category.subcategories)]));

/**
 * `import` only writes missing or changed articles and never deletes anything.
 * `mirror` additionally removes articles that no longer exist in Feishu, which is
 * the steady state once every article is written in Feishu.
 */
const MODE = (process.env.FEISHU_SYNC_MODE ?? 'import').toLowerCase();
const ALLOW_EMPTY = process.env.FEISHU_ALLOW_EMPTY === '1';
const ALLOW_SHRINK = process.env.FEISHU_ALLOW_SHRINK === '1';
const ALLOW_DRIFT = process.env.FEISHU_ALLOW_DRIFT === '1';

const toPosix = (value) => value.split(path.sep).join('/');

async function walk(directory) {
	const entries = await fs.readdir(directory, { withFileTypes: true });
	const files = [];
	for (const entry of entries) {
		const target = path.join(directory, entry.name);
		if (entry.isDirectory()) files.push(...(await walk(target)));
		else if (entry.isFile()) files.push(target);
	}
	return files;
}

async function mapLimit(items, limit, worker) {
	const results = new Array(items.length);
	let cursor = 0;
	const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
		while (cursor < items.length) {
			const index = cursor;
			cursor += 1;
			results[index] = await worker(items[index], index);
		}
	});
	await Promise.all(runners);
	return results;
}

function readDirtyPaths() {
	const result = spawnSync('git', ['status', '--porcelain', '--', CONTENT_RELATIVE], {
		encoding: 'utf8',
	});
	if (result.error || result.status !== 0) return new Set();
	const dirty = new Set();
	for (const line of result.stdout.split('\n')) {
		const target = line.slice(3).trim();
		if (!target) continue;
		// Renames are reported as "old -> new"; the new path is the live one.
		const live = target.includes(' -> ') ? target.split(' -> ').pop() : target;
		dirty.add(live.replace(/^"|"$/g, ''));
	}
	return dirty;
}

function isDirty(dirty, relativePath) {
	for (const entry of dirty) {
		if (entry === relativePath || entry.startsWith(`${relativePath}/`)) return true;
	}
	return false;
}

async function loadPathsConfig() {
	return JSON.parse(await fs.readFile(PATHS_CONFIG_FILE, 'utf8'));
}

/**
 * Every leaf docx page under the sync root becomes an article. Pages with children
 * act as folders and are never published.
 */
async function collectPosts(client, source) {
	const posts = [];
	async function walkNodes(parentNodeToken, ancestors) {
		const nodes = await client.listNodes(source.wikiId, parentNodeToken);
		for (const node of nodes) {
			const title = String(node.title ?? '').trim();
			const isContainer = node.has_child === true || node.has_child === 'true';
			const isDocx = node.obj_type === 'docx' || node.obj_type === 'doc';
			if (isDocx && !isContainer && node.node_type !== 'shortcut') {
				posts.push({ ...node, title, ancestors });
			}
			if (isContainer && node.node_token) {
				await walkNodes(node.node_token, [...ancestors, title]);
			}
		}
	}
	await walkNodes(source.scopeToken, []);
	return posts;
}

async function localArticles() {
	if (!existsSync(CONTENT_DIR)) return [];
	const files = (await walk(CONTENT_DIR)).filter((file) => file.endsWith('.md'));
	return files.map((file) => {
		const rel = toPosix(path.relative(CONTENT_DIR, file));
		return { file, relative: rel, slug: localSlug(rel) };
	});
}

function referencedAssets(body) {
	const names = new Set();
	for (const match of String(body).matchAll(IMAGE_REFERENCE_PATTERN)) {
		const target = match[1];
		if (/^[a-z]+:/i.test(target)) continue;
		const normalized = target.replace(/^\.\//, '');
		if (normalized.startsWith(`${ASSETS_DIR}/`)) {
			names.add(decodeURIComponent(normalized.slice(ASSETS_DIR.length + 1)));
			continue;
		}
		if (!normalized.includes('/')) names.add(decodeURIComponent(normalized));
	}
	return names;
}

async function pruneAssets(slug, body) {
	const assetsDir = path.join(CONTENT_DIR, slug, ASSETS_DIR);
	if (!existsSync(assetsDir)) return [];
	const references = referencedAssets(body);
	const removed = [];
	for (const entry of await fs.readdir(assetsDir, { withFileTypes: true })) {
		if (!entry.isFile() || references.has(entry.name)) continue;
		await fs.rm(path.join(assetsDir, entry.name), { force: true });
		removed.push(`${slug}/${ASSETS_DIR}/${entry.name}`);
	}
	if ((await fs.readdir(assetsDir)).length === 0) await fs.rmdir(assetsDir);
	return removed;
}

async function referencedBasenames() {
	const names = new Set();
	for (const file of (await walk(CONTENT_DIR)).filter((entry) => entry.endsWith('.md'))) {
		const text = await fs.readFile(file, 'utf8');
		for (const match of text.matchAll(IMAGE_REFERENCE_PATTERN)) {
			const target = match[1].split('?')[0];
			names.add(path.basename(decodeURIComponent(target)));
		}
	}
	return names;
}

/**
 * Remove images that no article references any more (a picture deleted in Feishu,
 * or a legacy image directory left behind by the import).
 */
async function pruneArticleImages(slug, referenced) {
	const directory = path.join(CONTENT_DIR, slug);
	if (!existsSync(directory)) return [];
	const removed = [];
	for (const file of await walk(directory)) {
		if (file.endsWith('.md')) continue;
		if (!IMAGE_EXTENSIONS.has(path.extname(file).toLowerCase())) continue;
		if (referenced.has(path.basename(file))) continue;
		await fs.rm(file, { force: true });
		removed.push(`${slug}/${toPosix(path.relative(directory, file))}`);
	}
	await removeEmptyDirectories(directory);
	return removed;
}

async function removeArticle(article, dirty, failures) {
	if (!ALLOW_DRIFT && isDirty(dirty, article.relative)) {
		failures.push(
			`${article.relative}：工作区里有未提交的修改，拒绝自动删除。` +
				'若要删除，请先提交或还原；确认要覆盖可设置 FEISHU_ALLOW_DRIFT=1。',
		);
		return false;
	}
	const directory = path.dirname(article.file);
	const isCanonicalFile = path.basename(article.file) === 'index.md' && directory !== CONTENT_DIR;
	if (!isCanonicalFile) {
		await fs.rm(article.file, { force: true });
		return true;
	}
	const entries = await fs.readdir(directory, { withFileTypes: true });
	const hasExtras = entries.some(
		(entry) =>
			!(entry.isFile() && entry.name === 'index.md') && !(entry.isDirectory() && entry.name === ASSETS_DIR),
	);
	if (hasExtras) {
		failures.push(`${article.relative}：目录里还有其它文件，未自动删除整篇。`);
		return false;
	}
	await fs.rm(directory, { recursive: true, force: true });
	return true;
}

async function removeEmptyDirectories(directory) {
	const entries = await fs.readdir(directory, { withFileTypes: true });
	for (const entry of entries) {
		if (!entry.isDirectory()) continue;
		const child = path.join(directory, entry.name);
		await removeEmptyDirectories(child);
		if ((await fs.readdir(child)).length === 0) await fs.rmdir(child);
	}
}

async function validateArticle(slug, parsed) {
	const failures = [];
	const data = parsed.data ?? {};
	if (!CATEGORY_MAP.has(data.category)) {
		failures.push(`「${data.title ?? slug}」的分类 "${data.category}" 不在 src/config/taxonomy-data.js 里。`);
	} else {
		for (const subcategory of data.subcategories ?? []) {
			if (!CATEGORY_MAP.get(data.category).has(subcategory)) {
				failures.push(
					`「${data.title ?? slug}」的子分类 "${subcategory}" 不是 "${data.category}" 的子分类。`,
				);
			}
		}
	}
	if (data.publishedAt !== undefined && Number.isNaN(new Date(data.publishedAt).getTime())) {
		failures.push(`「${data.title ?? slug}」的 publishedAt 不是合法日期。`);
	}

	const assetsDir = path.join(CONTENT_DIR, slug, ASSETS_DIR);
	for (const name of referencedAssets(parsed.content)) {
		if (!existsSync(path.join(assetsDir, name))) {
			failures.push(`「${data.title ?? slug}」正文引用的图片不存在：${ASSETS_DIR}/${name}`);
		}
	}
	if (existsSync(assetsDir)) {
		for (const entry of await fs.readdir(assetsDir, { withFileTypes: true })) {
			if (!entry.isFile()) continue;
			const { size } = await fs.stat(path.join(assetsDir, entry.name));
			if (size > MAX_IMAGE_BYTES) {
				failures.push(
					`「${data.title ?? slug}」的图片 ${entry.name} 为 ${(size / 1024 / 1024).toFixed(1)} MiB，` +
						'超过仓库 3 MiB 预算，请压缩后再发布。',
				);
			}
		}
	}
	return failures;
}

function preview(items, limit = 5) {
	if (!items.length) return '';
	const shown = items.slice(0, limit).join('、');
	return `（${shown}${items.length > limit ? `…共 ${items.length} 项` : ''}）`;
}

function printSummary(stats) {
	console.log('\n[feishu] 同步摘要');
	console.log(`  模式：${MODE}`);
	console.log(`  新增：${stats.created.length}${preview(stats.created)}`);
	console.log(`  更新：${stats.updated.length}${preview(stats.updated)}`);
	console.log(`  未变：${stats.unchanged.length} 篇`);
	console.log(`  跳过（不是文章）：${stats.skipped.length}${preview(stats.skipped)}`);
	console.log(`  删除：${stats.removed.length}${preview(stats.removed)}`);
	if (stats.pendingRemoval.length) {
		console.log(
			`  可删除（import 模式不执行）：${stats.pendingRemoval.length} 篇${preview(stats.pendingRemoval)}`,
		);
	}
	console.log(`  清理图片：${stats.prunedAssets.length} 张`);
}

async function main() {
	loadLocalEnv();
	const source = resolveSource();
	const pathsConfig = await loadPathsConfig();
	const client = await createFeishuClient(source);
	const posts = await collectPosts(client, source);
	const local = await localArticles();
	const dirty = readDirtyPaths();

	if (posts.length === 0 && local.length > 0 && !ALLOW_EMPTY) {
		throw new Error(
			`飞书返回 0 篇文档，但仓库里有 ${local.length} 篇文章。为避免误删，已中止。` +
				'若确实要清空，请设置 FEISHU_ALLOW_EMPTY=1 后重跑。',
		);
	}

	console.log(
		`[feishu] 知识库 ${source.wikiId}，同步根 ${source.scopeToken ?? '(根节点)'}，` +
			`远端 ${posts.length} 个页面，本地 ${local.length} 篇文章`,
	);

	const fetched = await mapLimit(posts, FETCH_CONCURRENCY, async (node) => {
		const markdown = await client.fetchMarkdown(node.obj_token);
		await new Promise((resolve) => setTimeout(resolve, FETCH_DELAY_MS));
		return { node, article: parseArticle({ markdown, node, ancestors: node.ancestors, pathsConfig }) };
	});

	const stats = {
		created: [],
		updated: [],
		unchanged: [],
		skipped: [],
		removed: [],
		pendingRemoval: [],
		prunedAssets: [],
	};
	const failures = [];
	const remoteSlugs = new Set();
	const slugOwners = new Map();

	for (const { node, article } of fetched) {
		if (article.skip) {
			stats.skipped.push(`${node.title}（${article.reasons.join('；')}）`);
			continue;
		}
		if (slugOwners.has(article.slug) && slugOwners.get(article.slug) !== node.obj_token) {
			failures.push(
				`${article.slug}：两篇飞书文档使用了同一个 slug（另一篇是 ${slugOwners.get(article.slug)}）。` +
					'请在 yaml 代码块里分别指定不同的 slug。',
			);
			continue;
		}
		slugOwners.set(article.slug, node.obj_token);
		remoteSlugs.add(article.slug);

		const directory = path.join(CONTENT_DIR, article.slug);
		const targetFile = path.join(directory, 'index.md');
		const targetRelative = `${article.slug}/index.md`;
		const materialized = await materializeArticle({
			article,
			directory,
			downloadMedia: client.downloadMedia,
		});

		if (existsSync(targetFile)) {
			const current = await fs.readFile(targetFile, 'utf8');
			if (current === materialized.content) {
				stats.unchanged.push(article.slug);
				continue;
			}
			if (!ALLOW_DRIFT && isDirty(dirty, targetRelative)) {
				failures.push(
					`${targetRelative}：工作区里有未提交的修改，拒绝覆盖。` +
						'若要保留手改，请先提交或移出托管；确认覆盖可设置 FEISHU_ALLOW_DRIFT=1。',
				);
				continue;
			}
			await fs.mkdir(directory, { recursive: true });
			await fs.writeFile(targetFile, materialized.content, 'utf8');
			stats.updated.push(article.slug);
			continue;
		}

		await fs.mkdir(directory, { recursive: true });
		await fs.writeFile(targetFile, materialized.content, 'utf8');
		stats.created.push(article.slug);
	}

	const orphanReasons = new Map();
	for (const entry of local) {
		if (!remoteSlugs.has(entry.slug)) {
			orphanReasons.set(entry.relative, '飞书里已不存在');
			continue;
		}
		if (entry.relative !== `${entry.slug}/index.md`) {
			orphanReasons.set(entry.relative, `非规范路径（应为 ${entry.slug}/index.md）`);
		}
	}

	if (MODE === 'mirror' && orphanReasons.size > 0) {
		if (
			orphanReasons.size > SHRINK_MIN &&
			orphanReasons.size > local.length * SHRINK_RATIO &&
			!ALLOW_SHRINK
		) {
			throw new Error(
				`本次将删除 ${orphanReasons.size} 篇（占本地 ${local.length} 篇），超过安全阈值。` +
					'如确认无误，请设置 FEISHU_ALLOW_SHRINK=1 后重跑。',
			);
		}
		for (const entry of local) {
			const reason = orphanReasons.get(entry.relative);
			if (!reason) continue;
			if (await removeArticle(entry, dirty, failures)) stats.removed.push(`${entry.slug}（${reason}）`);
		}
	} else if (orphanReasons.size > 0) {
		stats.pendingRemoval = [...orphanReasons.keys()];
	}

	const referenced = await referencedBasenames();
	for (const slug of remoteSlugs) {
		const file = path.join(CONTENT_DIR, slug, 'index.md');
		if (!existsSync(file)) continue;
		const content = await fs.readFile(file, 'utf8');
		const parsed = matter(content);
		stats.prunedAssets.push(...(await pruneArticleImages(slug, referenced)));
		stats.prunedAssets.push(...(await pruneAssets(slug, parsed.content)));
		failures.push(...(await validateArticle(slug, parsed)));
	}

	// In mirror mode the whole directory belongs to the sync, so any image no
	// article references (for example a legacy shared assets directory) can go.
	if (MODE === 'mirror') {
		for (const file of await walk(CONTENT_DIR)) {
			if (file.endsWith('.md')) continue;
			if (!IMAGE_EXTENSIONS.has(path.extname(file).toLowerCase())) continue;
			if (referenced.has(path.basename(file))) continue;
			await fs.rm(file, { force: true });
			stats.prunedAssets.push(toPosix(path.relative(CONTENT_DIR, file)));
		}
	}

	await removeEmptyDirectories(CONTENT_DIR);

	printSummary(stats);
	if (failures.length) {
		console.error(`\n[feishu] 校验未通过（${failures.length} 项）：`);
		for (const failure of failures) console.error(`  - ${failure}`);
		process.exitCode = 1;
		return;
	}
	console.log('\n[feishu] 同步完成。');
}

try {
	await main();
} catch (error) {
	console.error(`\n[feishu] 同步失败：${error instanceof Error ? error.message : String(error)}`);
	process.exitCode = 1;
}
