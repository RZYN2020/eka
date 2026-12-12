import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import { categories } from '../src/config/taxonomy-data.js';
import { createFeishuClient } from './feishu/api.mjs';
import { hashContent } from './feishu/lib.mjs';
import { materializeArticle, parseArticle } from './feishu/render.mjs';
import { loadLocalEnv, resolveSource } from './feishu/source.mjs';

const CONTENT_DIR = path.resolve('src/content/writing');
const MANIFEST_FILE = path.resolve('feishu-sync.json');
const PATHS_CONFIG_FILE = new URL('./feishu/paths.json', import.meta.url);
const ASSETS_DIR = 'assets';
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const IMAGE_REFERENCE_PATTERN = /!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;
const CATEGORY_MAP = new Map(categories.map((category) => [category.name, new Set(category.subcategories)]));

const relative = (file) => path.relative(process.cwd(), file);
const articleDir = (slug) => path.join(CONTENT_DIR, slug);
const articleFile = (slug) => path.join(articleDir(slug), 'index.md');

async function loadPathsConfig() {
	return JSON.parse(await fs.readFile(PATHS_CONFIG_FILE, 'utf8'));
}

async function readManifest() {
	if (!existsSync(MANIFEST_FILE)) return { version: 1, docs: {} };
	try {
		const parsed = JSON.parse(await fs.readFile(MANIFEST_FILE, 'utf8'));
		return { version: 1, docs: parsed?.docs && typeof parsed.docs === 'object' ? parsed.docs : {} };
	} catch {
		return { version: 1, docs: {} };
	}
}

/**
 * Collect every leaf docx page under the sync root. Pages with children act as
 * folders (the wiki equivalent of category directories) and are never published.
 */
async function collectPosts(client, source) {
	const posts = [];
	async function walk(parentNodeToken, ancestors) {
		const nodes = await client.listNodes(source.wikiId, parentNodeToken);
		for (const node of nodes) {
			const title = String(node.title ?? '').trim();
			const isContainer = node.has_child === true || node.has_child === 'true';
			const isDocx = node.obj_type === 'docx' || node.obj_type === 'doc';
			if (isDocx && !isContainer && node.node_type !== 'shortcut') {
				posts.push({ ...node, title, ancestors });
			}
			if (isContainer && node.node_token) {
				await walk(node.node_token, [...ancestors, title]);
			}
		}
	}
	await walk(source.scopeToken, []);
	return posts;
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

async function readManagedId(file) {
	if (!existsSync(file)) return '';
	const parsed = matter(await fs.readFile(file, 'utf8'));
	const id = parsed.data?.feishu?.id;
	return id ? String(id) : '';
}

async function removeArticleDir(slug, token) {
	const file = articleFile(slug);
	if (!existsSync(file)) return false;
	const id = await readManagedId(file);
	if (!id) {
		throw new Error(`${relative(file)} 不带 feishu 标记，拒绝自动删除（可能是手写文章）。`);
	}
	if (token && id !== token) {
		throw new Error(`${relative(file)} 的 feishu.id=${id} 与预期 ${token} 不一致，拒绝自动删除。`);
	}
	await fs.rm(articleDir(slug), { recursive: true, force: true });
	return true;
}

async function pruneAssets(slug, body) {
	const assetsDir = path.join(articleDir(slug), ASSETS_DIR);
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

	const assetsDir = path.join(articleDir(slug), ASSETS_DIR);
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

function printSummary(stats) {
	console.log('\n[feishu] 同步摘要');
	console.log(
		`  新增：${stats.created.length}${stats.created.length ? `（${stats.created.join('、')}）` : ''}`,
	);
	console.log(
		`  更新：${stats.updated.length}${stats.updated.length ? `（${stats.updated.join('、')}）` : ''}`,
	);
	console.log(`  未变：${stats.unchanged.length} 篇`);
	console.log(
		`  跳过：${stats.skipped.length}${stats.skipped.length ? `（${stats.skipped.join('；')}）` : ''}`,
	);
	console.log(
		`  删除：${stats.removed.length}${stats.removed.length ? `（${stats.removed.join('、')}）` : ''}`,
	);
	console.log(`  清理图片：${stats.prunedAssets.length} 张`);
	if (stats.driftAccepted.length)
		console.log(`  接受手改（FEISHU_ALLOW_DRIFT）：${stats.driftAccepted.join('、')}`);
}

async function main() {
	loadLocalEnv();
	const source = resolveSource();
	const pathsConfig = await loadPathsConfig();
	const client = await createFeishuClient(source);
	const posts = await collectPosts(client, source);
	const manifest = await readManifest();
	const allowEmpty = process.env.FEISHU_ALLOW_EMPTY === '1';
	const allowDrift = process.env.FEISHU_ALLOW_DRIFT === '1';

	console.log(
		`[feishu] 知识库 ${source.wikiId}，同步根 ${source.scopeToken ?? '(根节点)'}，发现 ${posts.length} 篇文档`,
	);
	if (posts.length === 0 && Object.keys(manifest.docs).length > 0 && !allowEmpty) {
		throw new Error(
			`飞书返回 0 篇文档，但仓库里已有 ${Object.keys(manifest.docs).length} 篇同步记录。` +
				'为避免误删，已中止。若确实要清空，请设置 FEISHU_ALLOW_EMPTY=1 后重跑。',
		);
	}

	const stats = {
		created: [],
		updated: [],
		unchanged: [],
		skipped: [],
		removed: [],
		prunedAssets: [],
		driftAccepted: [],
	};
	const failures = [];
	const nextDocs = {};
	const seen = new Set();
	const slugOwners = new Map();

	for (const node of posts) {
		const token = String(node.obj_token);
		seen.add(token);
		const cached = manifest.docs[token];
		const cachedSlug = typeof cached?.slug === 'string' ? cached.slug : '';
		const cachedFile = cachedSlug ? articleFile(cachedSlug) : '';
		const unchanged =
			Boolean(cached) &&
			cached.editTime === node.obj_edit_time &&
			Boolean(cachedFile) &&
			existsSync(cachedFile);

		if (unchanged) {
			const content = await fs.readFile(cachedFile, 'utf8');
			const currentHash = hashContent(content);
			const drifted = cached.hash && currentHash !== cached.hash;
			if (drifted && !allowDrift) {
				failures.push(
					`${cachedSlug}：仓库里的文件被手改过（${relative(cachedFile)}）。` +
						'要保留手改，请把它移出托管；否则设置 FEISHU_ALLOW_DRIFT=1 接受当前内容。',
				);
			}
			if (drifted && allowDrift) stats.driftAccepted.push(cachedSlug);
			// Accepting drift re-baselines the hash so the next run is clean again;
			// a rejected drift keeps the old hash so the next run still reports it.
			nextDocs[token] = {
				...cached,
				title: node.title,
				editTime: node.obj_edit_time,
				hash: drifted && allowDrift ? currentHash : cached.hash,
			};
			stats.unchanged.push(cachedSlug);
			slugOwners.set(cachedSlug, token);
			continue;
		}

		const markdown = await client.fetchMarkdown(token);
		const article = parseArticle({ markdown, node, ancestors: node.ancestors, pathsConfig });

		if (article.skip) {
			if (cachedSlug) await removeArticleDir(cachedSlug, token);
			nextDocs[token] = {
				slug: article.slug,
				title: node.title,
				editTime: node.obj_edit_time,
				skip: true,
				reasons: article.reasons,
				hash: '',
			};
			stats.skipped.push(`${article.slug}（${article.reasons.join('；')}）`);
			continue;
		}

		if (slugOwners.has(article.slug) && slugOwners.get(article.slug) !== token) {
			failures.push(
				`${article.slug}：两篇飞书文档使用了同一个 slug（另一篇是 ${slugOwners.get(article.slug)}）。` +
					'请在 yaml 代码块里分别指定不同的 slug。',
			);
			continue;
		}
		slugOwners.set(article.slug, token);

		const targetFile = articleFile(article.slug);
		if (existsSync(targetFile)) {
			const existingId = await readManagedId(targetFile);
			if (!existingId) {
				failures.push(
					`${article.slug}：仓库里已有同名手写文章（${relative(targetFile)}）。` +
						'请在 yaml 代码块里换一个 slug。',
				);
				continue;
			}
			if (existingId !== token) {
				failures.push(`${article.slug}：目录已被另一篇飞书文档占用（feishu.id=${existingId}）。`);
				continue;
			}
		}

		const directory = articleDir(article.slug);
		const materialized = await materializeArticle({
			article,
			slug: article.slug,
			directory,
			downloadMedia: client.downloadMedia,
		});
		await fs.mkdir(directory, { recursive: true });
		await fs.writeFile(targetFile, materialized.content, 'utf8');
		if (cachedSlug && cachedSlug !== article.slug) await removeArticleDir(cachedSlug, token);

		nextDocs[token] = {
			slug: article.slug,
			title: article.title,
			editTime: node.obj_edit_time,
			path: relative(targetFile),
			hash: hashContent(materialized.content),
		};
		(cached ? stats.updated : stats.created).push(article.slug);
	}

	for (const [token, cached] of Object.entries(manifest.docs)) {
		if (seen.has(token)) continue;
		if (cached.slug) await removeArticleDir(cached.slug, token);
		stats.removed.push(cached.slug ?? token);
	}

	for (const entry of Object.values(nextDocs)) {
		if (entry.skip || !entry.slug) continue;
		const file = articleFile(entry.slug);
		if (!existsSync(file)) continue;
		const content = await fs.readFile(file, 'utf8');
		const parsed = matter(content);
		stats.prunedAssets.push(...(await pruneAssets(entry.slug, parsed.content)));
		failures.push(...(await validateArticle(entry.slug, parsed)));
	}

	const sortedDocs = Object.fromEntries(
		Object.entries(nextDocs).sort(([, a], [, b]) => String(a.slug).localeCompare(String(b.slug))),
	);
	await fs.writeFile(
		MANIFEST_FILE,
		`${JSON.stringify({ version: 1, docs: sortedDocs }, null, '\t')}\n`,
		'utf8',
	);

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
