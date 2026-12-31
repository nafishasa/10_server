"use strict";

const crypto = require("crypto");
const { COLLECTIONS, col } = require("../config/db");
const { conflict, badRequest, notFound } = require("../utils/response");
const { toObjectId, timeToMinutes } = require("../utils/validation");

const ACTIVE_BOOKING_STATUSES = ["pending", "confirmed", "in-progress", "completed"];
const ACTIVE_SLOT_STATUSES = ["available", "reserved", "booked"];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Serializes slot operations per doctor per calendar day using a unique lock document.
 * Works on standalone MongoDB as well as replica sets (no transaction requirement).
 */
async function withSlotLock(doctorId, date, fn) {
  const lockId = `${doctorId}:${date}`;
  const ownerId = crypto.randomUUID();
  const locks = col(COLLECTIONS.SLOT_LOCKS);
  const maxAttempts = 25;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      await locks.insertOne({ _id: lockId, ownerId, createdAt: new Date() });
      try {
        return await fn();
      } finally {
        await locks.deleteOne({ _id: lockId, ownerId });
      }
    } catch (error) {
      if (error && error.code === 11000) {
        // Another request owns this doctor/date lock; clear stale locks and retry.
        const existing = await locks.findOne({ _id: lockId });
        if (existing && Date.now() - new Date(existing.createdAt).getTime() > 60_000) {
          await locks.deleteOne({ _id: lockId, createdAt: existing.createdAt });
        }
        await sleep(25 + Math.floor(Math.random() * 25));
        continue;
      }
      throw error;
    }
  }
  throw conflict("Booking is busy right now. Please try again.");
}

async function hasOverlap(doctorId, date, startTime, endTime, excludeSlotId = null) {
  const doctorObjectId = toObjectId(String(doctorId), "doctorId");
  const appointments = col(COLLECTIONS.APPOINTMENTS);
  const slots = col(COLLECTIONS.SLOTS);
  const overlap = {
    doctorId: doctorObjectId,
    date,
    startTime: { $lt: endTime },
    endTime: { $gt: startTime },
    status: { $in: ACTIVE_BOOKING_STATUSES },
  };
  const slotOverlap = {
    doctorId: doctorObjectId,
    date,
    startTime: { $lt: endTime },
    endTime: { $gt: startTime },
    status: { $in: ACTIVE_SLOT_STATUSES },
  };
  if (excludeSlotId) {
    slotOverlap._id = { $ne: excludeSlotId };
  }

  const [appointmentConflict, slotConflict] = await Promise.all([
    appointments.findOne(overlap, { projection: { _id: 1, appointmentCode: 1 } }),
    slots.findOne(slotOverlap, { projection: { _id: 1, startTime: 1, endTime: 1 } }),
  ]);
  return appointmentConflict || slotConflict || null;
}

function generateAppointmentCode(date) {
  const compactDate = date.replace(/-/g, "");
  const random = crypto.randomBytes(3).toString("hex").toUpperCase();
  return `CS-${compactDate}-${random}`;
}

async function createBookingReservation({ slotId, patientId, symptoms = "" }) {
  const slotObjectId = toObjectId(slotId, "slotId");
  const patientObjectId = toObjectId(patientId, "patientId");
  const [patient, preliminarySlot] = await Promise.all([
    col(COLLECTIONS.USERS).findOne({ _id: patientObjectId }),
    col(COLLECTIONS.SLOTS).findOne({ _id: slotObjectId }),
  ]);
  if (!patient) throw notFound("Patient account not found");
  if (!preliminarySlot) throw notFound("Slot not found");

  const doctorIdHex = String(preliminarySlot.doctorId);
  const doctorObjectId = toObjectId(doctorIdHex, "doctorId");

  return withSlotLock(doctorIdHex, preliminarySlot.date, async () => {
    const slot = await col(COLLECTIONS.SLOTS).findOne({ _id: slotObjectId });
    if (!slot) throw notFound("Slot not found");
    if (slot.status !== "available") {
      throw conflict("This slot is no longer available. Please choose another time.");
    }

    const doctor = await col(COLLECTIONS.USERS).findOne({ _id: doctorObjectId });
    if (!doctor || doctor.role !== "operator" || doctor.verificationStatus !== "verified" || doctor.accountStatus !== "active") {
      throw conflict("This specialist is not currently accepting appointments");
    }

    if (timeToMinutes(slot.startTime) >= timeToMinutes(slot.endTime)) {
      throw badRequest("Invalid slot time range");
    }

    // Exclude the slot being booked so it does not match itself as an overlap.
    const overlapping = await hasOverlap(doctorIdHex, slot.date, slot.startTime, slot.endTime, slotObjectId);
    if (overlapping) {
      throw conflict("This time overlaps with an existing appointment or schedule block");
    }

    // Atomic state transition guarantees only one concurrent request wins the slot.
    const reserved = await col(COLLECTIONS.SLOTS).findOneAndUpdate(
      { _id: slotObjectId, status: "available" },
      { $set: { status: "reserved", reservedAt: new Date(), reservedBy: patientObjectId } },
      { returnDocument: "after" },
    );
    if (!reserved) {
      throw conflict("This slot was just booked by another patient");
    }

    const now = new Date();
    const appointment = {
      appointmentCode: generateAppointmentCode(slot.date),
      patientId: patientObjectId,
      patientName: patient.name,
      patientEmail: patient.email,
      doctorId: doctorObjectId,
      doctorName: doctor.name,
      departmentId: slot.departmentId || null,
      departmentName: slot.departmentName || doctor.specialty || "General Medicine",
      slotId: slotObjectId,
      date: slot.date,
      startTime: slot.startTime,
      endTime: slot.endTime,
      mode: slot.mode || "online",
      feeBdt: Number(slot.feeBdt),
      currency: "bdt",
      status: "pending",
      paymentStatus: "pending",
      symptoms: typeof symptoms === "string" ? symptoms.trim().slice(0, 1000) : "",
      consultationNotes: "",
      attendanceMarked: false,
      cancelledBy: null,
      cancellationReason: "",
      createdAt: now,
      updatedAt: now,
    };

    try {
      const inserted = await col(COLLECTIONS.APPOINTMENTS).insertOne(appointment);
      appointment._id = inserted.insertedId;
      const payment = {
        appointmentId: appointment._id,
        appointmentCode: appointment.appointmentCode,
        patientId: patientObjectId,
        doctorId: doctorObjectId,
        amount: appointment.feeBdt,
        currency: "bdt",
        status: "pending",
        stripePaymentIntentId: null,
        receiptNumber: null,
        paidAt: null,
        createdAt: now,
        updatedAt: now,
      };
      const paymentInsert = await col(COLLECTIONS.PAYMENTS).insertOne(payment);
      payment._id = paymentInsert.insertedId;
      return { appointment, payment, slot: reserved };
    } catch (error) {
      // Roll back the reservation if persistence failed.
      await col(COLLECTIONS.SLOTS).updateOne(
        { _id: slotObjectId, status: "reserved" },
        { $set: { status: "available" }, $unset: { reservedAt: "", reservedBy: "" } },
      );
      if (appointment._id) {
        await col(COLLECTIONS.APPOINTMENTS).deleteOne({ _id: appointment._id, status: "pending" });
      }
      throw error;
    }
  });
}

async function releaseReservation(appointmentId, slotId, reason = "Payment checkout could not be created") {
  const now = new Date();
  await col(COLLECTIONS.APPOINTMENTS).updateOne(
    { _id: appointmentId, status: "pending" },
    { $set: { status: "cancelled", paymentStatus: "failed", cancellationReason: reason, updatedAt: now } },
  );
  await col(COLLECTIONS.PAYMENTS).updateOne(
    { appointmentId, status: { $in: ["pending", "failed"] } },
    { $set: { status: "failed", updatedAt: now } },
  );
  await col(COLLECTIONS.SLOTS).updateOne(
    { _id: slotId, status: "reserved" },
    { $set: { status: "available" }, $unset: { reservedAt: "", reservedBy: "" } },
  );
}

module.exports = {
  ACTIVE_BOOKING_STATUSES,
  ACTIVE_SLOT_STATUSES,
  withSlotLock,
  hasOverlap,
  createBookingReservation,
  releaseReservation,
  generateAppointmentCode,
};
