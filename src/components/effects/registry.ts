import LushanBackdrop from './LushanBackdrop.astro';
import Snowfall from './Snowfall.astro';

export const effectComponents: Record<string, typeof Snowfall> = {
	snow: Snowfall,
	lushan: LushanBackdrop,
};
