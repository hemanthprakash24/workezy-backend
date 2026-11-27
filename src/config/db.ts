import mongoose from 'mongoose';

let mongoMemoryInstance: any = null;

export async function connectDB(uri?: string): Promise<typeof mongoose> {
  if (mongoose.connection.readyState >= 1) {
    return mongoose;
  }

  const explicitUri = uri || process.env.MONGODB_URI;

  if (explicitUri) {
    try {
      const dbName = process.env.MONGODB_DB_NAME || 'workessy';
      const conn = await mongoose.connect(explicitUri, {
        serverSelectionTimeoutMS: 4000,
        dbName,
      });
      console.log(`[MongoDB] Connected to configured database: ${conn.connection.name}`);
      return conn;
    } catch (err: any) {
      console.warn(`[MongoDB] Warning: Could not connect to explicit URI (${explicitUri}): ${err.message}`);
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
    console.error('[MongoDB] Failed to start embedded MongoDB:', embeddedErr.message);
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
