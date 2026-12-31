export const ALLOWED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;

export type AllowedImageType = (typeof ALLOWED_IMAGE_TYPES)[number];

// Vercel rejects request bodies over ~4.5 MB before they reach the handler.
export const MAX_IMAGE_SIZE = 4 * 1024 * 1024;

export const IMAGE_EXTENSIONS: Record<AllowedImageType, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

export type UploadErrorCode =
  | "signup_closed"
  | "rate_limited"
  | "missing_file"
  | "invalid_type"
  | "too_large"
  | "upload_failed";

export function isAllowedImageType(type: string): type is AllowedImageType {
  return ALLOWED_IMAGE_TYPES.some((allowed) => allowed === type);
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff];
const RIFF = [0x52, 0x49, 0x46, 0x46];
const WEBP = [0x57, 0x45, 0x42, 0x50];

function hasBytes(bytes: Uint8Array, signature: number[], offset = 0): boolean {
  return signature.every((byte, index) => bytes[offset + index] === byte);
}

/** Identifies an image by its leading bytes, ignoring name and declared type. */
export function detectImageType(bytes: Uint8Array): AllowedImageType | null {
  if (hasBytes(bytes, PNG_SIGNATURE)) return "image/png";
  if (hasBytes(bytes, JPEG_SIGNATURE)) return "image/jpeg";
  if (hasBytes(bytes, RIFF) && hasBytes(bytes, WEBP, 8)) return "image/webp";
  return null;
}
