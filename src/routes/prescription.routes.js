"use strict";

const { Router } = require("express");
const { COLLECTIONS, col } = require("../config/db");
const { requireAuth, requireVerifiedOperator } = require("../middleware/auth");
const { parse, z, toObjectId } = require("../utils/validation");
const { sendSuccess, asyncHandler, badRequest, forbidden, notFound, conflict } = require("../utils/response");

const router = Router();

const prescriptionSchema = z.object({
  appointmentId: z.string().regex(/^[a-f\d]{24}$/i),
  summary: z.string().trim().min(2).max(1000),
  advice: z.string().trim().max(2000).default(""),
  medications: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(160),
        instructions: z.string().trim().max(400).default(""),
      }),
    )
    .max(20)
    .default([]),
});

router.post(
  "/",
  requireAuth,
  requireVerifiedOperator,
  asyncHandler(async (req, res) => {
    const input = parse(prescriptionSchema, req.body);
    const appointmentId = toObjectId(input.appointmentId, "appointmentId");
    const appointment = await col(COLLECTIONS.APPOINTMENTS).findOne({ _id: appointmentId });
    if (!appointment) throw notFound("Appointment not found");
    if (String(appointment.doctorId) !== req.auth.userId) {
      throw forbidden("You can only issue prescriptions for your own appointments");
    }
    if (appointment.paymentStatus !== "paid") {
      throw conflict("Prescriptions can only be issued for verified paid appointments");
    }
    if (!["in-progress", "completed"].includes(appointment.status)) {
      throw badRequest("Move the appointment to In-Progress before issuing a prescription");
    }

    const now = new Date();
    const doc = {
      appointmentId,
      patientId: appointment.patientId,
      doctorId: appointment.doctorId,
      summary: input.summary,
      advice: input.advice,
      medications: input.medications,
      updatedAt: now,
    };
    const saved = await col(COLLECTIONS.PRESCRIPTIONS).findOneAndUpdate(
      { appointmentId },
      { $set: doc, $setOnInsert: { issuedAt: now } },
      { upsert: true, returnDocument: "after" },
    );
    await col(COLLECTIONS.APPOINTMENTS).updateOne(
      { _id: appointmentId },
      { $set: { prescriptionId: saved._id, updatedAt: now } },
    );
    sendSuccess(res, {
      id: String(saved._id),
      appointmentId: String(saved.appointmentId),
      summary: saved.summary,
      advice: saved.advice,
      medications: saved.medications,
      issuedAt: saved.issuedAt,
    }, 201);
  }),
);

router.get(
  "/:appointmentId",
  requireAuth,
  asyncHandler(async (req, res) => {
    const appointmentId = toObjectId(req.params.appointmentId, "appointmentId");
    const appointment = await col(COLLECTIONS.APPOINTMENTS).findOne({ _id: appointmentId });
    if (!appointment) throw notFound("Appointment not found");
    const isPatient = req.auth.role === "user" && String(appointment.patientId) === req.auth.userId;
    const isDoctor = req.auth.role === "operator" && String(appointment.doctorId) === req.auth.userId;
    if (!isPatient && !isDoctor && req.auth.role !== "admin") {
      throw forbidden("You are not authorized to view this prescription");
    }
    const prescription = await col(COLLECTIONS.PRESCRIPTIONS).findOne({ appointmentId });
    if (!prescription) throw notFound("No prescription issued for this appointment");
    sendSuccess(res, {
      id: String(prescription._id),
      appointmentId: String(prescription.appointmentId),
      summary: prescription.summary,
      advice: prescription.advice,
      medications: prescription.medications || [],
      issuedAt: prescription.issuedAt,
    });
  }),
);

module.exports = router;
