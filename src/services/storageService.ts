import fs from 'fs';
import path from 'path';
import { S3Client, PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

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
}

export class LocalStorageService implements IStorageService {
  private uploadDir: string;

  constructor(uploadDir?: string) {
    this.uploadDir = uploadDir || process.env.UPLOAD_DIR || path.join(process.cwd(), 'uploads');
    if (!fs.existsSync(this.uploadDir)) {
      fs.mkdirSync(this.uploadDir, { recursive: true });
    }
  }

  async uploadFile(
    fileBuffer: Buffer,
    filename: string,
    mimeType: string,
    folder: string = 'resumes'
  ): Promise<UploadedFileResult> {
    const targetDir = path.join(this.uploadDir, folder);
    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }

    const uniqueName = `${Date.now()}-${Math.round(Math.random() * 1e9)}${path.extname(filename)}`;
    const fullPath = path.join(targetDir, uniqueName);
    await fs.promises.writeFile(fullPath, fileBuffer);

    const relativeStoragePath = `/uploads/${folder}/${uniqueName}`;
    return {
      storageType: 'local',
      storagePath: relativeStoragePath,
      publicOrSignedUrl: relativeStoragePath,
      fileSize: fileBuffer.length,
    };
  }

  async getDownloadUrl(storagePath: string, originalFileName?: string): Promise<string> {
    return storagePath;
  }

  async getFileStreamOrPath(storagePath: string) {
    const cleanPath = storagePath.startsWith('/uploads/') ? storagePath.replace('/uploads/', '') : storagePath;
    const fullPath = path.join(this.uploadDir, cleanPath);
    if (!fs.existsSync(fullPath)) {
      throw new Error(`File not found at path: ${storagePath}`);
    }
    return { isLocal: true, localPath: fullPath };
  }
}

export class S3StorageService implements IStorageService {
  private s3Client: S3Client;
  private bucket: string;

  constructor() {
    this.bucket = process.env.AWS_S3_BUCKET || 'workessy-resumes';
    this.s3Client = new S3Client({
      region: process.env.AWS_REGION || 'ap-south-1',
      credentials: {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID || '',
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || '',
      },
    });
  }

  async uploadFile(
    fileBuffer: Buffer,
    filename: string,
    mimeType: string,
    folder: string = 'resumes'
  ): Promise<UploadedFileResult> {
    const key = `${folder}/${Date.now()}-${Math.round(Math.random() * 1e9)}${path.extname(filename)}`;
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: key,
      Body: fileBuffer,
      ContentType: mimeType,
      ServerSideEncryption: 'AES256', // Encryption at rest
    });

    await this.s3Client.send(command);

    return {
      storageType: 's3',
      storagePath: key,
      publicOrSignedUrl: `s3://${this.bucket}/${key}`,
      fileSize: fileBuffer.length,
    };
  }

  async getDownloadUrl(storagePath: string, originalFileName?: string, expiresInSeconds: number = 900): Promise<string> {
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: storagePath,
      ResponseContentDisposition: originalFileName ? `attachment; filename="${originalFileName}"` : undefined,
    });

    return getSignedUrl(this.s3Client, command, { expiresIn: expiresInSeconds });
  }

  async getFileStreamOrPath(storagePath: string) {
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: storagePath,
    });

    const response = await this.s3Client.send(command);
    return { isLocal: false, stream: response.Body };
  }
}

export class StorageServiceFactory {
  private static instance: IStorageService;

  static getStorageService(): IStorageService {
    if (this.instance) return this.instance;

    const storageType = process.env.STORAGE_TYPE?.toLowerCase();
    const hasS3Config = Boolean(process.env.AWS_ACCESS_KEY_ID && process.env.AWS_S3_BUCKET);

    if (storageType === 's3' && hasS3Config) {
      console.log(`[Storage] Initializing AWS S3 Storage Service (${process.env.AWS_S3_BUCKET})`);
      this.instance = new S3StorageService();
    } else {
      this.instance = new LocalStorageService();
    }

    return this.instance;
  }
}
