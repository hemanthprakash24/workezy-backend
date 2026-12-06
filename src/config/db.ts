import mongoose from 'mongoose';
import { isStrictEnvironment, getTargetEnvironment } from './secrets.js';

let mongoMemoryInstance: any = null;

/**
 * Redacts credentials (username, password, auth parameters) from any MongoDB URI string.
 * Example: mongodb+srv://admin:pass123@cluster.mongodb.net/workessy?retryWrites=true
 *       -> mongodb+srv://admin:***@cluster.mongodb.net/workessy?retryWrites=true
 */
export function sanitizeMongoUri(uri?: string): string {
  if (!uri) return '';
  return uri.replace(/(mongodb(?:\+srv)?:\/\/[^:]+:)(.*)(@[^/?]+)/g, '$1***$3');
}

/**
 * Strips embedded connection string credentials from error messages.
 */
export function sanitizeMongoError(error: any): string {
  if (!error) return 'Unknown error';
  const rawMsg = typeof error === 'string' ? error : (error.message || String(error));
  return sanitizeMongoUri(rawMsg);
}

export async function connectDB(uri?: string, options?: { forceReconnect?: boolean }): Promise<typeof mongoose> {
  if (!options?.forceReconnect && mongoose.connection.readyState >= 1) {
    return mongoose;
  }

  const isProduction = isStrictEnvironment();
  const activeEnv = getTargetEnvironment();
  const targetDbName = process.env.MONGODB_DB_NAME || 'workessy';
  const explicitUri = uri || process.env.MONGODB_URI;

  // 1. Strict Production/Staging Mode: MongoDB Atlas only
  if (isProduction) {
    if (!explicitUri) {
      const errMsg = `[MongoDB] Fatal: MONGODB_URI environment variable is required in ${activeEnv} mode.`;
      console.error(errMsg);
      throw new Error(errMsg);
    }

    const sanitizedUri = sanitizeMongoUri(explicitUri);
    console.log(`[MongoDB] Production mode detected. Connecting to MongoDB Atlas (${sanitizedUri}) targeting database '${targetDbName}'...`);

    try {
      const conn = await mongoose.connect(explicitUri, {
        serverSelectionTimeoutMS: 8000,
        connectTimeoutMS: 10000,
        dbName: targetDbName,
      });
      console.log(`[MongoDB] Successfully connected to production database: ${conn.connection.name}`);
      return conn;
    } catch (err: any) {
      const cleanErr = sanitizeMongoError(err);
      console.error(`[MongoDB] Fatal: Production connection to MongoDB Atlas (${sanitizedUri}) failed: ${cleanErr}`);
      // In production, strictly fail fast. Never fall back to local or in-memory MongoDB!
      throw new Error(`Production MongoDB connection failed: ${cleanErr}`);
    }
  }

  // 2. Non-Production Mode (Development, Local UAT, Testing)
  if (explicitUri) {
    try {
      const sanitizedUri = sanitizeMongoUri(explicitUri);
      console.log(`[MongoDB] Connecting to explicit database URI (${sanitizedUri}) targeting database '${targetDbName}'...`);
      const conn = await mongoose.connect(explicitUri, {
        serverSelectionTimeoutMS: 4000,
        dbName: targetDbName,
      });
      console.log(`[MongoDB] Connected to configured database: ${conn.connection.name}`);
      return conn;
    } catch (err: any) {
      console.warn(`[MongoDB] Warning: Could not connect to explicit URI (${sanitizeMongoUri(explicitUri)}): ${sanitizeMongoError(err)}`);
    }
  }

  // Next, try local standard default URI (e.g. running local mongod service)
  const defaultLocalUri = 'mongodb://127.0.0.1:27017/workessy';
  try {
    const conn = await mongoose.connect(defaultLocalUri, { serverSelectionTimeoutMS: 2000 });
    console.log(`[MongoDB] Connected to local MongoDB daemon: ${conn.connection.name}`);
    return conn;
  } catch (err: any) {
    console.log(`[MongoDB] Local MongoDB daemon on 27017 not detected.`);
  }

  // Zero-Cloud Fallback: Start embedded MongoMemoryServer for local UAT
  try {
    console.log('[MongoDB] Initializing embedded zero-cloud MongoDB instance for local UAT...');
    const { MongoMemoryServer } = await import('mongodb-memory-server');
    mongoMemoryInstance = await MongoMemoryServer.create({
      binary: {
        version: '4.4.29',
      },
      instance: {
        dbName: 'workessy',
      },
    });

    const memoryUri = mongoMemoryInstance.getUri();
    const conn = await mongoose.connect(memoryUri);
    console.log(`[MongoDB] Connected to embedded MongoDB instance: ${memoryUri}`);
    return conn;
  } catch (embeddedErr: any) {
    console.error('[MongoDB] Failed to start embedded MongoDB:', sanitizeMongoError(embeddedErr));
    throw embeddedErr;
  }
}

export async function disconnectDB(): Promise<void> {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
  if (mongoMemoryInstance) {
    await mongoMemoryInstance.stop();
    mongoMemoryInstance = null;
  }
}
