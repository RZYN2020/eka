// Renders ```mermaid code blocks (Feishu exports Mermaid-backed whiteboards this
// way). The mermaid bundle is loaded lazily, so pages without such blocks pay
// nothing.

type MermaidTheme = 'default' | 'dark';
type MermaidApi = typeof import('mermaid').default;

const SOURCE_ATTRIBUTE = 'data-mermaid-source';
let index = 0;

function currentTheme(): MermaidTheme {
	return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'default';
}

async function loadMermaid(): Promise<MermaidApi> {
	const { default: mermaid } = await import('mermaid');
	mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: currentTheme() });
	return mermaid;
}

async function render(mermaid: MermaidApi, figure: HTMLElement, source: string) {
	const { svg } = await mermaid.render(`mermaid-${index++}`, source);
	figure.innerHTML = svg;
}

async function renderMermaid() {
	const blocks = [...document.querySelectorAll<HTMLElement>('pre[data-language="mermaid"] > code')];
	const figures = [...document.querySelectorAll<HTMLElement>('figure.mermaid-figure')];
	if (!blocks.length && !figures.length) return;

	const mermaid = await loadMermaid();

	for (const code of blocks) {
		const pre = code.parentElement;
		if (!pre) continue;
		const source = code.textContent ?? '';
		const figure = document.createElement('figure');
		figure.className = 'mermaid-figure';
		figure.setAttribute(SOURCE_ATTRIBUTE, source);
		try {
			await render(mermaid, figure, source);
		} catch {
			// Keep the source code visible when Mermaid cannot parse it.
			continue;
		}
		pre.replaceWith(figure);
	}

	for (const figure of figures) {
		const source = figure.getAttribute(SOURCE_ATTRIBUTE);
		if (!source) continue;
		try {
			await render(mermaid, figure, source);
		} catch {
			// Leave the previous rendering in place.
		}
	}
}

void renderMermaid();
window.addEventListener('eka-theme-change', () => {
	void renderMermaid();
});
