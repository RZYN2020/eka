import shelfDataJson from '../data/neodb/shelf.json';
import { resolveNeoDBUrl } from './neodb.js';

export { resolveNeoDBUrl };

export interface ShelfItem {
	uuid: string;
	url: string;
	category: string;
	title: string;
	cover: string;
}

export interface ShelfMark {
	createdTime: string;
	comment: string;
	ratingGrade: number | null;
	item: ShelfItem;
}

export interface ShelfReview {
	url: string;
	title: string;
	createdTime: string;
	itemUuid: string;
}

export type ShelfStatus = 'progress' | 'complete' | 'wishlist' | 'dropped';

export interface ShelfData {
	syncedAt: string | null;
	source: string;
	shelves: Record<ShelfStatus, ShelfMark[]>;
	reviews?: ShelfReview[];
}

export const shelfData = shelfDataJson as ShelfData;

export const categoryLabels: Record<string, string> = {
	book: '书籍',
	movie: '电影',
	tv: '剧集',
	performance: '演出',
};

/** Every shelf mark, grouped by item uuid (a later status wins over an older one). */
export function shelfMarks(): ShelfMark[] {
	return Object.values(shelfData.shelves).flat();
}

export function shelfMarksByIds(ids: string[]): { marks: ShelfMark[]; missing: string[] } {
	const byUuid = new Map(shelfMarks().map((mark) => [mark.item.uuid, mark]));
	const marks: ShelfMark[] = [];
	const missing: string[] = [];
	for (const id of ids) {
		const mark = byUuid.get(id);
		if (mark) marks.push(mark);
		else missing.push(id);
	}
	return { marks, missing };
}
