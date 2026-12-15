import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';
import { groups } from './navigation';

export const collections = {
  docs: defineCollection({
    loader: glob({ base: './src/content/docs', pattern: '**/*.mdx' }),
    schema: z.object({
      title: z.string().min(1),
      description: z.string().min(1),
      group: z.enum(groups),
      order: z.number().int(),
      parent: z.string().optional(),
    }),
  }),
};
