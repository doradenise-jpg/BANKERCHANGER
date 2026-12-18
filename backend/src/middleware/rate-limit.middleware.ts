import type { Request, Response, NextFunction } from 'express';
import { redis } from '../services/cache.service';
import { incrWithExpire } from '../services/redis-lua';
import { AppError } from '../utils/AppError';

export interface RateLimitOptions {
  windowMs: number;
  max: number;
  keyBy: 'ip' | 'userId';
  keyPrefix?: string;
}

export function rateLimit(opts: RateLimitOptions) {
  const windowSec = Math.ceil(opts.windowMs / 1000);

  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    const requestWithUserId = req as Request & { user?: { id: string }; userId?: string };
    const id = opts.keyBy === 'userId'
      ? requestWithUserId.user?.id ?? requestWithUserId.userId ?? req.ip
      : req.ip;

    const key = `rl:${opts.keyPrefix ?? req.path}:${id}`;

    // Use atomic Lua script to prevent race condition between INCR and EXPIRE
    const count = await incrWithExpire(redis, key, windowSec);

    if (count > opts.max) {
      const ttl = await redis.ttl(key);
      (_res as Response).set('Retry-After', String(ttl));
      return next(new AppError(429, 'Too Many Requests'));
    }

    next();
  };
}
