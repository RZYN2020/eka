import { createHash } from 'node:crypto';
import matter from 'gray-matter';

export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MAX_SLUG_LENGTH = 80;

const ZERO_WIDTH_PATTERN = /[\u200b\u200c\u2060\ufeff]/g;
const TITLE_LINE_PATTERN = /^<title>[\s\S]*?<\/title>[ \t]*\r?\n?/;
const METADATA_BLOCK_PATTERN = /^```(?:ya?ml)[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*(?:\r?\n|$)/;
// Images are block-level (their own line). Anchoring to the line avoids
// matching Rust `vec![...]` or other `![` inside code, and the greedy alt still
// tolerates brackets in Feishu's generated image descriptions.
const IMAGE_PATTERN = /^!\[([^\n]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)[ \t]*$/gm;
const FEISHU_FILE_URL_PATTERN = /https?:\/\/[^/\s)]*(?:feishu|larksuite)[^/\s)]*\/file\/([A-Za-z0-9_-]+)/g;
const SHANGHAI_FORMATTER = new Intl.DateTimeFormat('en-CA', {
	timeZone: 'Asia/Shanghai',
	year: 'numeric',
	month: '2-digit',
	day: '2-digit',
	hour: '2-digit',
	minute: '2-digit',
	second: '2-digit',
	hour12: false,
});
const HUMAN_DATE_PATTERN =
	/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;

export function normalizeSlug(value) {
	return String(value ?? '')
		.normalize('NFKC')
		.trim()
		.toLowerCase()
		.replace(/[\s_]+/g, '-')
		.replace(/[^a-z0-9-]+/g, '-')
		.replace(/-{2,}/g, '-')
		.replace(/^-+|-+$/g, '');
}

/**
 * Article slug: the `slug` written in the Feishu metadata block wins, otherwise
 * a stable token-derived fallback keeps URLs and file names deterministic.
 */
export function resolveSlug(metadata, docToken) {
	const token = normalizeSlug(docToken);
	const authored =
		typeof metadata?.slug === 'string'
			? metadata.slug
			: typeof metadata?.urlname === 'string'
				? metadata.urlname
				: '';
	const candidates = [];
	if (authored && normalizeSlug(authored) !== token) candidates.push(normalizeSlug(authored));
	if (token) candidates.push(`feishu-${token}`);

	for (const candidate of candidates) {
		if (candidate.length > 0 && candidate.length <= MAX_SLUG_LENGTH && SLUG_PATTERN.test(candidate)) {
			return candidate;
		}
	}

	throw new Error(
		`无法为文档 ${docToken || '(未知)'} 生成合法 slug（候选：${candidates.join(', ') || '无'}）。` +
			'请在文档顶部的 yaml 代码块里写 slug: my-post（小写字母、数字、连字符）。',
	);
}

function formatShanghai(date) {
	const parts = Object.fromEntries(
		SHANGHAI_FORMATTER.formatToParts(date).map(({ type, value }) => [type, value]),
	);
	return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}+08:00`;
}

export function formatShanghaiDate(seconds) {
	const value = Number(seconds);
	if (!Number.isFinite(value) || value <= 0) {
		throw new Error(`飞书返回的时间戳不可用：${seconds}`);
	}
	return formatShanghai(new Date(value * 1000));
}

const pad = (value, length = 2) => String(value).padStart(length, '0');

/**
 * Accept both ISO timestamps and the human formats an author is likely to type in
 * the Feishu metadata block (`2026-12-13`, `2026-12-13 09:30`, `2026/12/13`,
 * `2026年12月13日`). Everything is normalised to Asia/Shanghai ISO so the content
 * layer parses it deterministically.
 */
export function toIso(value, label = '时间') {
	if (value === undefined || value === null || value === '') return undefined;
	if (value instanceof Date) {
		if (Number.isNaN(value.getTime())) throw new Error(`${label} 不是合法时间`);
		return formatShanghai(value);
	}
	const text = String(value).trim();
	if (!text) return undefined;

	if (/^\d{4}-\d{2}-\d{2}T/.test(text)) {
		const candidate = /(?:Z|[+-]\d{2}:?\d{2})$/.test(text) ? text : `${text}+08:00`;
		const date = new Date(candidate);
		if (Number.isNaN(date.getTime())) throw new Error(`${label} 不是合法时间：${text}`);
		// Always store Asia/Shanghai ISO without milliseconds, so the front matter
		// reads the same way wherever it was authored.
		return formatShanghai(date);
	}

	const match = text.match(HUMAN_DATE_PATTERN);
	if (match) {
		const [, year, month, day, hour = '0', minute = '0', second = '0'] = match;
		const parts = [Number(year), Number(month), Number(day), Number(hour), Number(minute), Number(second)];
		const [y, m, d, h = 0, min = 0, s = 0] = parts;
		const check = new Date(Date.UTC(y, m - 1, d));
		const valid =
			m >= 1 &&
			m <= 12 &&
			d >= 1 &&
			check.getUTCFullYear() === y &&
			check.getUTCMonth() === m - 1 &&
			check.getUTCDate() === d &&
			h >= 0 &&
			h <= 23 &&
			min >= 0 &&
			min <= 59 &&
			s >= 0 &&
			s <= 59;
		if (!valid) throw new Error(`${label} 不是合法日期：${text}`);
		return `${y}-${pad(m)}-${pad(d)}T${pad(h)}:${pad(min)}:${pad(s)}+08:00`;
	}

	throw new Error(
		`${label} 不是可识别的时间：${text}` +
			'（可用 2026-12-13、2026-12-13 09:30、2026/12/13、2026年12月13日，或 ISO 时间）',
	);
}

export function asArray(value) {
	if (value === undefined || value === null || value === '') return [];
	const items = Array.isArray(value) ? value : String(value).split(/[,，]/);
	return items.map((item) => String(item ?? '').trim()).filter(Boolean);
}

export function toBoolean(value, fallback) {
	if (value === undefined || value === null || value === '') return fallback;
	if (typeof value === 'boolean') return value;
	return ['true', '1', 'yes', 'on'].includes(String(value).trim().toLowerCase());
}

export function toNumber(value, fallback) {
	if (value === undefined || value === null || value === '') return fallback;
	const parsed = Number(value);
	return Number.isFinite(parsed) ? parsed : fallback;
}

export function isBlankBody(body) {
	const text = String(body ?? '').replace(ZERO_WIDTH_PATTERN, '');
	return text.replace(/\s+/g, '') === '';
}

/**
 * Structural pages (a category page created from a title, a draft that only has
 * headings) must not become posts. An article that is nothing but headings and no
 * text or image is treated as a placeholder.
 */
export function isPlaceholderBody(body, title) {
	if (!String(title ?? '').trim()) return false;
	const source = String(body ?? '');
	if (/!\[[^\]]*\]\(/.test(source)) return false;
	return source.replace(/^#{1,6}[ \t]+.*$/gm, '').replace(/\s+/g, '') === '';
}

export function stripTitleLine(markdown) {
	return String(markdown ?? '')
		.replace(TITLE_LINE_PATTERN, '')
		.replace(/^\s*\n/, '');
}

/**
 * Metadata lives in a yaml code block at the top of the Feishu document. It is
 * the only block type Feishu never rewrites, so it survives export verbatim.
 */
const METADATA_KEYS = new Set([
	'title',
	'description',
	'slug',
	'urlname',
	'category',
	'subcategories',
	'tags',
	'draft',
	'toc',
	'imageCaptions',
	'order',
	'neodbIds',
	'effects',
	'publishedAt',
	'updatedAt',
]);

const FENCED_YAML_PATTERN = /^(`{3,})(?:yaml|yml)[ \t]*\r?\n([\s\S]*?)\r?\n\1[ \t]*$/gim;

/**
 * Metadata must be the first block of a document. A yaml code block that shows
 * up later is almost always a metadata block the author placed wrong (or whose
 * language was not yaml), and silently publishing it as body text hides the bug.
 */
export function findMisplacedMetadata(markdown) {
	for (const match of String(markdown ?? '').matchAll(FENCED_YAML_PATTERN)) {
		const keys = match[2]
			.split('\n')
			.map((line) => line.match(/^([A-Za-z][\w-]*)\s*:/)?.[1])
			.filter(Boolean);
		const known = keys.filter((key) => METADATA_KEYS.has(key));
		if (known.length >= 2) return known;
	}
	return null;
}

export function takeMetadataBlock(markdown) {
	const match = String(markdown ?? '').match(METADATA_BLOCK_PATTERN);
	if (!match) return { metadata: {}, body: String(markdown ?? '') };
	let metadata;
	try {
		metadata = matter(`---\n${match[1]}\n---\n`).data ?? {};
	} catch (error) {
		throw new Error(
			`文档顶部的 yaml 代码块解析失败：${error instanceof Error ? error.message : String(error)}。` +
				'请确认它是最前面的一段、语言标记为 yaml，且缩进正确。',
			{ cause: error },
		);
	}
	return {
		metadata: typeof metadata === 'object' ? metadata : {},
		body: String(markdown)
			.slice(match[0].length)
			.replace(/^\s*\n/, ''),
	};
}

export function renderArticle(data, body) {
	const text = String(body ?? '').replace(/\r\n/g, '\n');
	const normalized = `${text.replace(/^[ \t]*\n+/, '').replace(/\s+$/, '')}\n`;
	const frontMatter = Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined));
	return matter.stringify(normalized, frontMatter);
}

export function hashContent(content) {
	return `sha256:${createHash('sha256').update(String(content)).digest('hex')}`;
}

export function imageTokens(body) {
	const tokens = new Set();
	for (const match of String(body).matchAll(IMAGE_PATTERN)) {
		const url = match[2];
		FEISHU_FILE_URL_PATTERN.lastIndex = 0;
		const fileMatch = FEISHU_FILE_URL_PATTERN.exec(url);
		if (fileMatch) tokens.add(fileMatch[1]);
	}
	return tokens;
}

const RAW_FENCE_PATTERN = /^(`{3,})[^\n]*\r?\n([\s\S]*?)\r?\n\1[ \t]*$/gm;

/**
 * An `html` code block is the way to embed site-only markup in Feishu: the sync
 * removes the fence and keeps the HTML for the site to render. The fence may be
 * longer than three backticks when the content itself contains fences.
 */
export function unwrapHtmlBlocks(body) {
	return String(body ?? '').replace(RAW_FENCE_PATTERN, (whole, fence, content) => {
		const info = whole.split('\n', 1)[0].slice(fence.length).trim().toLowerCase();
		return info === 'html' ? content : whole;
	});
}

const WHITEBOARD_PATTERN = /<whiteboard\b[^>]*\btoken="([^"]+)"[^>]*>(?:\s*<\/whiteboard>)?/g;

/**
 * Feishu whiteboards have no Markdown representation; the export is an empty
 * `<whiteboard token>` tag. The sync snapshots each board to a PNG instead.
 */
export function whiteboardTokens(body) {
	const tokens = new Set();
	for (const match of String(body ?? '').matchAll(WHITEBOARD_PATTERN)) tokens.add(match[1]);
	return tokens;
}

export function rewriteWhiteboards(body, mapping) {
	return String(body ?? '').replace(WHITEBOARD_PATTERN, (tag, token) => {
		const url = mapping.get(token);
		return url ? `![画板](${url})` : tag;
	});
}

const MAX_ALT_LENGTH = 60;

/**
 * Feishu now fills missing image captions with generated descriptions; keep a
 * short, single-line version so articles (and imageCaptions) stay readable.
 */
export function shortenImageAlt(alt) {
	let text = String(alt ?? '')
		.replace(/\s+/g, ' ')
		.replace(/[[\]]/g, '')
		.trim();
	if (text.length <= MAX_ALT_LENGTH) return text;
	const cut = text.slice(0, MAX_ALT_LENGTH);
	const boundary = Math.max(
		cut.lastIndexOf('。'),
		cut.lastIndexOf('，'),
		cut.lastIndexOf('；'),
		cut.lastIndexOf('、'),
		cut.lastIndexOf('：'),
	);
	return `${(boundary > 10 ? cut.slice(0, boundary) : cut).trim()}…`;
}

export function rewriteImageAlts(body) {
	return String(body ?? '').replace(IMAGE_PATTERN, (whole, alt, url) => {
		const clean = shortenImageAlt(alt);
		return clean === alt ? whole : `![${clean}](${url})`;
	});
}

export function rewriteFeishuImages(body, mapping) {
	return String(body).replace(FEISHU_FILE_URL_PATTERN, (url, token) => mapping.get(token) ?? url);
}

export function imageExtension(contentType, buffer) {
	const type = String(contentType ?? '')
		.split(';')[0]
		.trim()
		.toLowerCase();
	const byType = {
		'image/png': 'png',
		'image/jpeg': 'jpg',
		'image/jpg': 'jpg',
		'image/gif': 'gif',
		'image/webp': 'webp',
		'image/svg+xml': 'svg',
		'image/bmp': 'bmp',
		'image/avif': 'avif',
	};
	if (byType[type]) return byType[type];

	const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array();
	if (bytes[0] === 0x89 && bytes[1] === 0x50) return 'png';
	if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'jpg';
	if (bytes[0] === 0x47 && bytes[1] === 0x49) return 'gif';
	if (bytes[0] === 0x52 && bytes[1] === 0x49) return 'webp';
	return 'bin';
}

/**
 * Mirror of src/lib/content.ts `writingSlug`: the repository path determines the
 * public URL, so the sync must derive the same slug the site does.
 */
export function localSlug(relativePath) {
	return String(relativePath)
		.replace(/\\/g, '/')
		.replace(/\.mdx?$/, '')
		.replace(/\/index$/, '');
}
