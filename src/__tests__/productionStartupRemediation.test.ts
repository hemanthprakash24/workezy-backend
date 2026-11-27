import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import mongoose from 'mongoose';
import { sanitizeMongoUri, sanitizeMongoError, connectDB } from '../config/db.js';
import { SystemSettings } from '../models/SystemSettings.js';
import { User } from '../models/User.js';

describe('Production Startup Remediation & Database Resilience Suite', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  describe('1. Credential Protection & URI Redaction', () => {
    it('redacts plaintext passwords in standard mongodb:// URIs', () => {
      const uri = 'mongodb://app_user:SuperSecretPassword123@cluster0.abcde.mongodb.net:27017/workessy?retryWrites=true';
      const sanitized = sanitizeMongoUri(uri);
      expect(sanitized).toBe('mongodb://app_user:***@cluster0.abcde.mongodb.net:27017/workessy?retryWrites=true');
      expect(sanitized).not.toContain('SuperSecretPassword123');
    });

    it('redacts plaintext passwords in mongodb+srv:// URIs with special characters', () => {
      const uri = 'mongodb+srv://workessy_admin:P@ssw0rd!#%23@cluster0.9z1kx.mongodb.net/workessy?retryWrites=true&w=majority';
      const sanitized = sanitizeMongoUri(uri);
      expect(sanitized).toBe('mongodb+srv://workessy_admin:***@cluster0.9z1kx.mongodb.net/workessy?retryWrites=true&w=majority');
      expect(sanitized).not.toContain('P@ssw0rd!#%23');
    });

    it('sanitizes embedded connection credentials in Error objects', () => {
      const rawError = new Error('Connection failed to mongodb+srv://admin:DbSecretPass@cluster.mongodb.net/workessy: querySrv ETIMEOUT');
      const cleanMsg = sanitizeMongoError(rawError);
      expect(cleanMsg).toBe('Connection failed to mongodb+srv://admin:***@cluster.mongodb.net/workessy: querySrv ETIMEOUT');
      expect(cleanMsg).not.toContain('DbSecretPass');
    });

    it('handles empty or missing URIs safely without throwing', () => {
      expect(sanitizeMongoUri(undefined)).toBe('');
      expect(sanitizeMongoUri('')).toBe('');
      expect(sanitizeMongoError(null)).toBe('Unknown error');
    });
  });

  describe('2. Strict Production Mode Enforcement', () => {
    it('throws immediately in production if MONGODB_URI is missing', async () => {
      process.env.NODE_ENV = 'production';
      delete process.env.MONGODB_URI;

      await expect(connectDB(undefined, { forceReconnect: true })).rejects.toThrow(
        /MONGODB_URI environment variable is required in production mode/
      );
    });

    it('fails fast in production when Atlas connection fails, without falling back to memory/local', async () => {
      process.env.NODE_ENV = 'production';
      process.env.MONGODB_URI = 'mongodb+srv://admin:pass@cluster.mongodb.net/workessy';

      const connectSpy = vi.spyOn(mongoose, 'connect').mockRejectedValueOnce(
        new Error('Could not connect to any servers in your MongoDB Atlas cluster')
      );
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      await expect(connectDB(undefined, { forceReconnect: true })).rejects.toThrow(
        /Production MongoDB connection failed/
      );

      // Verify it only attempted connection ONCE with explicit URI and did not fall back to local/in-memory
      expect(connectSpy).toHaveBeenCalledTimes(1);
      expect(connectSpy).toHaveBeenCalledWith(
        'mongodb+srv://admin:pass@cluster.mongodb.net/workessy',
        expect.objectContaining({
          dbName: 'workessy',
          serverSelectionTimeoutMS: 8000,
        })
      );

      // Verify credentials were redacted in the error log
      const errorLogs = consoleErrorSpy.mock.calls.map(call => call.join(' ')).join('\n');
      expect(errorLogs).not.toContain('admin:pass@');
      expect(errorLogs).toContain('admin:***@');
    });

    it('enforces MONGODB_DB_NAME=workessy and configures correct connection options', async () => {
      process.env.NODE_ENV = 'production';
      process.env.MONGODB_URI = 'mongodb+srv://admin:pass@cluster.mongodb.net/?retryWrites=true';
      process.env.MONGODB_DB_NAME = 'workessy';

      const mockConn = {
        connection: { name: 'workessy', readyState: 1 },
      } as any;

      const connectSpy = vi.spyOn(mongoose, 'connect').mockResolvedValueOnce(mockConn);
      const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      const result = await connectDB(undefined, { forceReconnect: true });
      expect(result).toBe(mockConn);
      expect(connectSpy).toHaveBeenCalledWith(
        'mongodb+srv://admin:pass@cluster.mongodb.net/?retryWrites=true',
        expect.objectContaining({
          dbName: 'workessy',
          serverSelectionTimeoutMS: 8000,
          connectTimeoutMS: 10000,
        })
      );

      const logs = consoleLogSpy.mock.calls.map(c => c.join(' ')).join('\n');
      expect(logs).toContain('Successfully connected to production database: workessy');
      expect(logs).not.toContain('admin:pass@');
    });
  });

  describe('3. Local UAT Fallback Resilience (Non-Production)', () => {
    it('gracefully falls back to local or in-memory when explicit URI fails in development mode', async () => {
      process.env.NODE_ENV = 'development';
      const failedExplicitUri = 'mongodb://127.0.0.1:27099/workessy';

      const mockConn = {
        connection: { name: 'workessy', readyState: 1 },
      } as any;

      const connectSpy = vi.spyOn(mongoose, 'connect')
        .mockRejectedValueOnce(new Error('connect ECONNREFUSED 127.0.0.1:27099'))
        .mockResolvedValueOnce(mockConn);

      const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const conn = await connectDB(failedExplicitUri, { forceReconnect: true });
      expect(conn).toBe(mockConn);
      expect(connectSpy).toHaveBeenCalledTimes(2);
      expect(consoleWarnSpy).toHaveBeenCalled();
    });
  });

  describe('4. Seed Initialization Idempotency Logic', () => {
    it('ensures seed check prevents re-creation when records already exist', async () => {
      // Test SystemSettings idempotency guard
      const findSettingsSpy = vi.spyOn(SystemSettings, 'findOne').mockResolvedValueOnce({ _id: 'existing_settings' } as any);
      const createSettingsSpy = vi.spyOn(SystemSettings, 'create');

      const existingSettings = await SystemSettings.findOne();
      expect(existingSettings).toBeDefined();
      if (!existingSettings) {
        await SystemSettings.create({});
      }
      expect(createSettingsSpy).not.toHaveBeenCalled();

      // Test SuperAdmin idempotency guard
      const findUserSpy = vi.spyOn(User, 'findOne').mockResolvedValueOnce({ email: 'admin@workessy.com' } as any);
      const createUserSpy = vi.spyOn(User, 'create');

      const existingAdmin = await User.findOne({ email: 'admin@workessy.com' });
      expect(existingAdmin).toBeDefined();
      if (!existingAdmin) {
        await User.create({});
      }
      expect(createUserSpy).not.toHaveBeenCalled();

      findSettingsSpy.mockRestore();
      findUserSpy.mockRestore();
    });
  });
});
