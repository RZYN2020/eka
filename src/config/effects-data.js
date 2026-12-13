// Decoration effects available to articles. Keep this list and
// components/effects/registry.ts in sync; the content schema and the renderer
// both read it.

/** @typedef {'ambient' | 'backdrop'} EffectLayer */

/** @type {{ name: string, layer: EffectLayer }[]} */
export const effectDefinitions = [
	{ name: 'snow', layer: 'ambient' },
	{ name: 'lushan', layer: 'backdrop' },
];

export const effectNames = effectDefinitions.map((effect) => effect.name);
