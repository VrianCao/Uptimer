import { createMiddleware } from 'hono/factory';

import type { Env } from '../env';
import { hasValidAdminBearer } from './admin-token';
import { AppError } from './errors';

export function hasValidAdminTokenRequest(input: {
  env: Pick<Env, 'ADMIN_TOKEN'>;
  req: { header(name: string): string | undefined };
}): boolean {
  return hasValidAdminBearer(input.req.header('authorization'), input.env.ADMIN_TOKEN);
}

export const requireAdmin = createMiddleware<{ Bindings: Env }>(async (c, next) => {
  const token = c.env.ADMIN_TOKEN;
  if (!token) {
    throw new AppError(500, 'INTERNAL', 'Admin token not configured');
  }

  if (!hasValidAdminTokenRequest(c)) {
    throw new AppError(401, 'UNAUTHORIZED', 'Unauthorized');
  }

  await next();
});
