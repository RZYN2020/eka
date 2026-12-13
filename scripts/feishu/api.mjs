const BASE_URL = 'https://open.feishu.cn/open-apis';
const RATE_LIMIT_CODES = new Set([99991400]);
const RETRY_ATTEMPTS = 5;
const RETRY_BASE_DELAY_MS = 1200;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function withRetry(operation) {
	let lastError;
	for (let attempt = 0; attempt < RETRY_ATTEMPTS; attempt += 1) {
		try {
			return await operation();
		} catch (error) {
			lastError = error;
			if (
				!(error instanceof FeishuError) ||
				!RATE_LIMIT_CODES.has(error.code) ||
				attempt === RETRY_ATTEMPTS - 1
			) {
				throw error;
			}
			await sleep(RETRY_BASE_DELAY_MS * (attempt + 1));
		}
	}
	throw lastError;
}

export class FeishuError extends Error {
	constructor(message, { code, status } = {}) {
		super(message);
		this.name = 'FeishuError';
		this.code = code;
		this.status = status;
	}
}

function buildUrl(path, query) {
	const url = new URL(`${BASE_URL}${path}`);
	for (const [key, value] of Object.entries(query ?? {})) {
		if (value === undefined || value === null || value === '') continue;
		url.searchParams.set(key, String(value));
	}
	return url;
}

async function fetchTenantToken(appId, appSecret) {
	const response = await fetch(`${BASE_URL}/auth/v3/tenant_access_token/internal`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
	});
	const payload = await response.json().catch(() => ({}));
	if (payload.code !== 0 || !payload.tenant_access_token) {
		throw new FeishuError(
			`获取 tenant_access_token 失败（code=${payload.code ?? response.status}）：${payload.msg ?? '未知错误'}`,
			{ code: payload.code, status: response.status },
		);
	}
	return payload.tenant_access_token;
}

export async function createFeishuClient({ appId, appSecret }) {
	const token = await fetchTenantToken(appId, appSecret);
	const authHeaders = { Authorization: `Bearer ${token}` };

	async function requestJson(path, { method = 'GET', query, body } = {}) {
		const response = await fetch(buildUrl(path, query), {
			method,
			headers: {
				...authHeaders,
				...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
			},
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		const payload = await response.json().catch(() => ({}));
		if (!response.ok || payload.code !== 0) {
			throw new FeishuError(
				`飞书接口失败 ${method} ${path}（code=${payload.code ?? response.status}）：${payload.msg ?? '未知错误'}`,
				{ code: payload.code, status: response.status },
			);
		}
		return payload;
	}

	async function requestBinary(path, { query, headers } = {}) {
		const response = await fetch(buildUrl(path, query), {
			headers: { ...authHeaders, ...(headers ?? {}) },
		});
		if (!response.ok) {
			const text = await response.text().catch(() => '');
			throw new FeishuError(
				`飞书文件下载失败 GET ${path}（status=${response.status}）：${text.slice(0, 200)}`,
				{ status: response.status },
			);
		}
		return {
			buffer: Buffer.from(await response.arrayBuffer()),
			contentType: response.headers.get('content-type') ?? '',
		};
	}

	async function listNodes(spaceId, parentNodeToken) {
		const items = [];
		let pageToken;
		do {
			const payload = await requestJson(`/wiki/v2/spaces/${spaceId}/nodes`, {
				query: { parent_node_token: parentNodeToken, page_size: 50, page_token: pageToken },
			});
			const data = payload.data ?? {};
			items.push(...(data.items ?? []));
			pageToken = data.has_more ? data.page_token : undefined;
		} while (pageToken);
		return items;
	}

	async function getNode(nodeToken) {
		const payload = await requestJson('/wiki/v2/spaces/get_node', {
			query: { token: nodeToken },
		});
		const node = payload.data?.node;
		if (!node) throw new FeishuError(`读取知识库节点失败：${nodeToken}`);
		return node;
	}

	async function fetchMarkdown(documentToken) {
		const payload = await withRetry(() =>
			requestJson(`/docs_ai/v1/documents/${documentToken}/fetch`, {
				method: 'POST',
				body: { format: 'markdown' },
			}),
		);
		const content = payload.data?.document?.content;
		if (typeof content !== 'string') {
			throw new FeishuError(`读取文档 markdown 失败：${documentToken}`);
		}
		return content;
	}

	async function downloadMedia(fileToken) {
		return withRetry(() => requestBinary(`/drive/v1/medias/${fileToken}/download`));
	}

	async function downloadWhiteboard(whiteboardId) {
		// The API may answer with image/svg+xml; ask for vector first and accept
		// whatever raster format it falls back to.
		return withRetry(() =>
			requestBinary(`/board/v1/whiteboards/${whiteboardId}/download_as_image`, {
				headers: { Accept: 'image/svg+xml, image/png;q=0.9, image/webp;q=0.8, */*;q=0.5' },
			}),
		);
	}

	return { token, listNodes, getNode, fetchMarkdown, downloadMedia, downloadWhiteboard };
}
