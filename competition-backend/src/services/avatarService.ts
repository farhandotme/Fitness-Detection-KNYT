import { nanoid } from "nanoid";
import { cloudinary } from "../config/cloudinary.js";
import { env } from "../config/env.js";
import { logger } from "../config/logger.js";
import { AppError } from "../utils/errors.js";
import { deleteLocalImage, saveLocalImage } from "./localUploadService.js";

const AVATAR_TRANSFORMATION = "c_fill,g_face,h_512,w_512,q_auto,f_auto";
export const MAX_AVATAR_IMAGE_BYTES = 8 * 1024 * 1024;

export type AvatarUploadSignature =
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
      "AVATAR_UPLOADS_DISABLED",
      "Cloudinary upload storage is selected but its credentials are missing.",
      503,
    );
  }
}

export function createAvatarUploadSignature(): AvatarUploadSignature {
  assertConfigured();

  if (env.UPLOAD_STORAGE === "local") {
    return { storage: "local", uploadUrl: "/api/avatars/upload" };
  }

  const timestamp = Math.round(Date.now() / 1000);
  const publicId = `${env.CLOUDINARY_AVATAR_FOLDER}/${nanoid(16)}`;
  const paramsToSign = {
    public_id: publicId,
    timestamp,
    transformation: AVATAR_TRANSFORMATION,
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
    transformation: AVATAR_TRANSFORMATION,
  };
}

export async function uploadLocalAvatar(
  buffer: Buffer,
  mimetype: string,
): Promise<{ url: string; publicId: string }> {
  if (env.UPLOAD_STORAGE !== "local") {
    throw new AppError("LOCAL_UPLOADS_DISABLED", "Local uploads are disabled", 400);
  }
  if (!mimetype.startsWith("image/")) {
    throw AppError.badRequest("Please upload an image file");
  }
  if (buffer.byteLength > MAX_AVATAR_IMAGE_BYTES) {
    throw AppError.badRequest("That image is too large (8MB max)");
  }
  return saveLocalImage("avatars", buffer, mimetype);
}

function isOurAvatarPublicId(publicId: string): boolean {
  return env.UPLOAD_STORAGE === "local"
    ? /^local\/avatars\/[A-Za-z0-9_-]{10,64}$/.test(publicId)
    : publicId.startsWith(`${env.CLOUDINARY_AVATAR_FOLDER}/`);
}

export async function deleteAvatar(publicId: string): Promise<void> {
  assertConfigured();
  if (!isOurAvatarPublicId(publicId)) {
    throw AppError.forbidden("Not an avatar image this server manages");
  }
  if (env.UPLOAD_STORAGE === "local") {
    await deleteLocalImage(publicId);
    return;
  }
  await cloudinary.uploader.destroy(publicId, { resource_type: "image" });
}

export function deleteAvatarBestEffort(publicId: string | null | undefined): void {
  if (!publicId) return;
  if (env.UPLOAD_STORAGE === "local") {
    void deleteLocalImage(publicId).catch((err) => {
      logger.warn({ err, publicId }, "failed to delete local avatar (non-fatal)");
    });
    return;
  }
  if (!env.cloudinaryConfigured || !isOurAvatarPublicId(publicId)) return;
  cloudinary.uploader
    .destroy(publicId, { resource_type: "image" })
    .catch((err) => {
      logger.warn({ err, publicId }, "failed to delete avatar from Cloudinary (non-fatal)");
    });
}
