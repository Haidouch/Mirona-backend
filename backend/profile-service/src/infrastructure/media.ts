import { v2 as cloudinary, type UploadApiResponse } from 'cloudinary';
import { AppError } from '@mirona/shared';

export interface StoredFile {
  url: string;
  storageId: string;
  type: 'image' | 'video';
}

export interface MediaStorage {
  upload(file: { buffer: Buffer; mimetype: string }): Promise<StoredFile>;
  remove(storageId: string): Promise<void>;
}

export class CloudinaryStorage implements MediaStorage {
  constructor(
    config: { cloudName: string; apiKey: string; apiSecret: string },
    private readonly folder: string,
  ) {
    cloudinary.config({
      cloud_name: config.cloudName,
      api_key: config.apiKey,
      api_secret: config.apiSecret,
      secure: true,
    });
  }

  upload(file: { buffer: Buffer; mimetype: string }): Promise<StoredFile> {
    const resourceType = file.mimetype.startsWith('video/') ? 'video' : 'image';
    return new Promise((resolve, reject) => {
      cloudinary.uploader
        .upload_stream(
          {
            folder: this.folder,
            resource_type: resourceType,
            // images are resized on the CDN; the original is capped at 2000px
            ...(resourceType === 'image' && {
              transformation: [{ width: 2000, height: 2000, crop: 'limit' }],
            }),
          },
          (error, result?: UploadApiResponse) =>
            error || !result
              ? reject(error)
              : resolve({ url: result.secure_url, storageId: result.public_id, type: resourceType }),
        )
        .end(file.buffer);
    });
  }

  async remove(storageId: string): Promise<void> {
    await cloudinary.uploader.destroy(storageId);
  }
}

export class UnconfiguredStorage implements MediaStorage {
  async upload(): Promise<StoredFile> {
    throw new AppError(503, 'UPLOADS_UNAVAILABLE', 'Media uploads are not configured');
  }
  async remove(): Promise<void> {}
}
