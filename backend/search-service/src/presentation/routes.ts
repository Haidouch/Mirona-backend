import { Router } from 'express';
import { z } from 'zod';
import { input, ok, pageQuery, requireRoles, validate, type AuthMiddleware } from '@mirona/shared';
import { reindexAll, type SearchDeps } from '../application/indexer';
import { autocomplete, search } from '../application/query';
import type { SearchEnv } from '../config/env';

const csvList = z
  .string()
  .transform((value) =>
    value
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
  )
  .pipe(z.array(z.string().max(40)).max(10));

const searchQuery = pageQuery
  .extend({
    q: z.string().trim().min(1).max(100).optional(),
    lat: z.coerce.number().min(-90).max(90).optional(),
    lon: z.coerce.number().min(-180).max(180).optional(),
    radius: z.coerce.number().positive().max(200).default(10),
    type: z.enum(['barber', 'salon']).optional(),
    tags: csvList.optional(),
    service: z.string().trim().min(1).max(60).optional(),
    city: z.string().trim().min(1).max(80).optional(),
    priceMin: z.coerce.number().min(0).optional(),
    priceMax: z.coerce.number().min(0).optional(),
    minRating: z.coerce.number().min(0).max(5).optional(),
    openNow: z
      .enum(['true', 'false'])
      .transform((value) => value === 'true')
      .optional(),
    sort: z.enum(['relevance', 'distance', 'rating']).default('relevance'),
  })
  .refine((q) => (q.lat === undefined) === (q.lon === undefined), 'send both lat and lon, or neither');

const autocompleteQuery = z.object({
  q: z.string().trim().min(1).max(60),
  limit: z.coerce.number().int().min(1).max(10).default(5),
});

export function createRoutes(deps: SearchDeps & { env: SearchEnv }, auth: AuthMiddleware): Router {
  const router = Router();

  router.get('/search', validate({ query: searchQuery }), async (_req, res) => {
    const query = input<never, typeof searchQuery>(res).query;
    const { results, total, facets } = await search(deps, query, query);
    res.json({
      data: results,
      meta: { page: query.page, size: query.size, total, totalPages: Math.ceil(total / query.size) },
      facets,
    });
  });

  router.get('/search/autocomplete', validate({ query: autocompleteQuery }), async (_req, res) => {
    const { q, limit } = input<never, typeof autocompleteQuery>(res).query;
    ok(res, await autocomplete(deps, q, limit));
  });

  router.post('/search/reindex', auth.authenticate, requireRoles('admin'), async (_req, res) => {
    ok(res, await reindexAll(deps));
  });

  return router;
}
