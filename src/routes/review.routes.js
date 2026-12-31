"use strict";

const { Router } = require("express");
const { COLLECTIONS, col } = require("../config/db");
const { requireAuth, requireRole } = require("../middleware/auth");
const { parse, z, toObjectId } = require("../utils/validation");
const { sendSuccess, asyncHandler, forbidden, notFound, conflict } = require("../utils/response");

const router = Router();

const reviewSchema = z.object({
  appointmentId: z.string().regex(/^[a-f\d]{24}$/i),
  rating: z.coerce.number().int().min(1).max(5),
  comment: z.string().trim().max(1000).default(""),
});

async function recomputeDoctorRating(doctorId) {
  const stats = await col(COLLECTIONS.REVIEWS)
    .aggregate([
      { $match: { doctorId: toObjectId(doctorId) } },
      { $group: { _id: "$doctorId", average: { $avg: "$rating" }, count: { $sum: 1 } } },
    ])
    .toArray();
  const stat = stats[0] || { average: 0, count: 0 };
  await col(COLLECTIONS.USERS).updateOne(
    { _id: toObjectId(doctorId) },
    {
      $set: {
        ratingAverage: Math.round(Number(stat.average) * 10) / 10,
        ratingCount: Number(stat.count),
      },
    },
  );
}

router.post(
  "/",
  requireAuth,
  requireRole("user"),
  asyncHandler(async (req, res) => {
    const input = parse(reviewSchema, req.body);
    const appointmentId = toObjectId(input.appointmentId, "appointmentId");
    const appointment = await col(COLLECTIONS.APPOINTMENTS).findOne({ _id: appointmentId });
    if (!appointment) throw notFound("Appointment not found");
    if (String(appointment.patientId) !== req.auth.userId) {
      throw forbidden("You can only review your own appointments");
    }
    if (appointment.status !== "completed") {
      throw conflict("Reviews can be submitted after the consultation is completed");
    }

    const now = new Date();
    const saved = await col(COLLECTIONS.REVIEWS).findOneAndUpdate(
      { appointmentId },
      {
        $set: {
          rating: input.rating,
          comment: input.comment,
          updatedAt: now,
        },
        $setOnInsert: {
          appointmentId,
          patientId: appointment.patientId,
          patientName: appointment.patientName,
          doctorId: appointment.doctorId,
          createdAt: now,
        },
      },
      { upsert: true, returnDocument: "after" },
    );
    await recomputeDoctorRating(String(appointment.doctorId));
    sendSuccess(res, {
      id: String(saved._id),
      rating: saved.rating,
      comment: saved.comment,
      createdAt: saved.createdAt,
    }, 201);
  }),
);

router.get(
  "/",
  asyncHandler(async (req, res) => {
    const doctorId = toObjectId(req.query.doctorId, "doctorId");
    const reviews = await col(COLLECTIONS.REVIEWS)
      .find({ doctorId })
      .sort({ createdAt: -1 })
      .limit(30)
      .toArray();
    sendSuccess(res, reviews.map((item) => ({
      id: String(item._id),
      rating: item.rating,
      comment: item.comment,
      patientName: item.patientName,
      createdAt: item.createdAt,
    })));
  }),
);

module.exports = router;
