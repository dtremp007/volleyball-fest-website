import { useState } from "react";
import { toast } from "sonner";
import { isAllowedImageType, MAX_IMAGE_SIZE } from "~/lib/uploads/image";
import {
  getUploadErrorMessage,
  UPLOAD_MESSAGES,
  type UploadLocale,
} from "~/lib/uploads/messages";

interface UploadedFile {
  id: string;
  name: string;
  url: string;
  size: number;
  type: string;
  uploadedAt: Date;
}

interface UseImageUploadHandlerOptions {
  onSuccess?: (file: UploadedFile) => void;
  /** Called after the error has already been shown as a toast. */
  onError?: (fileName: string, error: Error) => void;
  locale?: UploadLocale;
}

export function useImageUploadHandler(options: UseImageUploadHandlerOptions = {}) {
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);

  const { onSuccess, onError, locale = "en" } = options;

  const reportError = (file: File, code: unknown) => {
    const message = getUploadErrorMessage(locale, code);
    toast.error(message);
    onError?.(file.name, new Error(message));
    return null;
  };

  const uploadFile = async (file: File): Promise<UploadedFile | null> => {
    if (!isAllowedImageType(file.type)) return reportError(file, "invalid_type");
    if (file.size > MAX_IMAGE_SIZE) return reportError(file, "too_large");

    setUploading(true);
    setUploadProgress(0);

    // Simulate progress
    const progressInterval = setInterval(() => {
      setUploadProgress((prev) =>
        prev >= 90 ? prev : Math.min(prev + Math.random() * 20, 90),
      );
    }, 200);

    try {
      const formData = new FormData();
      formData.append("file", file);

      const response = await fetch("/api/upload-image", {
        method: "POST",
        body: formData,
      });

      if (!response.ok) {
        const body = await response.json().catch(() => null);
        return reportError(file, response.status === 413 ? "too_large" : body?.code);
      }

      setUploadProgress(100);

      const { url } = await response.json();

      const uploadedFile: UploadedFile = {
        id: crypto.randomUUID(),
        name: file.name,
        url,
        size: file.size,
        type: file.type,
        uploadedAt: new Date(),
      };

      toast.success(UPLOAD_MESSAGES[locale].success);
      onSuccess?.(uploadedFile);
      return uploadedFile;
    } catch (error) {
      console.error("Upload error:", error);
      return reportError(file, "upload_failed");
    } finally {
      clearInterval(progressInterval);
      setUploading(false);
      setUploadProgress(0);
    }
  };

  const uploadFiles = async (files: FileList | File[]): Promise<UploadedFile[]> => {
    const fileArray = Array.from(files);
    const uploadedFiles: UploadedFile[] = [];

    for (const file of fileArray) {
      const result = await uploadFile(file);
      if (result) {
        uploadedFiles.push(result);
      }
    }

    return uploadedFiles;
  };

  return {
    uploadFile,
    uploadFiles,
    uploading,
    uploadProgress,
  };
}
