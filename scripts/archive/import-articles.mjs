import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import { createFeishuClient } from '../feishu/api.mjs';
import { localSlug } from '../feishu/lib.mjs';
import { loadLocalEnv, resolveSource } from '../feishu/source.mjs';

/**
 * Archived one-off migration helper: import existing repository articles into
 * the Feishu wiki. Kept for the record; the wiki is the source of truth now.
 *
 * Markdown import is unreliable for images (Feishu silently drops some external
 * URLs), so the body is imported with placeholder paragraphs and each image is
 * then uploaded and inserted at the placeholder's position through DocxXML.
 *
 * Usage:
 *   node scripts/feishu/import-articles.mjs --dry-run
 *   node scripts/feishu/import-articles.mjs --only compiler-reflections,mysql-notes
 *   node scripts/feishu/import-articles.mjs --limit 5
 */

const CONTENT_DIR = path.resolve('src/content/writing');
const STATE_FILE = path.resolve('.feishu-import.json');
const LARK_PROFILE = process.env.LARK_PROFILE ?? 'yzspace';
const TEMP_DIR = '/tmp/feishu-import';
const PLACEHOLDER_PREFIX = 'EKAIMGPLACEHOLDER';
const IMAGE_LINE_PATTERN = /^\s*!\[([^\n]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)\s*$/;
const BLOCK_HTML_PATTERN =
	/^\s*<\/?\s*(?:details|summary|div|iframe|figure|figcaption|video|audio|span|a|p|img|section|table|br)\b/i;

function parseArgs(argv) {
	const options = { dryRun: false, only: [], limit: Infinity };
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];
		if (arg === '--dry-run') options.dryRun = true;
		else if (arg === '--only')
			options.only = (argv[index + 1] ?? '')
				.split(',')
				.map((item) => item.trim())
				.filter(Boolean);
		else if (arg === '--limit') options.limit = Number(argv[index + 1] ?? Infinity);
	}
	return options;
}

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

async function readState() {
	if (!existsSync(STATE_FILE)) return {};
	try {
		return JSON.parse(await fs.readFile(STATE_FILE, 'utf8'));
	} catch {
		return {};
	}
}

async function writeState(state) {
	await fs.writeFile(STATE_FILE, `${JSON.stringify(state, null, '\t')}\n`, 'utf8');
}

function lark(args) {
	const result = spawnSync('lark-cli', ['--profile', LARK_PROFILE, ...args], { encoding: 'utf8' });
	if (result.error) throw result.error;
	if (result.status !== 0) {
		throw new Error(
			`lark-cli ${args.slice(0, 3).join(' ')} 失败：${(result.stderr || result.stdout).slice(0, 400)}`,
		);
	}
	return result.stdout;
}

async function wikiTree(client, wikiId, parentNodeToken, ancestors = []) {
	const nodes = await client.listNodes(wikiId, parentNodeToken);
	const map = new Map();
	for (const node of nodes) {
		const trail = [...ancestors, String(node.title ?? '').trim()];
		map.set(trail.join('/'), node.node_token);
		if (node.has_child === true && node.node_token) {
			for (const [key, value] of await wikiTree(client, wikiId, node.node_token, trail)) {
				map.set(key, value);
			}
		}
	}
	return map;
}

function escapeXml(value) {
	return String(value ?? '')
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;');
}

function yamlBlock(data) {
	const rendered = matter.stringify('', data);
	const lines = rendered.split('\n');
	const start = lines.indexOf('---');
	const end = lines.lastIndexOf('---');
	return ['```yaml', ...lines.slice(start + 1, end), '```'].join('\n').trimEnd();
}

function metadataFor(article, placementRequired) {
	const { data } = article;
	const metadata = { slug: article.slug };
	if (data.publishedAt) metadata.publishedAt = new Date(data.publishedAt).toISOString();
	if (data.updatedAt) metadata.updatedAt = new Date(data.updatedAt).toISOString();
	if (placementRequired) {
		metadata.category = data.category;
		if ((data.subcategories ?? []).length) metadata.subcategories = data.subcategories;
	}
	if ((data.tags ?? []).length) metadata.tags = data.tags;
	if (data.description) metadata.description = data.description;
	if (data.draft === true) metadata.draft = true;
	if (data.toc === false) metadata.toc = false;
	if (data.imageCaptions === true) metadata.imageCaptions = true;
	if (Number.isFinite(data.order) && data.order !== 999) metadata.order = data.order;
	if ((data.neodbIds ?? []).length) metadata.neodbIds = data.neodbIds;
	if ((data.effects ?? []).length) metadata.effects = data.effects;
	return metadata;
}

/**
 * Replace standalone image lines with placeholder paragraphs. DocxXML images are
 * blocks, so an image that shares a line with text cannot be positioned reliably.
 */
function splitBody(body) {
	const images = [];
	const lines = [];
	for (const line of String(body).split('\n')) {
		const match = line.match(IMAGE_LINE_PATTERN);
		if (!match) {
			lines.push(line);
			continue;
		}
		const [, alt, target] = match;
		if (/^[a-z]+:/i.test(target)) {
			lines.push(line);
			continue;
		}
		// Absolute public paths (/content-assets/...) are not uploadable images;
		// keep the original line verbatim inside an html block for the sync to unwrap.
		if (target.startsWith('/')) {
			lines.push('```html', line, '```');
			continue;
		}
		images.push({ alt: alt.trim(), target });
		lines.push(`${PLACEHOLDER_PREFIX}${images.length - 1}`, '');
	}
	return { body: lines.join('\n'), images };
}

/**
 * Wrap raw HTML blocks in `html` code blocks so Feishu keeps them verbatim and the
 * sync can unwrap them back into the article. Multi-line tags (for example an
 * `<iframe` followed by attribute lines) must stay inside the same block.
 */
function wrapRawHtml(body) {
	const lines = String(body).split('\n');
	const out = [];
	let buffer = [];
	let inFence = false;
	let insideTag = false;
	const flush = () => {
		insideTag = false;
		while (buffer.length && buffer[buffer.length - 1].trim() === '') buffer.pop();
		if (!buffer.length) return;
		out.push('```html', ...buffer, '```');
		buffer = [];
	};
	for (const line of lines) {
		if (line.trim().startsWith('```')) {
			flush();
			inFence = !inFence;
			out.push(line);
			continue;
		}
		if (inFence) {
			out.push(line);
			continue;
		}
		if (BLOCK_HTML_PATTERN.test(line) || (buffer.length && (insideTag || line.trim() === ''))) {
			buffer.push(line);
			const opens = (line.match(/<[a-zA-Z]/g) ?? []).length;
			const closes = (line.match(/>/g) ?? []).length;
			insideTag = opens > closes;
			continue;
		}
		flush();
		out.push(line);
	}
	flush();
	return out.join('\n');
}

async function loadArticles() {
	const files = (await walk(CONTENT_DIR)).filter((file) => file.endsWith('.md'));
	return files
		.map((file) => {
			const relative = path.relative(CONTENT_DIR, file).split(path.sep).join('/');
			const parsed = matter.read(file);
			return { file, relative, slug: localSlug(relative), data: parsed.data, body: parsed.content };
		})
		.sort((a, b) => a.slug.localeCompare(b.slug));
}

function placementFor(article, tree) {
	const category = String(article.data.category ?? '').trim();
	const subcategories = (article.data.subcategories ?? []).map((item) => String(item).trim()).filter(Boolean);
	if (category && subcategories.length === 1 && tree.has(`${category}/${subcategories[0]}`)) {
		return {
			parentPath: `${category}/${subcategories[0]}`,
			nodeToken: tree.get(`${category}/${subcategories[0]}`),
			override: false,
		};
	}
	if (category && tree.has(category)) {
		return { parentPath: category, nodeToken: tree.get(category), override: subcategories.length > 1 };
	}
	return { parentPath: '', nodeToken: undefined, override: true };
}

function createDocument({ title, parentToken, contentFile }) {
	const args = [
		'docs',
		'+create',
		'--title',
		title,
		'--doc-format',
		'markdown',
		'--content',
		`@${contentFile}`,
		'--as',
		'user',
	];
	if (parentToken) args.push('--parent-token', parentToken);
	const payload = JSON.parse(lark(args));
	const documentId = payload?.data?.document?.document_id;
	if (!documentId) throw new Error(`lark-cli 未返回 document_id：${JSON.stringify(payload).slice(0, 300)}`);
	return { documentId, url: payload?.data?.document?.url ?? '' };
}

async function insertImages({ documentId, images, articleFile, tempDir }) {
	if (!images.length) return;
	const fetched = JSON.parse(
		lark(['docs', '+fetch', '--doc', documentId, '--detail', 'with-ids', '--scope', 'full', '--as', 'user']),
	);
	const xml = String(fetched?.data?.document?.content ?? '');
	// Feishu may merge consecutive placeholder lines into one paragraph with <br/>,
	// so replace every paragraph that contains placeholders as a whole.
	const paragraphs = [...xml.matchAll(/<p id="([^"]+)">([\s\S]*?)<\/p>/g)];
	const handled = new Set();
	let replaced = 0;
	for (const [, blockId, inner] of paragraphs) {
		const indices = [...inner.matchAll(new RegExp(`${PLACEHOLDER_PREFIX}(\\d+)`, 'g'))].map((match) =>
			Number(match[1]),
		);
		if (!indices.length) continue;
		const blocks = indices
			.filter((index) => !handled.has(index))
			.map((index) => {
				handled.add(index);
				const image = images[index];
				if (!image) throw new Error(`图片占位 ${index} 超出范围（共 ${images.length} 张）`);
				const absolute = path.resolve(path.dirname(articleFile), image.target);
				const relative = path.relative(process.cwd(), absolute).split(path.sep).join('/');
				const caption = image.alt ? ` caption="${escapeXml(image.alt)}"` : '';
				return `<img path="@./${relative}"${caption}/>`;
			});
		if (!blocks.length) continue;
		const contentFile = path.join(tempDir, `${documentId}-${replaced}.xml`);
		await fs.writeFile(contentFile, blocks.join(''), 'utf8');
		lark([
			'docs',
			'+update',
			'--doc',
			documentId,
			'--command',
			'block_replace',
			'--block-id',
			blockId,
			'--content',
			`@${contentFile}`,
			'--as',
			'user',
		]);
		replaced += 1;
	}
	const missing = images.map((_, index) => index).filter((index) => !handled.has(index));
	if (missing.length)
		throw new Error(`文档 ${documentId} 里有 ${missing.length} 个图片占位未被替换：${missing.slice(0, 8)}`);
}

function verifyDocument(documentId, expectedImages) {
	const fetched = JSON.parse(
		lark(['docs', '+fetch', '--doc', documentId, '--doc-format', 'markdown', '--as', 'user']),
	);
	const markdown = String(fetched?.data?.document?.content ?? '');
	const actual = [...markdown.matchAll(/!\[[^\]]*\]\(https?:\/\/feishu\.cn\/file\/[A-Za-z0-9_-]+\)/g)].length;
	if (actual !== expectedImages.length) {
		throw new Error(`图片数量不一致：期望 ${expectedImages.length}，实际 ${actual}`);
	}
	return actual;
}

async function main() {
	const options = parseArgs(process.argv.slice(2));
	loadLocalEnv();
	const source = resolveSource();
	const client = await createFeishuClient(source);
	const tree = await wikiTree(client, source.wikiId, source.scopeToken);
	const state = await readState();
	const articles = await loadArticles();
	const selected = articles
		.filter((article) => (options.only.length ? options.only.includes(article.slug) : true))
		.slice(0, options.limit);

	await fs.mkdir(TEMP_DIR, { recursive: true });
	console.log(`[import] 待处理 ${selected.length} 篇，目标知识库 ${source.wikiId}`);
	const report = { created: [], skipped: [], failed: [] };

	for (const article of selected) {
		if (state[article.slug]) {
			report.skipped.push(`${article.slug}（已导入 ${state[article.slug].documentId}）`);
			continue;
		}
		const placement = placementFor(article, tree);
		const title = String(article.data.title ?? '').trim();
		const metadata = metadataFor(article, placement.override);
		const { body, images } = splitBody(article.body);
		const content = `${yamlBlock(metadata)}\n\n${wrapRawHtml(body).trimStart()}`;
		const contentFile = path.join(TEMP_DIR, `${article.slug}.md`);
		await fs.writeFile(contentFile, content, 'utf8');

		if (options.dryRun) {
			console.log(
				`  [dry] ${article.slug} → ${placement.parentPath || '(文章根)'}  title=${title}  images=${images.length}`,
			);
			report.created.push(article.slug);
			continue;
		}

		try {
			const created = createDocument({ title, parentToken: placement.nodeToken, contentFile });
			await insertImages({
				documentId: created.documentId,
				images,
				articleFile: article.file,
				tempDir: TEMP_DIR,
			});
			const verified = verifyDocument(created.documentId, images);
			state[article.slug] = {
				documentId: created.documentId,
				url: created.url,
				title,
				parentPath: placement.parentPath,
				images: verified,
				importedAt: new Date().toISOString(),
			};
			await writeState(state);
			report.created.push(`${article.slug}（${verified} 图）`);
			console.log(`  ✓ ${article.slug}  ${verified} 图  ${created.url}`);
		} catch (error) {
			report.failed.push(`${article.slug}: ${error instanceof Error ? error.message : String(error)}`);
			console.error(`  ✗ ${article.slug}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	console.log(
		`\n[import] 创建 ${report.created.length}，跳过 ${report.skipped.length}，失败 ${report.failed.length}`,
	);
	if (report.skipped.length) console.log(`  跳过：${report.skipped.join('；')}`);
	if (report.failed.length) {
		console.error(`  失败：${report.failed.join('；')}`);
		process.exitCode = 1;
	}
	if (!options.dryRun) console.log(`  状态文件：${path.relative(process.cwd(), STATE_FILE)}`);
}

try {
	await main();
} catch (error) {
	console.error(`[import] 失败：${error instanceof Error ? error.message : String(error)}`);
	process.exitCode = 1;
}
