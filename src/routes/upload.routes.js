"use strict";

const { Router } = require("express");
const multer = require("multer");
const { requireAuth } = require("../middleware/auth");
const { sensitiveLimiter } = require("../middleware/rateLimit");
const { COLLECTIONS, col } = require("../config/db");
const { parse, z, toObjectId } = require("../utils/validation");
const { sendSuccess, asyncHandler, forbidden } = require("../utils/response");
const { uploadToImgBB, MAX_BYTES, ALLOWED_MIME } = require("../services/imdbb");
const { sanitizeUser } = require("./auth.routes");

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_MIME.has(file.mimetype)) {
      return cb(new Error("Only JPG, PNG, and WebP images are allowed"));
    }
    return cb(null, true);
  },
});

router.post(
  "/profile-image",
  requireAuth,
  sensitiveLimiter,
  upload.single("image"),
  asyncHandler(async (req, res) => {
    const purpose = parse(z.object({ purpose: z.enum(["profile", "license"]).default("profile") }), req.body || {}).purpose;
    if (purpose === "license" && req.auth.role !== "operator") {
      throw forbidden("Only operators can upload license documents");
    }
    const { url } = await uploadToImgBB(req.file, purpose === "license" ? "caresync-license" : "caresync-profile");
    const field = purpose === "license" ? "licenseDocumentUrl" : "profileImage";
    const setFields = purpose === "license" ? { licenseDocumentUrl: url } : { profileImage: url, image: url };
    const updated = await col(COLLECTIONS.USERS).findOneAndUpdate(
      { _id: toObjectId(req.auth.userId) },
      { $set: { ...setFields, updatedAt: new Date() } },
      { returnDocument: "after", projection: { password: 0 } },
    );
    sendSuccess(res, { url, purpose, user: sanitizeUser(updated) });
  }),
);

module.exports = router;
