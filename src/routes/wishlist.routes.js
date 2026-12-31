"use strict";

const { Router } = require("express");
const { COLLECTIONS, col } = require("../config/db");
const { requireAuth, requireRole } = require("../middleware/auth");
const { parse, z, toObjectId } = require("../utils/validation");
const { sendSuccess, asyncHandler, notFound } = require("../utils/response");
const { sanitizeUser } = require("./auth.routes");

const router = Router();
const doctorProjection = {
  password: 0,
  email: 0,
  licenseDocumentUrl: 0,
  medicalRegistrationNumber: 0,
};

router.get(
  "/",
  requireAuth,
  requireRole("user"),
  asyncHandler(async (req, res) => {
    const items = await col(COLLECTIONS.WISHLISTS)
      .find({ patientId: toObjectId(req.auth.userId) })
      .sort({ createdAt: -1 })
      .toArray();
    const doctorIds = items.map((item) => item.doctorId);
    const doctors = doctorIds.length
      ? await col(COLLECTIONS.USERS)
          .find({ _id: { $in: doctorIds }, role: "operator", verificationStatus: "verified" }, { projection: doctorProjection })
          .toArray()
      : [];
    const byId = new Map(doctors.map((doc) => [String(doc._id), doc]));
    const result = items
      .map((item) => byId.get(String(item.doctorId)))
      .filter(Boolean)
      .map(sanitizeUser);
    sendSuccess(res, result);
  }),
);

router.post(
  "/",
  requireAuth,
  requireRole("user"),
  asyncHandler(async (req, res) => {
    const { doctorId } = parse(z.object({ doctorId: z.string().regex(/^[a-f\d]{24}$/i) }), req.body);
    const doctorObjectId = toObjectId(doctorId, "doctorId");
    const doctor = await col(COLLECTIONS.USERS).findOne({
      _id: doctorObjectId,
      role: "operator",
      verificationStatus: "verified",
      accountStatus: { $ne: "suspended" },
    });
    if (!doctor) throw notFound("Verified specialist not found");

    await col(COLLECTIONS.WISHLISTS).updateOne(
      { patientId: toObjectId(req.auth.userId), doctorId: doctorObjectId },
      {
        $setOnInsert: {
          patientId: toObjectId(req.auth.userId),
          doctorId: doctorObjectId,
          createdAt: new Date(),
        },
      },
      { upsert: true },
    );
    sendSuccess(res, { saved: true, doctorId }, 201);
  }),
);

router.delete(
  "/:doctorId",
  requireAuth,
  requireRole("user"),
  asyncHandler(async (req, res) => {
    const doctorObjectId = toObjectId(req.params.doctorId, "doctorId");
    await col(COLLECTIONS.WISHLISTS).deleteOne({
      patientId: toObjectId(req.auth.userId),
      doctorId: doctorObjectId,
    });
    sendSuccess(res, { saved: false, doctorId: req.params.doctorId });
  }),
);

module.exports = router;
