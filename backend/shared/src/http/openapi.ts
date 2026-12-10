import type { Express, Request, Response } from 'express';
import type { ZodTypeAny } from 'zod';

// API documentation generated from the routes themselves: `validate` records its Zod schemas, the auth
// middlewares record who may call, and the walk below turns every Express route into an OpenAPI 3 operation.
// Nothing is written by hand except one summary per route, so the docs can't drift from the code.

const DOC = Symbol.for('mirona.openapi');

export interface HandlerDoc {
  schemas?: { params?: ZodTypeAny; query?: ZodTypeAny; body?: ZodTypeAny };
  auth?: 'required' | 'optional';
  roles?: readonly string[];
  internal?: boolean;
  // multipart upload: the name of the file field
  upload?: string;
}

// attaches documentation to a middleware (it changes nothing at run time)
export function describeHandler<T extends object>(handler: T, doc: HandlerDoc): T {
  const target = handler as T & { [DOC]?: HandlerDoc };
  target[DOC] = { ...target[DOC], ...doc };
  return handler;
}

const docOf = (handler: unknown): HandlerDoc | undefined =>
  handler ? (handler as { [DOC]?: HandlerDoc })[DOC] : undefined;

// --- what each service writes: one summary per route, keyed "METHOD /express/path" ---

export interface RouteDoc {
  summary: string;
  description?: string;
  // request headers the handler reads itself, e.g. Idempotency-Key
  headers?: { name: string; required?: boolean; description?: string }[];
}
export type RouteDocs = Record<string, string | RouteDoc>;

export interface ApiDocsOptions {
  title: string;
  description?: string;
  routes: RouteDocs;
}

// --- Zod (v3) to JSON Schema, OpenAPI 3.0 flavour, for the types the services use ---

type JsonSchema = Record<string, unknown>;
interface ZodDef {
  typeName?: string;
  [key: string]: unknown;
}
const defOf = (schema: ZodTypeAny) => (schema as unknown as { _def: ZodDef })._def;

// the schema as the client sends it: transforms and refinements are looked through
function unwrap(schema: ZodTypeAny): ZodTypeAny {
  const def = defOf(schema);
  switch (def.typeName) {
    case 'ZodEffects':
      return unwrap(def.schema as ZodTypeAny);
    case 'ZodPipeline':
      return unwrap(def.in as ZodTypeAny);
    case 'ZodBranded':
      return unwrap(def.type as ZodTypeAny);
    case 'ZodReadonly':
    case 'ZodCatch':
      return unwrap(def.innerType as ZodTypeAny);
    default:
      return schema;
  }
}

export function zodToJsonSchema(schema: ZodTypeAny): JsonSchema {
  const def = defOf(schema);
  const checks =
    (def.checks as { kind: string; value?: number; inclusive?: boolean; regex?: RegExp }[]) ?? [];
  switch (def.typeName) {
    case 'ZodString': {
      const out: JsonSchema = { type: 'string' };
      for (const check of checks) {
        if (check.kind === 'min') out.minLength = check.value;
        else if (check.kind === 'max') out.maxLength = check.value;
        else if (check.kind === 'length') out.minLength = out.maxLength = check.value;
        else if (check.kind === 'email') out.format = 'email';
        else if (check.kind === 'url') out.format = 'uri';
        else if (check.kind === 'uuid') out.format = 'uuid';
        else if (check.kind === 'datetime') out.format = 'date-time';
        else if (check.kind === 'regex' && check.regex) out.pattern = check.regex.source;
      }
      return out;
    }
    case 'ZodNumber': {
      const out: JsonSchema = { type: checks.some((c) => c.kind === 'int') ? 'integer' : 'number' };
      for (const check of checks) {
        if (check.kind === 'min') {
          out.minimum = check.value;
          if (check.inclusive === false) out.exclusiveMinimum = true;
        } else if (check.kind === 'max') {
          out.maximum = check.value;
          if (check.inclusive === false) out.exclusiveMaximum = true;
        } else if (check.kind === 'multipleOf') out.multipleOf = check.value;
      }
      return out;
    }
    case 'ZodBigInt':
      return { type: 'integer' };
    case 'ZodBoolean':
      return { type: 'boolean' };
    case 'ZodDate':
      return { type: 'string', format: 'date-time' };
    case 'ZodEnum':
      return { type: 'string', enum: def.values as string[] };
    case 'ZodNativeEnum':
      return { enum: Object.values(def.values as object) };
    case 'ZodLiteral':
      return { enum: [def.value] };
    case 'ZodArray': {
      const out: JsonSchema = { type: 'array', items: zodToJsonSchema(def.type as ZodTypeAny) };
      const min = def.minLength as { value: number } | null;
      const max = def.maxLength as { value: number } | null;
      const exact = def.exactLength as { value: number } | null;
      if (min) out.minItems = min.value;
      if (max) out.maxItems = max.value;
      if (exact) out.minItems = out.maxItems = exact.value;
      return out;
    }
    case 'ZodTuple':
      return { type: 'array', items: {} };
    case 'ZodObject': {
      const shape = (def.shape as () => Record<string, ZodTypeAny>)();
      const properties: Record<string, JsonSchema> = {};
      const required: string[] = [];
      for (const [key, value] of Object.entries(shape)) {
        properties[key] = zodToJsonSchema(value);
        if (!value.isOptional()) required.push(key);
      }
      return {
        type: 'object',
        properties,
        ...(required.length && { required }),
        ...(def.unknownKeys === 'strict' && { additionalProperties: false }),
      };
    }
    case 'ZodRecord':
      return { type: 'object', additionalProperties: zodToJsonSchema(def.valueType as ZodTypeAny) };
    case 'ZodUnion':
    case 'ZodDiscriminatedUnion':
      return { anyOf: [...(def.options as Iterable<ZodTypeAny>)].map(zodToJsonSchema) };
    case 'ZodIntersection':
      return { allOf: [zodToJsonSchema(def.left as ZodTypeAny), zodToJsonSchema(def.right as ZodTypeAny)] };
    case 'ZodOptional':
      return zodToJsonSchema(def.innerType as ZodTypeAny);
    case 'ZodNullable':
      return { ...zodToJsonSchema(def.innerType as ZodTypeAny), nullable: true };
    case 'ZodDefault': {
      const inner = zodToJsonSchema(def.innerType as ZodTypeAny);
      const value = (def.defaultValue as () => unknown)();
      return value instanceof Date ? inner : { ...inner, default: value };
    }
    case 'ZodLazy':
      return {};
    case 'ZodEffects':
    case 'ZodPipeline':
    case 'ZodBranded':
    case 'ZodReadonly':
    case 'ZodCatch':
      return zodToJsonSchema(unwrap(schema));
    default:
      // ZodAny, ZodUnknown and anything exotic: no constraint
      return {};
  }
}

// the fields of an object schema (query strings and path parameters are objects)
function fieldsOf(schema: ZodTypeAny | undefined): [string, ZodTypeAny][] {
  if (!schema) return [];
  const inner = unwrap(schema);
  const def = defOf(inner);
  if (def.typeName !== 'ZodObject') return [];
  return Object.entries((def.shape as () => Record<string, ZodTypeAny>)());
}

// --- the routes of an Express 5 app ---

interface Layer {
  route?: { path: string; methods: Record<string, boolean>; stack: { handle: unknown }[] };
  handle: unknown;
  rawPath?: unknown;
  slash?: boolean;
}

export interface DocumentedRoute {
  method: string;
  // Express syntax: /bookings/:id
  path: string;
  doc: HandlerDoc;
}

function mergeDocs(docs: (HandlerDoc | undefined)[]): HandlerDoc {
  const merged: HandlerDoc = {};
  for (const doc of docs) {
    if (!doc) continue;
    if (doc.schemas) merged.schemas = { ...merged.schemas, ...doc.schemas };
    if (doc.auth === 'required' || (doc.auth === 'optional' && !merged.auth)) merged.auth = doc.auth;
    if (doc.roles) merged.roles = doc.roles;
    if (doc.internal) merged.internal = true;
    if (doc.upload) merged.upload = doc.upload;
  }
  return merged;
}

export function collectRoutes(app: Express): DocumentedRoute[] {
  const routes: DocumentedRoute[] = [];
  const walk = (stack: Layer[], prefix: string, inherited: { prefix: string; doc: HandlerDoc }[]) => {
    const scoped = [...inherited];
    for (const layer of stack) {
      const ownPath = typeof layer.rawPath === 'string' && !layer.slash ? layer.rawPath : '';
      if (layer.route) {
        const path = `${prefix}${layer.route.path}`;
        const applies = scoped.filter((use) => path === use.prefix || path.startsWith(`${use.prefix}/`));
        const doc = mergeDocs([
          ...applies.map((use) => use.doc),
          ...layer.route.stack.map((l) => docOf(l.handle)),
        ]);
        for (const method of Object.keys(layer.route.methods)) {
          if (method !== '_all') routes.push({ method: method.toUpperCase(), path, doc });
        }
      } else if (Array.isArray((layer.handle as { stack?: unknown }).stack)) {
        // a mounted router
        walk((layer.handle as { stack: Layer[] }).stack, `${prefix}${ownPath}`, scoped);
      } else {
        // router.use('/bookings', authenticate): applies to the routes declared after it
        const doc = docOf(layer.handle);
        if (doc) scoped.push({ prefix: `${prefix}${ownPath}`, doc });
      }
    }
  };
  walk((app as unknown as { router: { stack: Layer[] } }).router.stack, '', []);
  return routes;
}

const keyOf = (route: { method: string; path: string }) => `${route.method} ${route.path}`;
// the docs themselves and the operational endpoints of createServiceApp (the gateway doesn't expose them)
const SKIPPED = /^GET \/(openapi\.json|docs|health$|ready$|metrics$)/;

// For tests: routes without a summary, and summaries of routes that don't exist (renamed or removed).
export function checkRouteDocs(app: Express, docs: RouteDocs) {
  const actual = collectRoutes(app)
    .map(keyOf)
    .filter((key) => !SKIPPED.test(key));
  return {
    undocumented: actual.filter((key) => !(key in docs)),
    unknown: Object.keys(docs).filter((key) => !actual.includes(key)),
  };
}

// --- the OpenAPI document ---

const errorResponse = {
  description: 'Error: `{ "error": { "code", "message", "details"?, "requestId" } }`',
  content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
};

export function buildOpenApiDocument(app: Express, service: string, options: ApiDocsOptions) {
  const paths: Record<string, Record<string, unknown>> = {};

  for (const route of collectRoutes(app)) {
    const key = keyOf(route);
    if (SKIPPED.test(key)) continue;
    const meta: RouteDoc =
      typeof options.routes[key] === 'string'
        ? { summary: options.routes[key] as string }
        : ((options.routes[key] as RouteDoc | undefined) ?? { summary: key });
    const { doc } = route;
    const openApiPath = route.path.replace(/:(\w+)/g, '{$1}');
    const segment = route.path.split('/')[1] ?? '';

    const pathParams = [...route.path.matchAll(/:(\w+)/g)].map((match) => match[1]!);
    const paramSchemas = new Map(fieldsOf(doc.schemas?.params));
    const parameters: Record<string, unknown>[] = [
      ...pathParams.map((name) => ({
        name,
        in: 'path',
        required: true,
        schema: paramSchemas.has(name) ? zodToJsonSchema(paramSchemas.get(name)!) : { type: 'string' },
      })),
      ...fieldsOf(doc.schemas?.query).map(([name, schema]) => ({
        name,
        in: 'query',
        required: !schema.isOptional(),
        schema: zodToJsonSchema(schema),
        ...(schema.description && { description: schema.description }),
      })),
      ...(meta.headers ?? []).map((header) => ({
        name: header.name,
        in: 'header',
        required: header.required ?? false,
        schema: { type: 'string' },
        ...(header.description && { description: header.description }),
      })),
    ];

    let requestBody: Record<string, unknown> | undefined;
    if (doc.upload) {
      const fields = doc.schemas?.body ? zodToJsonSchema(doc.schemas.body) : {};
      requestBody = {
        required: true,
        content: {
          'multipart/form-data': {
            schema: {
              type: 'object',
              required: [doc.upload],
              properties: {
                [doc.upload]: { type: 'string', format: 'binary' },
                ...((fields.properties as object | undefined) ?? {}),
              },
            },
          },
        },
      };
    } else if (doc.schemas?.body) {
      requestBody = {
        required: !doc.schemas.body.isOptional(),
        content: { 'application/json': { schema: zodToJsonSchema(doc.schemas.body) } },
      };
    }

    const notes = [
      meta.description,
      doc.roles?.length ? `**Roles:** ${doc.roles.join(', ')}.` : undefined,
      doc.internal
        ? '**Internal:** for the other services only, with the `x-internal-token` header; the gateway does not expose it.'
        : undefined,
    ].filter(Boolean);

    const item = (paths[openApiPath] ??= {});
    item[route.method.toLowerCase()] = {
      tags: [doc.internal ? 'internal' : segment.replace(/^\./, '') || service],
      summary: meta.summary,
      ...(notes.length && { description: notes.join('\n\n') }),
      ...(parameters.length && { parameters }),
      ...(requestBody && { requestBody }),
      security: doc.internal
        ? [{ internalToken: [] }]
        : doc.auth === 'required'
          ? [{ bearerAuth: [] }]
          : doc.auth === 'optional'
            ? [{}, { bearerAuth: [] }]
            : [],
      responses: {
        '2XX': {
          description:
            'Success: `{ "data": ... }` (lists add `"meta"`); some actions answer 204 with no body',
        },
        default: errorResponse,
      },
    };
  }

  return {
    openapi: '3.0.3',
    info: {
      title: options.title,
      version: '1.0.0',
      ...(options.description && { description: options.description }),
    },
    servers: [{ url: '/api', description: 'Through the API gateway' }],
    paths,
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description: 'Access token from POST /auth/login',
        },
        internalToken: { type: 'apiKey', in: 'header', name: 'x-internal-token' },
      },
      schemas: {
        Error: {
          type: 'object',
          properties: {
            error: {
              type: 'object',
              required: ['code', 'message'],
              properties: {
                code: { type: 'string', example: 'VALIDATION_ERROR' },
                message: { type: 'string' },
                details: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: { field: { type: 'string' }, message: { type: 'string' } },
                  },
                },
                requestId: { type: 'string' },
              },
            },
          },
        },
      },
    },
  };
}

// --- Swagger UI ---

const SWAGGER_UI = 'https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.17.14';

const page = (title: string) => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  <link rel="stylesheet" href="${SWAGGER_UI}/swagger-ui.css">
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="${SWAGGER_UI}/swagger-ui-bundle.js"></script>
  <script src="init.js"></script>
</body>
</html>`;

// Through the gateway (/docs/<service>/) calls go to /api; on the service's own port, to the service itself.
const initScript = `fetch('openapi.json')
  .then(function (res) { return res.json(); })
  .then(function (spec) {
    var throughGateway = /^\\/docs\\/[^/]+\\/$/.test(window.location.pathname);
    spec.servers = throughGateway
      ? [{ url: window.location.origin + '/api', description: 'API gateway' }]
      : [{ url: window.location.origin, description: 'This service directly' }];
    window.ui = SwaggerUIBundle({ spec: spec, dom_id: '#swagger-ui', persistAuthorization: true, tryItOutEnabled: true });
  });
`;

const CSP = [
  "default-src 'self'",
  `script-src 'self' https://cdn.jsdelivr.net`,
  `style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net`,
  `img-src 'self' data: https://cdn.jsdelivr.net`,
  "connect-src 'self'",
  "frame-ancestors 'none'",
].join('; ');

// GET /docs/ (Swagger UI), /docs/openapi.json and /openapi.json. The document is built on first use,
// once every route is registered.
export function mountApiDocs(app: Express, service: string, options: ApiDocsOptions): void {
  let document: ReturnType<typeof buildOpenApiDocument> | undefined;
  const spec = (_req: Request, res: Response) => {
    document ??= buildOpenApiDocument(app, service, options);
    res.json(document);
  };
  app.get('/openapi.json', spec);
  app.get('/docs/openapi.json', spec);
  // Express matches /docs and /docs/ alike; the page needs the slash so its relative links resolve
  app.get('/docs', (req, res) => {
    if (!req.originalUrl.split('?')[0]!.endsWith('/')) {
      res.redirect(301, 'docs/');
      return;
    }
    res.setHeader('Content-Security-Policy', CSP);
    res.type('html').send(page(options.title));
  });
  app.get('/docs/init.js', (_req, res) => {
    res.type('application/javascript').send(initScript);
  });
}
