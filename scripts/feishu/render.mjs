import fs from 'node:fs/promises';
import path from 'node:path';
import { existsSync } from 'node:fs';
import {
	asArray,
	findPathEntry,
	formatShanghaiDate,
	imageExtension,
	imageTokens,
	isBlankBody,
	isPlaceholderBody,
	renderArticle,
	resolveSlug,
	rewriteFeishuImages,
	stripTitleLine,
	takeMetadataBlock,
	unwrapEkaRaw,
	toBoolean,
	toIso,
	toNumber,
} from './lib.mjs';

const ASSETS_DIR = 'assets';

/**
 * Turn one exported Feishu document into an article draft: strip the `<title>`
 * line, consume the yaml metadata block, and resolve category/slug/timestamps.
 */
export function parseArticle({ markdown, node, ancestors, pathsConfig }) {
	const nodeTitle = String(node.title ?? '').trim();
	// Feishu renders the page title either as a <title> line or, depending on how
	// the page was created, as a leading H1. Normalise both away before reading
	// the metadata block.
	let body = stripTitleLine(markdown);
	const heading = body.match(/^#\s+(.+?)[ \t]*(?:\r?\n|$)/);
	if (heading && heading[1] === nodeTitle) body = body.slice(heading[0].length).replace(/^\s*\n/, '');
	const parsed = takeMetadataBlock(body);
	const metadata = parsed.metadata;
	body = unwrapEkaRaw(parsed.body);
	const title =
		typeof metadata.title === 'string' && metadata.title.trim() ? metadata.title.trim() : nodeTitle;
	const slug = resolveSlug(metadata, node.obj_token);

	const ignoreTitles = Array.isArray(pathsConfig.ignoreTitles) ? pathsConfig.ignoreTitles : [];
	const skipReasons = [];
	if (!title) skipReasons.push('标题为空');
	if (isBlankBody(body)) skipReasons.push('正文为空');
	else if (isPlaceholderBody(body, title)) skipReasons.push('只有标题没有正文');
	if (title && ignoreTitles.includes(title)) skipReasons.push(`标题在忽略列表：${title}`);
	if (skipReasons.length) return { skip: true, slug, title, reasons: skipReasons };

	const pathEntry = findPathEntry(pathsConfig, ancestors);
	const category =
		typeof metadata.category === 'string' && metadata.category.trim()
			? metadata.category.trim()
			: pathEntry?.category;
	if (!category) {
		throw new Error(
			`无法确定文档「${title}」的分类。请把它放进 Tech/Human/Life 分类页面下，` +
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
			metadata.subcategories !== undefined
				? asArray(metadata.subcategories)
				: asArray(pathEntry?.subcategories),
		tags: asArray(metadata.tags),
		draft: toBoolean(metadata.draft, false),
		toc: toBoolean(metadata.toc, true),
		imageCaptions: toBoolean(metadata.imageCaptions, false),
		order: toNumber(metadata.order, 999),
		legacyUrls: asArray(metadata.legacyUrls),
		neodbIds: asArray(metadata.neodbIds),
		...(metadata.presentation && typeof metadata.presentation === 'object'
			? { presentation: metadata.presentation }
			: {}),
	};

	return { skip: false, slug, title, data, body };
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
export async function materializeArticle({ article, directory, downloadMedia }) {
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

	const body = rewriteFeishuImages(article.body, mapping);
	return {
		content: renderArticle(article.data, body),
		body,
		images: [...mapping.values()],
		hasAssets: mapping.size > 0 || existsSync(assetsDir),
	};
}
