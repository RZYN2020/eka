import assert from 'node:assert/strict';
import { transformFeishuBlocks } from '../../src/lib/feishu-blocks.js';

const element = (tagName, properties = {}, children = []) => ({
	type: 'element',
	tagName,
	properties,
	children,
});

function sampleTree() {
	return {
		type: 'root',
		children: [
			element('callout', { emoji: '💡' }, [element('p', {}, [{ type: 'text', value: '说明' }])]),
			element('grid', {}, [
				element('column', { 'width-ratio': '0.5' }, [element('p', {}, [{ type: 'text', value: '左' }])]),
				element('column', { 'width-ratio': '0.5' }, [element('p', {}, [{ type: 'text', value: '右' }])]),
			]),
			element('whiteboard', { token: 'abc' }, []),
			element('details', {}, [element('div', {}, [{ type: 'text', value: 'html embed' }])]),
		],
	};
}

const tree = transformFeishuBlocks(sampleTree());

assert.equal(tree.children[0].tagName, 'aside', 'callout 应转换为 aside');
assert.deepEqual(tree.children[0].properties.className, ['callout'], 'callout 类名不正确');
assert.equal(tree.children[0].children[0].tagName, 'span', 'callout 表情应放在 span 中');
assert.equal(tree.children[0].children[0].children[0].value, '💡', 'callout 表情丢失');

assert.equal(tree.children[1].tagName, 'div', 'grid 应转换为 div');
assert.deepEqual(tree.children[1].properties.className, ['feishu-grid'], 'grid 类名不正确');
const columns = tree.children[1].children;
assert.deepEqual(columns[0].properties.className, ['feishu-grid__column'], 'column 类名不正确');
assert.equal(columns[0].properties.style, 'flex:0.5 1 0%', 'column 宽度比例丢失');

assert.equal(tree.children[2].tagName, 'p', 'whiteboard 应降级为提示段落');
assert.equal(tree.children[2].children[0].value, '飞书画板（快照不可用）', 'whiteboard 提示文字不正确');

assert.equal(tree.children[3].tagName, 'details', '其它原始 HTML 不应被改写');

console.log('Feishu 富文本块转换校验通过。');
