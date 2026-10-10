import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { nanoid } from "nanoid";
import { env } from "../config/env.js";
import { AppError } from "../utils/errors.js";

const ALLOWED_EXTENSIONS: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/bmp": ".bmp",
  "image/avif": ".avif",
};

function getExtension(mimetype: string): string {
  const ext = ALLOWED_EXTENSIONS[mimetype.toLowerCase()];
  if (!ext) throw AppError.badRequest("Unsupported image type");
  return ext;
}

function storageRoot(): string {
  return path.resolve(env.LOCAL_UPLOAD_DIR);
}

function assertSafeRelativePath(relativePath: string): string {
  const normalized = relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
  const root = storageRoot();
  const target = path.resolve(root, normalized);
  if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
    throw AppError.badRequest("Invalid upload path");
  }
  return target;
}

export interface LocalUploadResult {
  url: string;
  publicId: string;
}

export async function saveLocalImage(
  folder: "events" | "avatars",
  buffer: Buffer,
  mimetype: string,
): Promise<LocalUploadResult> {
  const extension = getExtension(mimetype);
  const id = nanoid(24);
  const filename = `${id}${extension}`;
  const relativePath = `${folder}/${filename}`;
  const absolutePath = assertSafeRelativePath(relativePath);

  await mkdir(path.dirname(absolutePath), { recursive: true });
  await writeFile(absolutePath, buffer, { flag: "wx" });

  const publicId = `local/${folder}/${id}`;
  const url = `/uploads/${folder}/${filename}`;
  return { url, publicId };
}

export async function deleteLocalImage(publicId: string): Promise<void> {
  const match = /^local\/(events|avatars)\/([A-Za-z0-9_-]{10,64})$/.exec(publicId);
  if (!match) throw AppError.forbidden("Not a local image this server manages");

  const folder = match[1];
  const id = match[2];
  if (folder === undefined || id === undefined) {
    throw AppError.forbidden("Not a local image this server manages");
  }
  const root = storageRoot();
  const dir = path.resolve(root, folder);
  if (!dir.startsWith(`${root}${path.sep}`)) {
    throw AppError.forbidden("Invalid local image path");
  }

  for (const ext of Object.values(ALLOWED_EXTENSIONS)) {
    const absolutePath = assertSafeRelativePath(`${folder}/${id}${ext}`);
    try {
      await unlink(absolutePath);
      return;
    } catch (error: any) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
}
