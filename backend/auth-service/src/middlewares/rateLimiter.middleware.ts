/**
 * Rate Limiting Middleware
 * Protects API from abuse and DoS attacks
 * Disabled in development mode
 */
import rateLimit from 'express-rate-limit';
import { Request, Response, NextFunction } from 'express';
import { env } from '../config/env.config';

/**
 * Skip rate limiting in development mode
 */
const skipRateLimit = env.NODE_ENV === 'development';

/**
 * General API rate limiter
 * 100 requests per 15 minutes per IP
 * Disabled in development mode
 */
export const apiLimiter = skipRateLimit
  ? (req: Request, res: Response, next: NextFunction) => next()
  : rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 100,
      message: {
        success: false,
        error: {
          message: 'Too many requests from this IP, please try again later.',
        },
      },
      standardHeaders: true,
      legacyHeaders: false,
    });

/**
 * Strict rate limiter for authentication endpoints
 * 5 requests per 15 minutes per IP
 * Disabled in development mode
 */
export const authLimiter = skipRateLimit
  ? (req: Request, res: Response, next: NextFunction) => next()
  : rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 5,
      message: {
        success: false,
        error: {
          message: 'Too many authentication attempts, please try again later.',
        },
      },
      skipSuccessfulRequests: true,
    });

/**
 * Rate limiter for contact form
 * 3 submissions per hour per IP
 * Disabled in development mode
 */
export const contactLimiter = skipRateLimit
  ? (req: Request, res: Response, next: NextFunction) => next()
  : rateLimit({
      windowMs: 60 * 60 * 1000,
      max: 3,
      message: {
        success: false,
        error: {
          message: 'Too many contact form submissions, please try again later.',
        },
      },
    });



