import fs from 'node:fs/promises';
import matter from 'gray-matter';
import path from 'node:path';
import { existsSync } from 'node:fs';
import {
	asArray,
	findMisplacedMetadata,
	formatShanghaiDate,
	imageExtension,
	imageTokens,
	isBlankBody,
	isPlaceholderBody,
	renderArticle,
	resolveSlug,
	rewriteFeishuImages,
	rewriteImageAlts,
	rewriteWhiteboards,
	whiteboardTokens,
	stripTitleLine,
	takeMetadataBlock,
	unwrapHtmlBlocks,
	toBoolean,
	toIso,
	toNumber,
} from './lib.mjs';

const ASSETS_DIR = 'assets';

/**
 * Turn one exported Feishu document into an article draft: strip the `<title>`
 * line, consume the yaml metadata block, and resolve category/slug/timestamps.
 */
export function parseArticle({ markdown, node, ancestors, syncConfig = {} }) {
	const nodeTitle = String(node.title ?? '').trim();
	// Feishu renders the page title either as a <title> line or, depending on how
	// the page was created, as a leading H1. Normalise both away before reading
	// the metadata block.
	let body = stripTitleLine(markdown);
	const heading = body.match(/^#\s+(.+?)[ \t]*(?:\r?\n|$)/);
	if (heading && heading[1] === nodeTitle) body = body.slice(heading[0].length).replace(/^\s*\n/, '');
	const parsed = takeMetadataBlock(body);
	const misplaced = findMisplacedMetadata(parsed.body);
	if (misplaced) {
		throw new Error(
			`文档「${nodeTitle || '未命名'}」正文里出现了疑似元数据块（${misplaced.join('、')}）。` +
				'元数据必须放在文档最前面，且代码块语言选 yaml；如果只是代码示例，请换一个键名或改成普通代码块。',
		);
	}
	const metadata = parsed.metadata;
	body = unwrapHtmlBlocks(parsed.body);
	const title =
		typeof metadata.title === 'string' && metadata.title.trim() ? metadata.title.trim() : nodeTitle;
	const slug = resolveSlug(metadata, node.obj_token);

	const ignoreTitles = Array.isArray(syncConfig.ignoreTitles) ? syncConfig.ignoreTitles : [];
	const skipReasons = [];
	if (!title) skipReasons.push('标题为空');
	if (isBlankBody(body)) skipReasons.push('正文为空');
	else if (isPlaceholderBody(body, title)) skipReasons.push('只有标题没有正文');
	if (title && ignoreTitles.includes(title)) skipReasons.push(`标题在忽略列表：${title}`);
	if (skipReasons.length) return { skip: true, slug, title, reasons: skipReasons };

	const category =
		typeof metadata.category === 'string' && metadata.category.trim()
			? metadata.category.trim()
			: (ancestors[0] ?? '');
	if (!category) {
		throw new Error(
			`无法确定文档「${title}」的分类。请把它放进「文章/<分类>/」页面下（分类页即一级页面），` +
				'或在顶部 yaml 代码块里写 category: Tech（可选 subcategories: [Backend]）。',
		);
	}

	const data = {
		title,
		description: typeof metadata.description === 'string' ? metadata.description.trim() : '',
		publishedAt: toIso(metadata.publishedAt, 'publishedAt') ?? formatShanghaiDate(node.obj_create_time),
		updatedAt: toIso(metadata.updatedAt, 'updatedAt') ?? formatShanghaiDate(node.obj_edit_time),
		category,
		subcategories:
			metadata.subcategories !== undefined ? asArray(metadata.subcategories) : ancestors.slice(1, 2),
		tags: asArray(metadata.tags),
		draft: toBoolean(metadata.draft, false),
		toc: toBoolean(metadata.toc, true),
		imageCaptions: toBoolean(metadata.imageCaptions, false),
		order: toNumber(metadata.order, 999),
		neodbIds: asArray(metadata.neodbIds),
		...(asArray(metadata.effects).length ? { effects: asArray(metadata.effects) } : {}),
	};

	return { skip: false, slug, title, data, body };
}

async function trimWhiteboard(buffer) {
	try {
		const { default: sharp } = await import('sharp');
		const trimmed = await sharp(buffer)
			.trim({ threshold: 12 })
			.extend({
				top: 8,
				bottom: 8,
				left: 8,
				right: 8,
				background: { r: 255, g: 255, b: 255, alpha: 1 },
			})
			.png()
			.toBuffer();
		return trimmed.length > 0 ? trimmed : null;
	} catch {
		return null;
	}
}

async function findExistingAsset(assetsDir, token) {
	try {
		const entries = await fs.readdir(assetsDir);
		return entries.find((name) => name.startsWith(`${token}.`)) ?? '';
	} catch {
		return '';
	}
}

/**
 * Download Feishu images into `<slug>/assets/` and rewrite the links to relative
 * paths. Existing files are reused, which keeps re-syncs cheap.
 */
export async function materializeArticle({ article, directory, downloadMedia, downloadWhiteboard }) {
	const assetsDir = path.join(directory, ASSETS_DIR);
	const mapping = new Map();
	for (const token of imageTokens(article.body)) {
		const existing = await findExistingAsset(assetsDir, token);
		if (existing) {
			mapping.set(token, `./${ASSETS_DIR}/${existing}`);
			continue;
		}
		const { buffer, contentType } = await downloadMedia(token);
		const fileName = `${token}.${imageExtension(contentType, buffer)}`;
		await fs.mkdir(assetsDir, { recursive: true });
		await fs.writeFile(path.join(assetsDir, fileName), buffer);
		mapping.set(token, `./${ASSETS_DIR}/${fileName}`);
	}

	let body = rewriteFeishuImages(article.body, mapping);
	body = rewriteImageAlts(body);

	// Whiteboards have no Markdown form, so they are snapshotted to images. The
	// snapshot is the whole board canvas, so trim the empty margins and keep the
	// result lossless for diagram text.
	if (downloadWhiteboard) {
		const whiteboards = new Map();
		for (const token of whiteboardTokens(body)) {
			const existing = await findExistingAsset(assetsDir, `whiteboard-${token}`);
			if (existing) {
				whiteboards.set(token, `./${ASSETS_DIR}/${existing}`);
				continue;
			}
			const { buffer, contentType } = await downloadWhiteboard(token);
			const processed = await trimWhiteboard(buffer);
			const fileName = `whiteboard-${token}.${processed ? 'png' : imageExtension(contentType, buffer)}`;
			await fs.mkdir(assetsDir, { recursive: true });
			await fs.writeFile(path.join(assetsDir, fileName), processed ?? buffer);
			whiteboards.set(token, `./${ASSETS_DIR}/${fileName}`);
		}
		body = rewriteWhiteboards(body, whiteboards);
	}
	return {
		content: renderArticle(article.data, body),
		body,
		images: [...mapping.values()],
		hasAssets: mapping.size > 0 || existsSync(assetsDir),
	};
}

/**
 * Turn one wiki page into a repository document (README and friends). The page
 * title becomes the H1, the body keeps whatever Markdown the export produced.
 */
export function renderDocPage({ markdown, title, includeTitle = true, yaml = false }) {
	const pageTitle = String(title ?? '').trim();
	let body = String(markdown ?? '');
	const titleTag = body.match(/^<title>[\s\S]*?<\/title>[ \t]*\r?\n?/);
	if (titleTag) body = body.slice(titleTag[0].length);
	body = body.replace(/^\s+/, '');
	const heading = body.match(/^#\s+(.+?)[ \t]*(?:\r?\n|$)/);
	if (heading && heading[1].trim() === pageTitle) {
		body = body.slice(heading[0].length).replace(/^\s*\n/, '');
	}

	let frontMatter = '';
	if (yaml) {
		const block = body.match(/^```ya?ml[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*\r?\n?/);
		if (block) {
			const data = matter(`---\n${block[1]}\n---\n`).data ?? {};
			const unknown = Object.keys(data).filter((key) => key !== 'description');
			if (unknown.length) throw new Error(`文档页包含未知字段：${unknown.join(', ')}`);
			const description = typeof data.description === 'string' ? data.description.trim() : '';
			if (description) {
				frontMatter = `---\ndescription: '${description.replaceAll("'", "''")}'\n---\n\n`;
			}
			body = body.slice(block[0].length);
		}
	}

	body = body
		.replace(/\\~/g, '~')
		.split('\n')
		.map((line) => line.replace(/[ \t]+$/, ''))
		.join('\n')
		.trim();
	if (!includeTitle) return body ? `${frontMatter}${body}\n` : frontMatter;
	return body ? `${frontMatter}# ${pageTitle}\n\n${body}\n` : `${frontMatter}# ${pageTitle}\n`;
}

const SITE_KEYS = ['title', 'fullTitle', 'description'];

/** Turn the 「站点信息」 page (one yaml code block) into a generated JS module. */
export function renderSiteConfig(markdown) {
	const match = String(markdown ?? '').match(/^```ya?ml[ \t]*\r?\n([\s\S]*?)\r?\n```/im);
	if (!match) throw new Error('站点信息页面需要一个 yaml 代码块');
	const data = matter(`---\n${match[1]}\n---\n`).data ?? {};
	const unknown = Object.keys(data).filter((key) => !SITE_KEYS.includes(key));
	if (unknown.length) throw new Error(`站点信息页面包含未知字段：${unknown.join(', ')}`);
	const config = {};
	for (const key of SITE_KEYS) {
		const value = data[key];
		if (typeof value !== 'string' || !value.trim()) {
			throw new Error(`站点信息缺少字段或不是字符串：${key}`);
		}
		config[key] = value.trim();
	}
	const quote = (value) => `'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
	return [
		'// Generated by scripts/sync-feishu.mjs from the Feishu page 「站点信息」.',
		'// Re-run `pnpm sync:feishu` instead of editing this file by hand.',
		'export const siteContent = {',
		...Object.entries(config).map(([key, value]) => `\t${key}: ${quote(value)},`),
		'};',
		'',
	].join('\n');
}
