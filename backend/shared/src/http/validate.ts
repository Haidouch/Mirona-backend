import type { NextFunction, Request, Response } from 'express';
import type { ZodTypeAny, z } from 'zod';
import { validationError, type FieldError } from '../errors';
import { describeHandler } from './openapi';

interface Schemas {
  params?: ZodTypeAny;
  query?: ZodTypeAny;
  body?: ZodTypeAny;
}

// Parses params, query and body; the handler then reads the typed, cleaned values with `input(req)`.
// The schemas also document the route (see openapi.ts).
export const validate = (schemas: Schemas) =>
  describeHandler(
    (req: Request, res: Response, next: NextFunction): void => {
      const details: FieldError[] = [];
      const parsed: Record<string, unknown> = {};
      for (const part of ['params', 'query', 'body'] as const) {
        const schema = schemas[part];
        if (!schema) continue;
        const result = schema.safeParse(req[part] ?? {});
        if (result.success) parsed[part] = result.data;
        else
          details.push(
            ...result.error.issues.map((issue) => ({
              field: issue.path.join('.') || part,
              message: issue.message,
            })),
          );
      }
      if (details.length > 0) throw validationError(details);
      res.locals.input = { ...res.locals.input, ...parsed };
      next();
    },
    { schemas },
  );

export interface Input<P = unknown, Q = unknown, B = unknown> {
  params: P;
  query: Q;
  body: B;
}

// typed access to what `validate` parsed: input<typeof bodySchema>(res).body
export function input<
  B extends ZodTypeAny = ZodTypeAny,
  Q extends ZodTypeAny = ZodTypeAny,
  P extends ZodTypeAny = ZodTypeAny,
>(res: Response): Input<z.infer<P>, z.infer<Q>, z.infer<B>> {
  return res.locals.input as Input<z.infer<P>, z.infer<Q>, z.infer<B>>;
}
