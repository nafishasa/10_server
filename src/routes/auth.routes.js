"use strict";

const { Router } = require("express");
const { COLLECTIONS, col } = require("../config/db");
const { requireAuth } = require("../middleware/auth");
const { parse, z, toObjectId } = require("../utils/validation");
const { sendSuccess, asyncHandler, badRequest, forbidden, notFound } = require("../utils/response");

const router = Router();

const publicUserProjection = {
  password: 0,
  // Never expose internal auth metadata to the browser.
};

function sanitizeUser(user) {
  if (!user) return null;
  const {
    _id,
    name,
    email,
    emailVerified,
    role,
    accountStatus,
    verificationStatus,
    profileImage,
    specialty,
    qualifications,
    experience,
    bio,
    consultationFee,
    clinicAffiliation,
    location,
    medicalRegistrationNumber,
    licenseDocumentUrl,
    ratingAverage,
    ratingCount,
    rejectedReason,
    createdAt,
    updatedAt,
  } = user;
  return {
    id: String(_id),
    name,
    email,
    emailVerified: Boolean(emailVerified),
    role: ["admin", "operator", "user"].includes(role) ? role : "user",
    accountStatus: accountStatus || "active",
    verificationStatus: verificationStatus || (role === "operator" ? "unverified" : "not-applicable"),
    profileImage: profileImage || user.image || "",
    specialty: specialty || "",
    qualifications: qualifications || "",
    experience: experience === undefined ? null : Number(experience),
    bio: bio || "",
    consultationFee: consultationFee === undefined ? null : Number(consultationFee),
    clinicAffiliation: clinicAffiliation || "",
    location: location || "",
    medicalRegistrationNumber: medicalRegistrationNumber || "",
    licenseDocumentUrl: licenseDocumentUrl || "",
    ratingAverage: Number(ratingAverage || 0),
    ratingCount: Number(ratingCount || 0),
    rejectedReason: rejectedReason || "",
    createdAt,
    updatedAt,
  };
}

const selfUpdateSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  profileImage: z.string().trim().max(500).optional(),
});

const doctorProfileSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  specialty: z.string().trim().min(2).max(120).optional(),
  qualifications: z.string().trim().max(500).optional(),
  experience: z.coerce.number().int().min(0).max(70).optional(),
  bio: z.string().trim().max(2000).optional(),
  consultationFee: z.coerce.number().min(0).max(1000000).optional(),
  clinicAffiliation: z.string().trim().max(180).optional(),
  location: z.string().trim().max(180).optional(),
  medicalRegistrationNumber: z.string().trim().max(120).optional(),
  profileImage: z.string().trim().max(500).optional(),
  licenseDocumentUrl: z.string().trim().max(500).optional(),
});

router.get("/me", requireAuth, (req, res) => {
  sendSuccess(res, sanitizeUser(req.auth.user));
});

router.patch("/profile", requireAuth, asyncHandler(async (req, res) => {
  const input = parse(selfUpdateSchema, req.body);
  if (!Object.keys(input).length) throw badRequest("No valid fields to update");
  const set = { ...input, updatedAt: new Date() };
  if (input.profileImage !== undefined) set.image = input.profileImage;
  const updated = await col(COLLECTIONS.USERS).findOneAndUpdate(
    { _id: toObjectId(req.auth.userId) },
    { $set: set },
    { returnDocument: "after", projection: publicUserProjection },
  );
  if (!updated) throw notFound("Account not found");
  sendSuccess(res, sanitizeUser(updated));
}));

router.patch("/doctor-profile", requireAuth, asyncHandler(async (req, res) => {
  if (req.auth.role !== "operator") throw forbidden("Operator role required");
  const input = parse(doctorProfileSchema, req.body);
  if (!Object.keys(input).length) throw badRequest("No valid fields to update");

  const { profileImage, ...profileFields } = input;
  const user = req.auth.user;
  // Re-submitting professional details after rejection returns the application to pending review.
  const resubmit = user.verificationStatus === "rejected" &&
    (profileFields.medicalRegistrationNumber || profileFields.licenseDocumentUrl || profileFields.qualifications);

  const set = {
    ...profileFields,
    ...(profileImage ? { profileImage, image: profileImage } : {}),
    ...(resubmit ? { verificationStatus: "pending", rejectedReason: "" } : {}),
    updatedAt: new Date(),
  };

  const updated = await col(COLLECTIONS.USERS).findOneAndUpdate(
    { _id: toObjectId(req.auth.userId) },
    { $set: set },
    { returnDocument: "after", projection: publicUserProjection },
  );
  if (!updated) throw notFound("Account not found");
  sendSuccess(res, sanitizeUser(updated));
}));

// Allows an operator to submit their initial doctor verification application.
router.post("/doctor-application", requireAuth, asyncHandler(async (req, res) => {
  if (req.auth.role !== "operator") throw forbidden("Operator role required");
  if (req.auth.verificationStatus === "verified") {
    throw badRequest("Account is already verified");
  }
  const input = parse(
    doctorProfileSchema.extend({
      medicalRegistrationNumber: z.string().trim().min(3, "Medical registration number is required").max(120),
    }),
    req.body,
  );
  const updated = await col(COLLECTIONS.USERS).findOneAndUpdate(
    { _id: toObjectId(req.auth.userId) },
    {
      $set: {
        ...input,
        verificationStatus: "pending",
        rejectedReason: "",
        appliedAt: new Date(),
        updatedAt: new Date(),
      },
    },
    { returnDocument: "after", projection: publicUserProjection },
  );
  if (!updated) throw notFound("Account not found");
  sendSuccess(res, sanitizeUser(updated), 201);
}));

module.exports = { router, sanitizeUser };
