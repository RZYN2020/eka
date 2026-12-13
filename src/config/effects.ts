import { effectDefinitions, effectNames } from './effects-data.js';

export { effectDefinitions, effectNames };

export type EffectLayer = 'ambient' | 'backdrop';

export function effectLayer(name: string): EffectLayer | undefined {
	return effectDefinitions.find((effect) => effect.name === name)?.layer;
}

export function isEffectLayerEnabled(name: string, layer: EffectLayer): boolean {
	return effectLayer(name) === layer;
}
