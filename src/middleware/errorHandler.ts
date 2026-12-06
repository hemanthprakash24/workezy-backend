import { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';
import { MonitoringService } from '../services/monitoringService.js';

export function errorHandler(
  err: any,
  req: Request,
  res: Response,
  next: NextFunction
) {
  console.error('[Error Handler]', {
    method: req.method,
    path: req.originalUrl,
    name: err?.name,
    statusCode: err?.statusCode || 500,
    message: err?.message,
  });

  if (err instanceof ZodError) {
    return res.status(400).json({
      success: false,
      message: 'Validation failed',
      errors: err.issues.map((e) => ({
        field: e.path.join('.'),
        message: e.message,
      })),
    });
  }

  if (err.name === 'ValidationError') {
    return res.status(400).json({
      success: false,
      message: err.message,
    });
  }

  if (err.name === 'MulterError' || err.code === 'LIMIT_FILE_SIZE') {
    return res.status(400).json({
      success: false,
      message: err.code === 'LIMIT_FILE_SIZE' ? 'File exceeds maximum allowed limit of 10 MB.' : err.message,
    });
  }

  if (err.code === 11000) {
    const field = Object.keys(err.keyValue || {})[0] || 'field';
    return res.status(409).json({
      success: false,
      message: `A record with this ${field} already exists.`,
    });
  }

  const statusCode = err.statusCode || 500;
  if (statusCode >= 500) {
    MonitoringService.recordHttp5xx({
      method: req.method,
      path: req.originalUrl,
      name: err?.name,
    });
  }
  const isProd = process.env.NODE_ENV === 'production';
  const safeMessage =
    statusCode >= 500 && isProd
      ? 'Internal server error occurred.'
      : err.message || 'Internal server error occurred.';

  res.status(statusCode).json({
    success: false,
    message: safeMessage,
  });
}
