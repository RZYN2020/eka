import fs from 'node:fs';

const LOCAL_ENV_FILE = '.elog.env';

/**
 * Load `.elog.env` for local runs. CI supplies the same variables as secrets, and
 * explicitly set variables always win over the local file.
 */
export function loadLocalEnv(file = LOCAL_ENV_FILE) {
	if (!fs.existsSync(file)) return;
	for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith('#')) continue;
		const separator = trimmed.indexOf('=');
		if (separator === -1) continue;
		const key = trimmed.slice(0, separator).trim();
		const value = trimmed.slice(separator + 1).trim();
		if (key && process.env[key] === undefined) process.env[key] = value;
	}
}

function read(env, key) {
	const value = env[key];
	return typeof value === 'string' ? value.trim() : '';
}

export function resolveSource(env = process.env) {
	const appId = read(env, 'FEISHU_APP_ID');
	const appSecret = read(env, 'FEISHU_APP_SECRET');
	const wikiId = read(env, 'FEISHU_WIKI_ID');
	const scopeToken = read(env, 'FEISHU_WIKI_SCOPE_TOKEN') || read(env, 'FEISHU_FOLDER_TOKEN');

	if (!appId || !appSecret) {
		throw new Error(
			'缺少 FEISHU_APP_ID / FEISHU_APP_SECRET：请在本地 .elog.env 或 GitHub Actions secrets 中配置。',
		);
	}
	if (!wikiId) {
		throw new Error('缺少 FEISHU_WIKI_ID：同步源必须是飞书知识库（space_id）。');
	}
	return { appId, appSecret, wikiId, scopeToken: scopeToken || undefined };
}
