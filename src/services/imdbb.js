"use strict";

const env = require("../config/env");
const { AppError } = require("../utils/response");

const ALLOWED_MIME = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_BYTES = 2 * 1024 * 1024;

function validateImageFile(file) {
  if (!file || !file.buffer) {
    throw new AppError(400, "An image file is required");
  }
  if (!ALLOWED_MIME.has(file.mimetype)) {
    throw new AppError(400, "Only JPG, PNG, and WebP images are allowed");
  }
  if (file.size > MAX_BYTES || file.buffer.length > MAX_BYTES) {
    throw new AppError(400, "Image must be 2 MB or smaller");
  }
  // Basic magic byte verification to reject disguised file types.
  const buf = file.buffer;
  const isJpg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const isWebp = buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP";
  const validSignature =
    (file.mimetype === "image/jpeg" && isJpg) ||
    (file.mimetype === "image/png" && isPng) ||
    (file.mimetype === "image/webp" && isWebp);
  if (!validSignature) {
    throw new AppError(400, "File content does not match an allowed image format");
  }
}

async function uploadToImgBB(file, name = "caresync-profile") {
  if (!env.imgbbApiKey) {
    throw new AppError(503, "Image upload service is not configured on the server", "SERVICE_UNAVAILABLE");
  }
  validateImageFile(file);

  const body = new URLSearchParams({
    image: file.buffer.toString("base64"),
    name: name.slice(0, 60),
  });

  const response = await fetch(`https://api.imgbb.com/1/upload?key=${encodeURIComponent(env.imgbbApiKey)}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(25_000),
  });
  const json = await response.json().catch(() => null);
  if (!response.ok || !json?.success || !json?.data?.url) {
    throw new AppError(502, "Image upload failed. Please try again.", "UPLOAD_FAILED");
  }
  return { url: json.data.url, displayUrl: json.data.display_url || json.data.url };
}

module.exports = { uploadToImgBB, validateImageFile, ALLOWED_MIME, MAX_BYTES };
