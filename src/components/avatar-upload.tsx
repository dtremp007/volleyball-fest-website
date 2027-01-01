import { CircleUserRoundIcon, XIcon } from "lucide-react";
import { useEffect } from "react";

import { Button } from "~/components/ui/button";
import { useFileUpload } from "~/hooks/use-file-upload";
import { useImageUploadHandler } from "~/hooks/use-image-upload-handler";
import { ALLOWED_IMAGE_TYPES } from "~/lib/uploads/image";
import {
  AVATAR_LABELS,
  UPLOAD_MESSAGES,
  type UploadLocale,
} from "~/lib/uploads/messages";

interface AvatarUploadProps {
  initialUrl?: string;
  onUploadSuccess?: (url: string) => void;
  locale?: UploadLocale;
  disabled?: boolean;
}

export default function AvatarUpload({
  initialUrl,
  onUploadSuccess,
  locale = "en",
  disabled = false,
}: AvatarUploadProps) {
  const labels = AVATAR_LABELS[locale];
  const [
    { files, isDragging, errors },
    {
      removeFile,
      openFileDialog,
      getInputProps,
      handleDragEnter,
      handleDragLeave,
      handleDragOver,
      handleDrop,
    },
  ] = useFileUpload({
    accept: ALLOWED_IMAGE_TYPES.join(","),
    onFilesAdded: (addedFiles) => {
      // Upload files to server when they're added
      addedFiles.forEach((fileWithPreview) => {
        if (fileWithPreview.file instanceof File) {
          uploadFile(fileWithPreview.file).then((uploaded) => {
            // Don't keep previewing an image that was never stored
            if (!uploaded) removeFile(fileWithPreview.id);
          });
        }
      });
    },
  });

  const { uploadFile, uploading, uploadProgress } = useImageUploadHandler({
    locale,
    onSuccess: (uploadedFile) => {
      onUploadSuccess?.(uploadedFile.url);
    },
  });

  // Use initial URL if no file is selected
  const previewUrl = files[0]?.preview || initialUrl || null;

  // Clear initial URL when a new file is selected
  useEffect(() => {
    if (files.length > 0 && initialUrl) {
      // The initial URL is no longer needed since we have a new file
    }
  }, [files.length, initialUrl]);

  return (
    <div className="flex flex-col items-center gap-2">
      <div className="relative inline-flex">
        {/* Drop area */}
        <button
          className="border-input hover:bg-accent/50 data-[dragging=true]:bg-accent/50 focus-visible:border-ring focus-visible:ring-ring/50 relative flex size-16 items-center justify-center overflow-hidden rounded-full border border-dashed transition-colors outline-none focus-visible:ring-[3px] has-disabled:pointer-events-none has-disabled:opacity-50 has-[img]:border-none"
          onClick={openFileDialog}
          onDragEnter={handleDragEnter}
          onDragLeave={handleDragLeave}
          onDragOver={handleDragOver}
          onDrop={handleDrop}
          data-dragging={isDragging || undefined}
          aria-label={previewUrl ? labels.change : labels.upload}
          disabled={uploading || disabled}
          type="button"
        >
          {previewUrl ? (
            <img
              className="size-full object-cover"
              src={previewUrl}
              alt={files[0]?.file?.name || labels.alt}
              width={64}
              height={64}
              style={{ objectFit: "cover" }}
            />
          ) : (
            <div aria-hidden="true">
              <CircleUserRoundIcon className="size-4 opacity-60" />
            </div>
          )}
          {uploading && (
            <div className="absolute inset-0 flex items-center justify-center rounded-full bg-black/50">
              <div className="text-xs font-medium text-white">
                {Math.round(uploadProgress)}%
              </div>
            </div>
          )}
        </button>
        {previewUrl && !uploading && !disabled && (
          <Button
            onClick={() => {
              removeFile(files[0]?.id);
              // If we had an initial URL, we need to clear it
              if (initialUrl && !files[0]?.preview) {
                onUploadSuccess?.("");
              }
            }}
            size="icon"
            className="border-background focus-visible:border-background absolute -top-1 -right-1 size-6 rounded-full border-2 shadow-none"
            aria-label={labels.remove}
            type="button"
          >
            <XIcon className="size-3.5" />
          </Button>
        )}
        <input
          {...getInputProps()}
          className="sr-only"
          aria-label={labels.file}
          tabIndex={-1}
          disabled={disabled}
        />
      </div>
      {errors.length > 0 && (
        // The file type is the only thing useFileUpload validates here
        <p role="alert" className="text-destructive text-xs">
          {UPLOAD_MESSAGES[locale].invalid_type}
        </p>
      )}
    </div>
  );
}
