import { MAX_IMAGE_SIZE, type UploadErrorCode } from "./image";

export type UploadLocale = "en" | "es";

type UploadMessages = Record<UploadErrorCode | "success", string>;

const maxSize = `${MAX_IMAGE_SIZE / 1024 / 1024} MB`;

// Public pages are in Spanish, admin pages in English.
export const UPLOAD_MESSAGES: Record<UploadLocale, UploadMessages> = {
  en: {
    success: "Image uploaded",
    signup_closed: "You don't have permission to upload images",
    rate_limited: "Too many uploads. Try again in a few minutes",
    missing_file: "No file was selected",
    invalid_type: "Use a PNG, JPEG or WebP image",
    too_large: `The image is too large (max ${maxSize})`,
    upload_failed: "The image could not be uploaded",
  },
  es: {
    success: "Imagen subida",
    signup_closed: "Las inscripciones están cerradas",
    rate_limited: "Demasiados intentos. Vuelve a intentarlo en unos minutos",
    missing_file: "No se seleccionó ningún archivo",
    invalid_type: "Usa una imagen PNG, JPEG o WebP",
    too_large: `La imagen es demasiado grande (máx. ${maxSize})`,
    upload_failed: "No se pudo subir la imagen",
  },
};

export const AVATAR_LABELS: Record<
  UploadLocale,
  { upload: string; change: string; remove: string; file: string; alt: string }
> = {
  en: {
    upload: "Upload image",
    change: "Change image",
    remove: "Remove image",
    file: "Upload image file",
    alt: "Uploaded image",
  },
  es: {
    upload: "Subir imagen",
    change: "Cambiar imagen",
    remove: "Quitar imagen",
    file: "Subir archivo de imagen",
    alt: "Imagen subida",
  },
};

/** Falls back to the generic failure for responses the handler did not write. */
export function getUploadErrorMessage(locale: UploadLocale, code: unknown): string {
  const messages = UPLOAD_MESSAGES[locale];
  return typeof code === "string" && code !== "success" && Object.hasOwn(messages, code)
    ? messages[code as UploadErrorCode]
    : messages.upload_failed;
}
