import { randomUUID } from 'node:crypto';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import type { Logger } from 'pino';
import { pinoHttp } from 'pino-http';
import { collectDefaultMetrics, Histogram, Registry } from 'prom-client';
import { runWithContext } from '../context';
import { errorHandler, notFoundHandler } from './errorHandler';
import { mountApiDocs, type ApiDocsOptions } from './openapi';

export interface ServiceAppOptions {
  name: string;
  logger: Logger;
  trustProxy?: number;
  corsOrigins?: string[];
  // readiness: e.g. a database ping
  ready?: () => Promise<void>;
  // routes that need the raw body (Stripe webhooks) are mounted before the JSON parser
  beforeJson?: (app: Express) => void;
  // API documentation (Swagger UI at /docs/), generated from the routes; omit to turn it off
  docs?: ApiDocsOptions;
}

const requestId = (header: string | string[] | undefined) =>
  typeof header === 'string' && /^[\w-]{8,64}$/.test(header) ? header : randomUUID();

function cors(origins: string[]) {
  const allowed = new Set(origins);
  return (req: Request, res: Response, next: NextFunction) => {
    const origin = req.header('origin');
    if (origin && allowed.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Expose-Headers', 'Location, X-Request-Id, RateLimit, Retry-After');
    }
    if (req.method === 'OPTIONS' && origin && allowed.has(origin)) {
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Authorization, Content-Type, Idempotency-Key, X-Request-Id',
      );
      res.setHeader('Access-Control-Max-Age', '86400');
      res.status(204).end();
      return;
    }
    next();
  };
}

// Common setup for every service: request ids, logs, security headers, metrics, health checks.
// Mount the service's routes on the returned app, then call `finishApp`.
export function createServiceApp(options: ServiceAppOptions): Express {
  const app = express();
  app.set('trust proxy', options.trustProxy ?? 1);
  app.disable('x-powered-by');

  const registry = new Registry();
  registry.setDefaultLabels({ service: options.name });
  collectDefaultMetrics({ register: registry });
  const duration = new Histogram({
    name: 'http_request_duration_seconds',
    help: 'HTTP request duration',
    labelNames: ['method', 'route', 'status'],
    buckets: [0.01, 0.05, 0.1, 0.2, 0.5, 1, 2, 5],
    registers: [registry],
  });

  app.use(
    pinoHttp({
      logger: options.logger,
      genReqId: (req, res) => {
        const id = requestId(req.headers['x-request-id']);
        res.setHeader('X-Request-Id', id);
        return id;
      },
      autoLogging: { ignore: (req) => ['/health', '/ready', '/metrics'].includes(req.url ?? '') },
    }),
  );
  app.use((req, _res, next) => runWithContext({ requestId: String(req.id) }, next));
  app.use((req, res, next) => {
    const end = duration.startTimer();
    res.on('finish', () => {
      const route = req.route ? `${req.baseUrl}${String(req.route.path)}` : 'unmatched';
      end({ method: req.method, route, status: String(res.statusCode) });
    });
    next();
  });
  app.use(helmet());
  if (options.corsOrigins?.length) app.use(cors(options.corsOrigins));

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });
  app.get('/ready', async (_req, res) => {
    try {
      await options.ready?.();
      res.json({ status: 'ready' });
    } catch {
      res.status(503).json({ status: 'unavailable' });
    }
  });
  // scraped by Prometheus on the internal network; the gateway doesn't expose it
  app.get('/metrics', async (_req, res) => {
    res.type(registry.contentType).send(await registry.metrics());
  });

  if (options.docs) mountApiDocs(app, options.name, options.docs);

  options.beforeJson?.(app);
  app.use(express.json({ limit: '100kb' }));
  return app;
}

export function finishApp(app: Express): Express {
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
