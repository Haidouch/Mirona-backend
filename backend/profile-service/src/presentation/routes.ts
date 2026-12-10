import { Router } from 'express';
import multer from 'multer';
import {
  describeHandler,
  created,
  currentUser,
  input,
  noContent,
  ok,
  page,
  requireInternalToken,
  requireRoles,
  validate,
  validationError,
  type AuthMiddleware,
} from '@mirona/shared';
import * as catalog from '../application/catalog';
import * as community from '../application/community';
import type { ProfileDeps } from '../application/deps';
import * as profiles from '../application/profiles';
import * as s from './schemas';

const MEDIA_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'video/mp4']);

// spec 4.9: uploads up to 5 MB
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: catalog.MAX_MEDIA_BYTES, files: 1 },
  fileFilter: (_req, file, done) =>
    MEDIA_TYPES.has(file.mimetype)
      ? done(null, true)
      : done(
          validationError([{ field: 'file', message: 'must be a JPEG, PNG or WebP image, or an MP4 video' }]),
        ),
});

export function createRoutes(deps: ProfileDeps, auth: AuthMiddleware): Router {
  const router = Router();
  const { authenticate, optionalAuth } = auth;
  const internal = requireInternalToken(deps.env.INTERNAL_TOKEN);

  // --- listing and the signed-in client (declared before /profiles/:id) ---
  router.get('/profiles', optionalAuth, validate({ query: s.listProfilesQuery }), async (req, res) => {
    const query = input<never, typeof s.listProfilesQuery>(res).query;
    const { profiles: list, total } = await profiles.listProfiles(deps, query, query, req.user);
    page(res, list, query, total);
  });

  router.post(
    '/profiles',
    authenticate,
    requireRoles('barber', 'salon', 'admin'),
    validate({ body: s.createProfileBody }),
    async (req, res) => {
      const profile = await profiles.createProfile(
        deps,
        currentUser(req),
        input<typeof s.createProfileBody>(res).body,
      );
      created(res, `/profiles/${profile.id}`, profile);
    },
  );

  router.get('/profiles/me/client', authenticate, async (req, res) => {
    ok(res, await community.getClientProfile(deps, currentUser(req)));
  });
  router.patch('/profiles/me/client', authenticate, validate({ body: s.clientBody }), async (req, res) => {
    ok(
      res,
      await community.updateClientProfile(deps, currentUser(req), input<typeof s.clientBody>(res).body),
    );
  });
  router.put(
    '/profiles/me/favorites/:id',
    authenticate,
    validate({ params: s.idParam }),
    async (req, res) => {
      ok(
        res,
        await community.setFavorite(
          deps,
          currentUser(req),
          input<never, never, typeof s.idParam>(res).params.id,
          true,
        ),
      );
    },
  );
  router.delete(
    '/profiles/me/favorites/:id',
    authenticate,
    validate({ params: s.idParam }),
    async (req, res) => {
      ok(
        res,
        await community.setFavorite(
          deps,
          currentUser(req),
          input<never, never, typeof s.idParam>(res).params.id,
          false,
        ),
      );
    },
  );
  router.get('/profiles/me/invitations', authenticate, async (req, res) => {
    ok(res, await community.listInvitations(deps, currentUser(req)));
  });

  router.patch(
    '/profiles/reviews/:id/visibility',
    authenticate,
    requireRoles('admin'),
    validate({ params: s.idParam, body: s.reviewHiddenBody }),
    async (_req, res) => {
      const { params, body } = input<typeof s.reviewHiddenBody, never, typeof s.idParam>(res);
      await community.setReviewHidden(deps, params.id, body.hidden);
      noContent(res);
    },
  );

  // --- one profile ---
  router.get('/profiles/:id', optionalAuth, validate({ params: s.idParam }), async (req, res) => {
    ok(res, await profiles.getProfile(deps, input<never, never, typeof s.idParam>(res).params.id, req.user));
  });
  router.patch(
    '/profiles/:id',
    authenticate,
    validate({ params: s.idParam, body: s.updateProfileBody }),
    async (req, res) => {
      const { params, body } = input<typeof s.updateProfileBody, never, typeof s.idParam>(res);
      ok(res, await profiles.updateProfile(deps, currentUser(req), params.id, body));
    },
  );
  router.delete('/profiles/:id', authenticate, validate({ params: s.idParam }), async (req, res) => {
    await profiles.deleteProfile(
      deps,
      currentUser(req),
      input<never, never, typeof s.idParam>(res).params.id,
    );
    noContent(res);
  });
  router.patch(
    '/profiles/:id/moderation',
    authenticate,
    requireRoles('admin'),
    validate({ params: s.idParam, body: s.moderateBody }),
    async (_req, res) => {
      const { params, body } = input<typeof s.moderateBody, never, typeof s.idParam>(res);
      ok(res, await profiles.moderateProfile(deps, params.id, body));
    },
  );

  // --- services ---
  router.get('/profiles/:id/services', validate({ params: s.idParam }), async (_req, res) => {
    ok(res, await catalog.listServices(deps, input<never, never, typeof s.idParam>(res).params.id));
  });
  router.post(
    '/profiles/:id/services',
    authenticate,
    validate({ params: s.idParam, body: s.serviceBody }),
    async (req, res) => {
      const { params, body } = input<typeof s.serviceBody, never, typeof s.idParam>(res);
      const service = await catalog.addService(deps, currentUser(req), params.id, body);
      created(res, `/profiles/${params.id}/services/${service.id}`, service);
    },
  );
  router.patch(
    '/profiles/:id/services/:childId',
    authenticate,
    validate({ params: s.childParam, body: s.updateServiceBody }),
    async (req, res) => {
      const { params, body } = input<typeof s.updateServiceBody, never, typeof s.childParam>(res);
      ok(res, await catalog.updateService(deps, currentUser(req), params.id, params.childId, body));
    },
  );
  router.delete(
    '/profiles/:id/services/:childId',
    authenticate,
    validate({ params: s.childParam }),
    async (req, res) => {
      const { params } = input<never, never, typeof s.childParam>(res);
      await catalog.removeService(deps, currentUser(req), params.id, params.childId);
      noContent(res);
    },
  );

  // --- locations and hours ---
  router.post(
    '/profiles/:id/locations',
    authenticate,
    validate({ params: s.idParam, body: s.locationBody }),
    async (req, res) => {
      const { params, body } = input<typeof s.locationBody, never, typeof s.idParam>(res);
      const location = await catalog.addLocation(deps, currentUser(req), params.id, body);
      created(res, `/profiles/${params.id}/locations/${location.id}`, location);
    },
  );
  router.delete(
    '/profiles/:id/locations/:childId',
    authenticate,
    validate({ params: s.childParam }),
    async (req, res) => {
      const { params } = input<never, never, typeof s.childParam>(res);
      await catalog.removeLocation(deps, currentUser(req), params.id, params.childId);
      noContent(res);
    },
  );
  router.put(
    '/profiles/:id/hours',
    authenticate,
    validate({ params: s.idParam, body: s.hoursBody }),
    async (req, res) => {
      const { params, body } = input<typeof s.hoursBody, never, typeof s.idParam>(res);
      ok(res, await catalog.replaceHours(deps, currentUser(req), params.id, body));
    },
  );

  // --- media ---
  router.post(
    '/profiles/:id/media',
    authenticate,
    describeHandler(upload.single('file'), { upload: 'file' }),
    validate({ params: s.idParam, body: s.mediaBody }),
    async (req, res) => {
      const { params, body } = input<typeof s.mediaBody, never, typeof s.idParam>(res);
      const media = await catalog.addMedia(deps, currentUser(req), params.id, req.file, body.caption ?? null);
      created(res, `/profiles/${params.id}/media/${media.id}`, media);
    },
  );
  router.delete(
    '/profiles/:id/media/:childId',
    authenticate,
    validate({ params: s.childParam }),
    async (req, res) => {
      const { params } = input<never, never, typeof s.childParam>(res);
      await catalog.removeMedia(deps, currentUser(req), params.id, params.childId);
      noContent(res);
    },
  );

  // --- salon members ---
  router.post(
    '/profiles/:id/members',
    authenticate,
    validate({ params: s.idParam, body: s.inviteBody }),
    async (req, res) => {
      const { params, body } = input<typeof s.inviteBody, never, typeof s.idParam>(res);
      ok(res, await community.inviteBarber(deps, currentUser(req), params.id, body.barberId), 201);
    },
  );
  router.post(
    '/profiles/:id/members/:barberId/accept',
    authenticate,
    validate({ params: s.memberParam }),
    async (req, res) => {
      const { params } = input<never, never, typeof s.memberParam>(res);
      ok(res, await community.acceptInvitation(deps, currentUser(req), params.id, params.barberId));
    },
  );
  router.delete(
    '/profiles/:id/members/:barberId',
    authenticate,
    validate({ params: s.memberParam }),
    async (req, res) => {
      const { params } = input<never, never, typeof s.memberParam>(res);
      await community.removeMember(deps, currentUser(req), params.id, params.barberId);
      noContent(res);
    },
  );

  // --- reviews ---
  router.get(
    '/profiles/:id/reviews',
    validate({ params: s.idParam, query: s.reviewsQuery }),
    async (_req, res) => {
      const { params, query } = input<never, typeof s.reviewsQuery, typeof s.idParam>(res);
      const { reviews, total } = await community.listReviews(deps, params.id, query);
      page(res, reviews, query, total);
    },
  );
  router.post(
    '/profiles/:id/reviews',
    authenticate,
    requireRoles('client'),
    validate({ params: s.idParam, body: s.reviewBody }),
    async (req, res) => {
      const { params, body } = input<typeof s.reviewBody, never, typeof s.idParam>(res);
      const review = await community.addReview(deps, currentUser(req), params.id, body);
      created(res, `/profiles/${params.id}/reviews/${review.id}`, review);
    },
  );

  // --- other services ---
  router.get('/internal/services/:id', internal, validate({ params: s.idParam }), async (_req, res) => {
    ok(res, await profiles.internalServiceInfo(deps, input<never, never, typeof s.idParam>(res).params.id));
  });
  router.get('/internal/profiles/:id', internal, validate({ params: s.idParam }), async (_req, res) => {
    ok(res, await profiles.internalProfile(deps, input<never, never, typeof s.idParam>(res).params.id));
  });
  router.get(
    '/internal/search-documents',
    internal,
    validate({ query: s.internalPageQuery }),
    async (_req, res) => {
      const query = input<never, typeof s.internalPageQuery>(res).query;
      const { documents, total } = await profiles.internalSearchDocuments(deps, query);
      page(res, documents, query, total);
    },
  );
  return router;
}
