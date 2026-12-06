import fs from 'fs';
import path from 'path';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
  CreateMultipartUploadCommand,
  UploadPartCommand,
  CompleteMultipartUploadCommand,
  AbortMultipartUploadCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { getTargetEnvironment, isStrictEnvironment } from '../config/secrets.js';

export function getStorageEnvironmentPrefix(): string {
  const explicit = process.env.S3_ENV_PREFIX?.trim() || process.env.B2_ENV_PREFIX?.trim();
  if (explicit) return explicit;
  const env = getTargetEnvironment();
  if (env === 'production') return 'prod';
  if (env === 'staging') return 'staging';
  return 'dev';
}

export interface UploadedFileResult {
  storageType: 'local' | 's3';
  storagePath: string; // Key or local relative path
  publicOrSignedUrl: string;
  fileSize: number;
}

export interface IStorageService {
  uploadFile(
    fileBuffer: Buffer,
    filename: string,
    mimeType: string,
    folder?: string
  ): Promise<UploadedFileResult>;

  getDownloadUrl(storagePath: string, originalFileName?: string, expiresInSeconds?: number): Promise<string>;

  getFileStreamOrPath(storagePath: string): Promise<{ isLocal: boolean; localPath?: string; stream?: any }>;

  deleteFile(storagePath: string): Promise<boolean>;
}

/**
 * Local Disk Storage Service (Used ONLY in local development / test modes)
 */
export class LocalStorageService implements IStorageService {
  private baseDir: string;

  constructor(baseDir?: string) {
    this.baseDir = baseDir || process.env.UPLOAD_DIR || path.join(process.cwd(), 'uploads');
    if (!fs.existsSync(this.baseDir)) {
      fs.mkdirSync(this.baseDir, { recursive: true });
    }
  }

  async uploadFile(
    fileBuffer: Buffer,
    filename: string,
    mimeType: string,
    folder: string = 'resumes'
  ): Promise<UploadedFileResult> {
    const folderPath = path.join(this.baseDir, folder);
    if (!fs.existsSync(folderPath)) {
      fs.mkdirSync(folderPath, { recursive: true });
    }

    const uniqueName = `${Date.now()}-${Math.round(Math.random() * 1e9)}${path.extname(filename)}`;
    const filePath = path.join(folderPath, uniqueName);
    const relativePath = path.join(folder, uniqueName).replace(/\\/g, '/');

    await fs.promises.writeFile(filePath, fileBuffer);

    return {
      storageType: 'local',
      storagePath: relativePath,
      publicOrSignedUrl: `/uploads/${relativePath}`,
      fileSize: fileBuffer.length,
    };
  }

  async getDownloadUrl(storagePath: string): Promise<string> {
    return `/uploads/${storagePath.replace(/^\/+/, '')}`;
  }

  async getFileStreamOrPath(storagePath: string) {
    const cleanRel = storagePath.replace(/^\/?(uploads\/)?/, '');
    const fullPath = path.join(this.baseDir, cleanRel);
    return { isLocal: true, localPath: fullPath };
  }

  async deleteFile(storagePath: string): Promise<boolean> {
    try {
      const cleanRel = storagePath.replace(/^\/?(uploads\/)?/, '');
      const fullPath = path.join(this.baseDir, cleanRel);
      if (fs.existsSync(fullPath)) {
        await fs.promises.unlink(fullPath);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }
}

export interface S3CompatibleConfig {
  bucket: string;
  region: string;
  endpoint?: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle?: boolean;
  providerLabel?: string;
  uriScheme?: string;
}

const MULTIPART_THRESHOLD_BYTES = 5 * 1024 * 1024; // 5 MB
const MULTIPART_PART_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB minimum part size for S3/B2

/**
 * S3-Compatible Object Storage Service (Supports AWS S3, Backblaze B2, Cloudflare R2, MinIO)
 */
export class S3StorageService implements IStorageService {
  private s3Client: S3Client;
  private bucket: string;
  private providerLabel: string;
  private uriScheme: string;

  constructor(clientOverride?: S3Client, bucketOverride?: string, configOverride?: S3CompatibleConfig) {
    this.bucket = configOverride?.bucket || bucketOverride || process.env.AWS_S3_BUCKET || 'workessy-resumes';
    this.providerLabel = configOverride?.providerLabel || 'S3Storage';
    this.uriScheme = configOverride?.uriScheme || 's3';

    if (clientOverride) {
      this.s3Client = clientOverride;
    } else {
      const clientConfig: any = {
        region: configOverride?.region || process.env.AWS_REGION || 'ap-south-1',
        maxAttempts: 3,
        credentials: {
          accessKeyId: configOverride?.accessKeyId || process.env.AWS_ACCESS_KEY_ID || '',
          secretAccessKey: configOverride?.secretAccessKey || process.env.AWS_SECRET_ACCESS_KEY || '',
        },
      };

      const endpoint = configOverride?.endpoint || process.env.AWS_ENDPOINT;
      if (endpoint) {
        clientConfig.endpoint = endpoint;
      }
      if (configOverride?.forcePathStyle ?? (process.env.AWS_S3_FORCE_PATH_STYLE === 'true')) {
        clientConfig.forcePathStyle = true;
      }

      this.s3Client = new S3Client(clientConfig);
    }
  }

  private sanitizeFilenameForKey(filename: string): string {
    const ext = path.extname(filename).toLowerCase().replace(/[^a-z0-9.]/g, '');
    const base = path
      .basename(filename, path.extname(filename))
      .toLowerCase()
      .replace(/[^a-z0-9-_]/g, '-')
      .replace(/-+/g, '-')
      .slice(0, 40);
    return `${base || 'document'}${ext}`;
  }

  private sanitizeMetadataValue(val: string): string {
    return val.replace(/[^\x20-\x7E]/g, '_').slice(0, 200);
  }

  async uploadFile(
    fileBuffer: Buffer,
    filename: string,
    mimeType: string,
    folder: string = 'resumes'
  ): Promise<UploadedFileResult> {
    const envPrefix = getStorageEnvironmentPrefix();
    const safeName = this.sanitizeFilenameForKey(filename);
    const key = `${envPrefix}/${folder}/${Date.now()}-${Math.round(Math.random() * 1e9)}-${safeName}`;
    const metadata = {
      'original-filename': this.sanitizeMetadataValue(path.basename(filename)),
      'environment': envPrefix,
      'uploaded-at': new Date().toISOString(),
    };

    if (fileBuffer.length > MULTIPART_THRESHOLD_BYTES) {
      await this.uploadMultipart(key, fileBuffer, mimeType, metadata);
    } else {
      const command = new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: fileBuffer,
        ContentType: mimeType,
        Metadata: metadata,
        ServerSideEncryption: 'AES256',
      });
      await this.s3Client.send(command);
    }

    return {
      storageType: 's3',
      storagePath: key,
      publicOrSignedUrl: `${this.uriScheme}://${this.bucket}/${key}`,
      fileSize: fileBuffer.length,
    };
  }

  private async uploadMultipart(
    key: string,
    fileBuffer: Buffer,
    mimeType: string,
    metadata: Record<string, string>
  ): Promise<void> {
    const createCmd = new CreateMultipartUploadCommand({
      Bucket: this.bucket,
      Key: key,
      ContentType: mimeType,
      Metadata: metadata,
      ServerSideEncryption: 'AES256',
    });
    const { UploadId } = await this.s3Client.send(createCmd);
    if (!UploadId) {
      throw new Error(`[${this.providerLabel}] Failed to initiate multipart upload.`);
    }

    const parts: Array<{ ETag: string; PartNumber: number }> = [];
    try {
      let partNumber = 1;
      for (let offset = 0; offset < fileBuffer.length; offset += MULTIPART_PART_SIZE_BYTES) {
        const chunk = fileBuffer.subarray(offset, Math.min(offset + MULTIPART_PART_SIZE_BYTES, fileBuffer.length));
        const uploadRes = await this.s3Client.send(
          new UploadPartCommand({
            Bucket: this.bucket,
            Key: key,
            UploadId,
            PartNumber: partNumber,
            Body: chunk,
          })
        );
        if (!uploadRes.ETag) {
          throw new Error(`[${this.providerLabel}] Missing ETag for part ${partNumber}`);
        }
        parts.push({ ETag: uploadRes.ETag, PartNumber: partNumber });
        partNumber++;
      }

      await this.s3Client.send(
        new CompleteMultipartUploadCommand({
          Bucket: this.bucket,
          Key: key,
          UploadId,
          MultipartUpload: { Parts: parts },
        })
      );
    } catch (err) {
      try {
        await this.s3Client.send(
          new AbortMultipartUploadCommand({
            Bucket: this.bucket,
            Key: key,
            UploadId,
          })
        );
      } catch {
        // Best-effort abort
      }
      throw err;
    }
  }

  async headObject(storagePath: string) {
    const key = storagePath.replace(/^\/+/, '');
    return this.s3Client.send(
      new HeadObjectCommand({
        Bucket: this.bucket,
        Key: key,
      })
    );
  }

  async getDownloadUrl(storagePath: string, originalFileName?: string, expiresInSeconds: number = 900): Promise<string> {
    const key = storagePath.replace(/^\/+/, '');
    const boundedExpiry = Math.min(Math.max(Number(expiresInSeconds) || 900, 1), 3600);
    const safeFileName = originalFileName ? path.basename(originalFileName).replace(/"/g, '') : undefined;
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ResponseContentDisposition: safeFileName ? `attachment; filename="${safeFileName}"` : undefined,
    });

    return getSignedUrl(this.s3Client, command, { expiresIn: boundedExpiry });
  }

  async getFileStreamOrPath(storagePath: string) {
    const key = storagePath.replace(/^\/+/, '');
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
    });

    const response = await this.s3Client.send(command);
    return { isLocal: false, stream: response.Body };
  }

  async deleteFile(storagePath: string): Promise<boolean> {
    try {
      const key = storagePath.replace(/^\/+/, '');
      const command = new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: key,
      });

      await this.s3Client.send(command);
      return true;
    } catch (err: any) {
      console.warn(`[${this.providerLabel}] Delete failed for ${storagePath}: ${err.message}`);
      return false;
    }
  }
}

/**
 * Backblaze B2 Storage Adapter built on S3-Compatible API
 */
export class BackblazeB2StorageService extends S3StorageService {
  constructor(clientOverride?: S3Client, bucketOverride?: string) {
    const bucket = bucketOverride || process.env.B2_BUCKET_NAME?.trim() || '';
    const region = process.env.B2_REGION?.trim() || 'us-east-005';
    const endpoint = process.env.B2_ENDPOINT?.trim() || `https://s3.${region}.backblazeb2.com`;
    const accessKeyId = process.env.B2_KEY_ID?.trim() || '';
    const secretAccessKey = process.env.B2_APPLICATION_KEY?.trim() || '';

    super(clientOverride, bucket, {
      bucket,
      region,
      endpoint,
      accessKeyId,
      secretAccessKey,
      forcePathStyle: process.env.B2_FORCE_PATH_STYLE !== 'false',
      providerLabel: 'BackblazeB2',
      uriScheme: 'b2',
    });
  }
}

export class StorageServiceFactory {
  private static instance: IStorageService | null = null;
  private static legacyS3Instance: S3StorageService | null = null;

  static getActiveProvider(): 'b2' | 's3' | 'local' {
    const explicitProvider = process.env.STORAGE_PROVIDER?.trim().toLowerCase();
    const explicitType = process.env.STORAGE_TYPE?.trim().toLowerCase();
    const selected = explicitProvider || explicitType;

    if (selected === 'b2') return 'b2';
    if (selected === 's3') return 's3';
    if (selected === 'local') return 'local';

    if (process.env.B2_BUCKET_NAME && process.env.B2_KEY_ID && process.env.B2_APPLICATION_KEY) {
      return 'b2';
    }
    if (process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY && process.env.AWS_S3_BUCKET) {
      return 's3';
    }
    return 'local';
  }

  static getStorageService(): IStorageService {
    if (this.instance) return this.instance;

    const provider = this.getActiveProvider();
    const hasB2Config = Boolean(
      process.env.B2_BUCKET_NAME?.trim() &&
      process.env.B2_KEY_ID?.trim() &&
      process.env.B2_APPLICATION_KEY?.trim()
    );
    const hasS3Config = Boolean(
      process.env.AWS_ACCESS_KEY_ID?.trim() &&
      process.env.AWS_SECRET_ACCESS_KEY?.trim() &&
      process.env.AWS_S3_BUCKET?.trim()
    );

    if (isStrictEnvironment()) {
      if (provider === 'local' && process.env.PERSISTENT_STORAGE_ALLOWED !== 'true') {
        const envLabel = getTargetEnvironment() === 'production' ? 'Production' : 'Staging';
        throw new Error(
          `[Storage] Fatal: ${envLabel} environment requires durable object storage (Backblaze B2 or AWS S3). Ephemeral local storage is not permitted unless PERSISTENT_STORAGE_ALLOWED=true.`
        );
      }
    }

    if (provider === 'b2') {
      if (!hasB2Config) {
        throw new Error(
          '[Storage] Fatal: STORAGE_PROVIDER is set to b2 but required Backblaze B2 configuration (B2_BUCKET_NAME, B2_KEY_ID, B2_APPLICATION_KEY) is missing.'
        );
      }
      console.log(`[Storage] Initializing Backblaze B2 Storage Service (Bucket: ${process.env.B2_BUCKET_NAME})`);
      this.instance = new BackblazeB2StorageService();
    } else if (provider === 's3') {
      if (!hasS3Config && !process.env.AWS_ENDPOINT) {
        throw new Error(
          '[Storage] Fatal: STORAGE_TYPE is set to s3 but required AWS configuration (AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_S3_BUCKET) is missing.'
        );
      }
      console.log(`[Storage] Initializing AWS S3 Storage Service (Bucket: ${process.env.AWS_S3_BUCKET || 'workessy-resumes'})`);
      this.instance = new S3StorageService();
    } else {
      this.instance = new LocalStorageService();
    }

    return this.instance;
  }

  /**
   * Provides read-only fallback to legacy AWS S3 during Backblaze B2 migration
   * when both B2 and AWS S3 credentials are configured.
   */
  static getLegacyS3FallbackService(): S3StorageService | null {
    if (this.getActiveProvider() !== 'b2') return null;
    const hasAws = Boolean(
      process.env.AWS_ACCESS_KEY_ID?.trim() &&
      process.env.AWS_SECRET_ACCESS_KEY?.trim() &&
      process.env.AWS_S3_BUCKET?.trim()
    );
    if (!hasAws) return null;
    if (!this.legacyS3Instance) {
      this.legacyS3Instance = new S3StorageService();
    }
    return this.legacyS3Instance;
  }

  static setStorageService(service: IStorageService | null): void {
    this.instance = service;
  }

  static reset(): void {
    this.instance = null;
    this.legacyS3Instance = null;
  }
}
