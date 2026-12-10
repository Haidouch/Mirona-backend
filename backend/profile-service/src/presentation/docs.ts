import type { ApiDocsOptions } from '@mirona/shared';

// One summary per route; parameters, bodies, security and roles come from the routes themselves.
export const apiDocs: ApiDocsOptions = {
  title: 'Mirona · profile-service',
  description:
    'Barber and salon profiles (spec 4): services and prices, locations, opening hours, media, salon members, ' +
    'reviews, client profiles and favourites.',
  routes: {
    'GET /profiles': 'List profiles: type, text, tags, city, distance, or `mine=true`',
    'POST /profiles': 'Create a barber or salon profile',
    'GET /profiles/me/client': 'My client profile',
    'PATCH /profiles/me/client': 'Update my client profile',
    'PUT /profiles/me/favorites/:id': 'Add a barber or salon to my favourites',
    'DELETE /profiles/me/favorites/:id': 'Remove a favourite',
    'GET /profiles/me/invitations': 'Salon invitations waiting for my answer (barbers)',
    'PATCH /profiles/reviews/:id/visibility': 'Hide or show a review',
    'GET /profiles/:id': 'A profile with its services, locations, hours, media and members',
    'PATCH /profiles/:id': 'Update a profile (owner or admin)',
    'DELETE /profiles/:id': 'Delete a profile (owner or admin)',
    'PATCH /profiles/:id/moderation': 'Suspend, restore or sponsor a profile',
    'GET /profiles/:id/services': 'The services and prices of a profile',
    'POST /profiles/:id/services': 'Add a service (owner)',
    'PATCH /profiles/:id/services/:childId': 'Change a service (owner)',
    'DELETE /profiles/:id/services/:childId': 'Remove a service (owner)',
    'POST /profiles/:id/locations': {
      summary: 'Add an address (owner)',
      description: 'Without `lat`/`lon` the address is geocoded when the service has a geocoder.',
    },
    'DELETE /profiles/:id/locations/:childId': 'Remove an address (owner)',
    'PUT /profiles/:id/hours': 'Replace the opening hours shown on the profile (owner)',
    'POST /profiles/:id/media': {
      summary: 'Upload a photo or video (owner)',
      description: 'JPEG, PNG, WebP or MP4, up to 5 MB. Answers 503 when Cloudinary is not configured.',
    },
    'DELETE /profiles/:id/media/:childId': 'Remove a photo or video (owner)',
    'POST /profiles/:id/members': 'Invite a barber to the salon (salon owner)',
    'POST /profiles/:id/members/:barberId/accept': 'Accept a salon invitation (the barber)',
    'DELETE /profiles/:id/members/:barberId': 'End a membership (salon owner or the barber)',
    'GET /profiles/:id/reviews': 'Reviews of a profile',
    'POST /profiles/:id/reviews': 'Review a completed booking',
    'GET /internal/services/:id': "A service with its profile's booking rules and the salon's barbers",
    'GET /internal/profiles/:id': 'Owner, type, status and salons of a profile',
    'GET /internal/search-documents': 'Every profile as a search document, by pages (search reindex)',
  },
};
