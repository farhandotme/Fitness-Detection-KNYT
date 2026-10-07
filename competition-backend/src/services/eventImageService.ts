import { nanoid } from "nanoid";
import { cloudinary } from "../config/cloudinary.js";
import { env } from "../config/env.js";
import { logger } from "../config/logger.js";
import { AppError } from "../utils/errors.js";
import { deleteLocalImage, saveLocalImage } from "./localUploadService.js";

const EVENT_IMAGE_TRANSFORMATION = "c_fill,g_auto,w_1600,h_900,q_auto,f_auto";
export const MAX_EVENT_IMAGES = 3;
export const MAX_EVENT_IMAGE_BYTES = 10 * 1024 * 1024;

export type EventImageUploadSignature =
  | {
      storage: "cloudinary";
      cloudName: string;
      apiKey: string;
      timestamp: number;
      signature: string;
      publicId: string;
      transformation: string;
    }
  | {
      storage: "local";
      uploadUrl: string;
    };

function assertConfigured(): void {
  if (env.UPLOAD_STORAGE === "cloudinary" && !env.cloudinaryConfigured) {
    throw new AppError(
      "EVENT_IMAGE_UPLOADS_DISABLED",
      "Cloudinary upload storage is selected but CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET are missing.",
      503,
    );
  }
}

export function createEventImageUploadSignature(): EventImageUploadSignature {
  assertConfigured();

  if (env.UPLOAD_STORAGE === "local") {
    return {
      storage: "local",
      uploadUrl: "/api/admin/events/image-upload",
    };
  }

  const timestamp = Math.round(Date.now() / 1000);
  const publicId = `${env.CLOUDINARY_EVENT_IMAGE_FOLDER}/${nanoid(16)}`;
  const paramsToSign = {
    public_id: publicId,
    timestamp,
    transformation: EVENT_IMAGE_TRANSFORMATION,
  };
  const signature = cloudinary.utils.api_sign_request(
    paramsToSign,
    env.CLOUDINARY_API_SECRET!,
  );

  return {
    storage: "cloudinary",
    cloudName: env.CLOUDINARY_CLOUD_NAME!,
    apiKey: env.CLOUDINARY_API_KEY!,
    timestamp,
    signature,
    publicId,
    transformation: EVENT_IMAGE_TRANSFORMATION,
  };
}

export async function uploadLocalEventImage(
  buffer: Buffer,
  mimetype: string,
): Promise<{ url: string; publicId: string }> {
  if (env.UPLOAD_STORAGE !== "local") {
    throw new AppError("LOCAL_UPLOADS_DISABLED", "Local uploads are disabled", 400);
  }
  if (!mimetype.startsWith("image/")) {
    throw AppError.badRequest("Please upload an image file");
  }
  if (buffer.byteLength > MAX_EVENT_IMAGE_BYTES) {
    throw AppError.badRequest("That image is too large (10MB max)");
  }
  return saveLocalImage("events", buffer, mimetype);
}

function isOurEventImagePublicId(publicId: string): boolean {
  return env.UPLOAD_STORAGE === "local"
    ? /^local\/events\/[A-Za-z0-9_-]{10,64}$/.test(publicId)
    : publicId.startsWith(`${env.CLOUDINARY_EVENT_IMAGE_FOLDER}/`);
}

export async function deleteEventImage(publicId: string): Promise<void> {
  assertConfigured();
  if (!isOurEventImagePublicId(publicId)) {
    throw AppError.forbidden("Not an event image this server manages");
  }
  if (env.UPLOAD_STORAGE === "local") {
    await deleteLocalImage(publicId);
    return;
  }
  await cloudinary.uploader.destroy(publicId, { resource_type: "image" });
}

export function deleteEventImageBestEffort(publicId: string | null | undefined): void {
  if (!publicId) return;
  if (env.UPLOAD_STORAGE === "local") {
    void deleteLocalImage(publicId).catch((err) => {
      logger.warn({ err, publicId }, "failed to delete local event image (non-fatal)");
    });
    return;
  }
  if (!env.cloudinaryConfigured || !isOurEventImagePublicId(publicId)) return;
  cloudinary.uploader
    .destroy(publicId, { resource_type: "image" })
    .catch((err) => {
      logger.warn({ err, publicId }, "failed to delete event image from Cloudinary (non-fatal)");
    });
}
