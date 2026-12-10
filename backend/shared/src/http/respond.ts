import type { Response } from 'express';
import { z } from 'zod';

export const pageQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  size: z.coerce.number().int().min(1).max(100).default(20),
});

export type PageQuery = z.infer<typeof pageQuery>;

export const skipOf = ({ page, size }: PageQuery) => (page - 1) * size;

export interface PageMeta {
  page: number;
  size: number;
  total: number;
  totalPages: number;
}

export const ok = <T>(res: Response, data: T, status = 200) => res.status(status).json({ data });

export const created = <T>(res: Response, location: string, data: T) =>
  res.status(201).location(location).json({ data });

export const page = <T>(res: Response, data: T[], query: PageQuery, total: number) =>
  res.json({
    data,
    meta: {
      page: query.page,
      size: query.size,
      total,
      totalPages: Math.ceil(total / query.size),
    } satisfies PageMeta,
  });

export const noContent = (res: Response) => res.status(204).end();
