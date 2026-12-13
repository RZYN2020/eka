import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';
import { effectNames } from './config/effects';
import { categories } from './config/taxonomy';

const writing = defineCollection({
	loader: glob({ pattern: '**/*.{md,mdx}', base: './src/content/writing' }),
	schema: z
		.object({
			title: z.string(),
			description: z.string().default(''),
			publishedAt: z.coerce.date().optional(),
			updatedAt: z.coerce.date().optional(),
			category: z.string(),
			subcategories: z.array(z.string()).default([]),
			tags: z.array(z.string()).default([]),
			order: z.number().default(999),
			draft: z.boolean().default(false),
			toc: z.boolean().default(true),
			imageCaptions: z.boolean().default(false),
			neodbIds: z.array(z.string()).default([]),
			effects: z.array(z.enum(effectNames as [string, ...string[]])).default([]),
		})
		.superRefine((entry, context) => {
			const category = categories.find((candidate) => candidate.name === entry.category);
			if (!category) {
				context.addIssue({
					code: 'custom',
					path: ['category'],
					message: `Unknown category "${entry.category}".`,
				});
				return;
			}

			for (const [index, subcategory] of entry.subcategories.entries()) {
				if (!(category.subcategories as readonly string[]).includes(subcategory)) {
					context.addIssue({
						code: 'custom',
						path: ['subcategories', index],
						message: `"${subcategory}" is not a child of "${entry.category}".`,
					});
				}
			}
		}),
});

const pages = defineCollection({
	loader: glob({ pattern: '**/*.{md,mdx}', base: './src/content/pages' }),
	schema: z.object({ description: z.string().default('') }),
});

export const collections = { writing, pages };
