import { Request, Response, NextFunction } from 'express';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Recursively strips MongoDB operator keys (`$...`), dotted keys (`a.b`),
 * and prototype-pollution keys from objects/arrays in-place,
 * without mutating legitimate string values (emails, passwords, JDs, URLs).
 */
export function sanitizeValue(value: unknown, depth = 0): unknown {
  if (depth > 20 || value === null || value === undefined) {
    return value;
  }

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      value[i] = sanitizeValue(value[i], depth + 1);
    }
    return value;
  }

  if (typeof value === 'object' && !(value instanceof Date) && !Buffer.isBuffer(value)) {
    const obj = value as Record<string, unknown>;
    for (const key of Object.keys(obj)) {
      if (FORBIDDEN_KEYS.has(key) || key.startsWith('$') || key.includes('.')) {
        delete obj[key];
      } else {
        obj[key] = sanitizeValue(obj[key], depth + 1);
      }
    }
    return obj;
  }

  return value;
}

/**
 * Express middleware that sanitizes req.body, req.query, and req.params
 * against NoSQL operator injection and prototype pollution.
 */
export function sanitizeNoSqlInput(req: Request, _res: Response, next: NextFunction): void {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    sanitizeValue(req.body);
  }
  if (req.query && typeof req.query === 'object') {
    sanitizeValue(req.query);
  }
  if (req.params && typeof req.params === 'object') {
    sanitizeValue(req.params);
  }
  next();
}
