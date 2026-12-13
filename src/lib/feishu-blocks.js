// Feishu exports some rich blocks as custom HTML tags (callout, grid, column,
// whiteboard). This rehype transform turns them into semantic elements the site
// styles, and downgrades blocks that cannot be represented to a readable note.

function element(tagName, properties, children = []) {
	return { type: 'element', tagName, properties, children };
}

function text(value) {
	return { type: 'text', value };
}

function property(node, name) {
	const properties = node.properties ?? {};
	return properties[name] ?? properties[name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())];
}

export function transformFeishuBlocks(tree) {
	function visit(node) {
		for (const child of node.children ?? []) {
			if (child.type !== 'element') {
				visit(child);
				continue;
			}

			if (child.tagName === 'callout') {
				const emoji = String(property(child, 'emoji') ?? '💡');
				child.tagName = 'aside';
				child.properties = { className: ['callout'] };
				child.children.unshift(
					element('span', { className: ['callout__emoji'], ariaHidden: 'true' }, [text(emoji)]),
				);
			} else if (child.tagName === 'grid') {
				child.tagName = 'div';
				child.properties = { className: ['feishu-grid'] };
			} else if (child.tagName === 'column') {
				const ratio = Number(property(child, 'width-ratio'));
				child.tagName = 'div';
				child.properties = {
					className: ['feishu-grid__column'],
					style: Number.isFinite(ratio) && ratio > 0 ? `flex:${ratio} 1 0%` : undefined,
				};
			} else if (child.tagName === 'whiteboard') {
				child.tagName = 'p';
				child.properties = { className: ['feishu-block-missing'] };
				child.children = [text('飞书画板（快照不可用）')];
			}

			visit(child);
		}
	}

	visit(tree);
	return tree;
}
