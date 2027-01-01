import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { createFileRoute } from "@tanstack/react-router";
import { env } from "~/env/server";
import { auth } from "~/lib/auth/auth";
import { parseUserRole } from "~/lib/auth/roles";
import { db } from "~/lib/db";
import { getSeasonByState } from "~/lib/db/queries/season";
import { rulesForRole } from "~/lib/permix/permissions";
import { createRateLimiter, getClientIp } from "~/lib/rate-limit";
import {
  detectImageType,
  IMAGE_EXTENSIONS,
  isAllowedImageType,
  MAX_IMAGE_SIZE,
  type UploadErrorCode,
} from "~/lib/uploads/image";

// Initialize S3 client for Cloudflare R2
const r2Client = new S3Client({
  region: "auto",
  endpoint: `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: env.R2_ACCESS_KEY_ID,
    secretAccessKey: env.R2_SECRET_ACCESS_KEY,
  },
});

const checkPublicUploadLimit = createRateLimiter({
  limit: 10,
  windowMs: 10 * 60 * 1000,
});

// Room for multipart boundaries and part headers around the file itself.
const MULTIPART_OVERHEAD = 16 * 1024;

const ERRORS: Record<UploadErrorCode, { status: number; error: string }> = {
  signup_closed: { status: 403, error: "Uploads are closed" },
  rate_limited: { status: 429, error: "Too many uploads. Try again later" },
  missing_file: { status: 400, error: "No file provided" },
  invalid_type: { status: 415, error: "Only PNG, JPEG and WebP images are allowed" },
  too_large: {
    status: 413,
    error: `File too large. Maximum size is ${MAX_IMAGE_SIZE / 1024 / 1024}MB`,
  },
  upload_failed: { status: 500, error: "Failed to upload file" },
};

function errorResponse(code: UploadErrorCode, headers?: HeadersInit) {
  const { status, error } = ERRORS[code];
  return Response.json({ code, error }, { status, headers });
}

async function canManageTeams(request: Request) {
  const session = await auth.api.getSession({
    headers: request.headers,
    query: { disableCookieCache: true },
  });
  return rulesForRole(parseUserRole(session?.user.role)).team.update;
}

/** Captains register without an account, so uploads open along with signup. */
async function rejectPublicUpload(request: Request): Promise<Response | null> {
  const rateLimit = checkPublicUploadLimit(getClientIp(request.headers));
  if (!rateLimit.allowed) {
    return errorResponse("rate_limited", {
      "Retry-After": String(rateLimit.retryAfterSeconds),
    });
  }

  const openSeason = await getSeasonByState(db, "signup_open");
  return openSeason ? null : errorResponse("signup_closed");
}

async function handleUpload({ request }: { request: Request }) {
  try {
    if (!(await canManageTeams(request))) {
      const rejection = await rejectPublicUpload(request);
      if (rejection) return rejection;
    }

    // Reject oversized bodies before buffering them.
    const contentLength = Number(request.headers.get("content-length"));
    if (contentLength > MAX_IMAGE_SIZE + MULTIPART_OVERHEAD) {
      return errorResponse("too_large");
    }

    const formData = await request.formData().catch(() => null);
    const file = formData?.get("file");
    if (!(file instanceof File)) return errorResponse("missing_file");
    if (file.size > MAX_IMAGE_SIZE) return errorResponse("too_large");
    if (!isAllowedImageType(file.type)) return errorResponse("invalid_type");

    const bytes = new Uint8Array(await file.arrayBuffer());
    const imageType = detectImageType(bytes);
    if (imageType !== file.type) return errorResponse("invalid_type");

    const key = `uploads/${crypto.randomUUID()}.${IMAGE_EXTENSIONS[imageType]}`;

    await r2Client.send(
      new PutObjectCommand({
        Bucket: env.R2_BUCKET_NAME,
        Key: key,
        Body: bytes,
        ContentType: imageType,
        CacheControl: "public, max-age=31536000, immutable",
      }),
    );

    return Response.json({ url: `${env.R2_PUBLIC_URL}/${key}` });
  } catch (error) {
    console.error("Upload error:", error);
    return errorResponse("upload_failed");
  }
}

export const Route = createFileRoute("/api/upload-image")({
  server: {
    handlers: {
      POST: handleUpload,
    },
  },
});
