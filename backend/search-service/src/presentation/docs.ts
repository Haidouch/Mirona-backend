import type { ApiDocsOptions } from '@mirona/shared';

// One summary per route; parameters, bodies, security and roles come from the routes themselves.
export const apiDocs: ApiDocsOptions = {
  title: 'Mirona · search-service',
  description:
    'Search for barbers and salons (spec 7): text (accents ignored, prefixes, typos), filters, distance, ' +
    'facets and autocomplete.',
  routes: {
    'GET /search': {
      summary: 'Search barbers and salons',
      description:
        'Sorted by `relevance` (sponsored first), `distance` (needs `lat` and `lon`) or `rating`. ' +
        'The answer adds `facets`: counts by type, tag and starting price.',
    },
    'GET /search/autocomplete': 'Suggestions while typing: profile names, tags and services',
    'POST /search/reindex': 'Rebuild the whole index from profile-service',
  },
};
