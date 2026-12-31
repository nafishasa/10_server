"use strict";

const { COLLECTIONS, col } = require("../config/db");
const { badRequest, forbidden, notFound, conflict } = require("../utils/response");
const { parse, z, dateSchema, toObjectId } = require("../utils/validation");
const { createBookingReservation, releaseReservation } = require("./booking");
const { createCheckoutSession, getStripe, fulfillPaidSession } = require("./stripe");

function serializeAppointment(item) {
  return {
    id: String(item._id),
    appointmentCode: item.appointmentCode,
    patientId: String(item.patientId),
    patientName: item.patientName,
    patientEmail: item.patientEmail,
    doctorId: String(item.doctorId),
    doctorName: item.doctorName,
    departmentId: item.departmentId ? String(item.departmentId) : null,
    departmentName: item.departmentName,
    slotId: item.slotId ? String(item.slotId) : null,
    date: item.date,
    startTime: item.startTime,
    endTime: item.endTime,
    mode: item.mode,
    feeBdt: Number(item.feeBdt),
    currency: item.currency || "bdt",
    status: item.status,
    paymentStatus: item.paymentStatus,
    symptoms: item.symptoms || "",
    consultationNotes: item.consultationNotes || "",
    attendanceMarked: Boolean(item.attendanceMarked),
    cancellationReason: item.cancellationReason || "",
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

const bookSchema = z.object({
  slotId: z.string().regex(/^[a-f\d]{24}$/i, "Invalid slot"),
  symptoms: z.string().trim().max(1000).optional(),
});

const listSchema = z.object({
  status: z.enum(["pending", "confirmed", "in-progress", "completed", "cancelled"]).optional(),
  paymentStatus: z.enum(["pending", "paid", "failed", "refunded"]).optional(),
  date: dateSchema.optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

const statusSchema = z.object({
  status: z.enum(["pending", "confirmed", "in-progress", "completed", "cancelled"]),
  reason: z.string().trim().max(500).optional(),
  markAttendance: z.boolean().optional(),
});

async function bookAppointment(input, auth) {
  const { slotId, symptoms } = parse(bookSchema, input);
  const { appointment, payment } = await createBookingReservation({
    slotId,
    patientId: auth.userId,
    symptoms,
  });
  try {
    const session = await createCheckoutSession({ appointment, payment });
    return {
      appointment: serializeAppointment(appointment),
      checkoutUrl: session.url,
      sessionId: session.id,
    };
  } catch (error) {
    await releaseReservation(appointment._id, appointment.slotId, "Stripe checkout session could not be created");
    throw error;
  }
}

async function listAppointments(query, auth) {
  const params = parse(listSchema, query);
  const filter = {};
  if (auth.role === "user") filter.patientId = toObjectId(auth.userId);
  else if (auth.role === "operator") filter.doctorId = toObjectId(auth.userId);
  if (params.status) filter.status = params.status;
  if (params.paymentStatus) filter.paymentStatus = params.paymentStatus;
  if (params.date) filter.date = params.date;

  const collection = col(COLLECTIONS.APPOINTMENTS);
  const [total, items] = await Promise.all([
    collection.countDocuments(filter),
    collection.find(filter)
      .sort({ date: -1, startTime: -1, createdAt: -1 })
      .skip((params.page - 1) * params.limit)
      .limit(params.limit)
      .toArray(),
  ]);
  return {
    items: items.map(serializeAppointment),
    meta: { page: params.page, limit: params.limit, total, totalPages: Math.ceil(total / params.limit) },
  };
}

async function loadAuthorizedAppointment(idInput, auth) {
  const appointment = await col(COLLECTIONS.APPOINTMENTS).findOne({
    _id: toObjectId(idInput, "appointmentId"),
  });
  if (!appointment) throw notFound("Appointment not found");
  const isPatient = auth.role === "user" && String(appointment.patientId) === auth.userId;
  const isDoctor = auth.role === "operator" && String(appointment.doctorId) === auth.userId;
  const isAdmin = auth.role === "admin";
  if (!isPatient && !isDoctor && !isAdmin) {
    throw forbidden("You are not authorized to view this appointment");
  }
  return { appointment, isPatient, isDoctor, isAdmin };
}

async function getAppointmentDetail(idInput, auth) {
  const { appointment } = await loadAuthorizedAppointment(idInput, auth);
  const [payment, prescription] = await Promise.all([
    col(COLLECTIONS.PAYMENTS).findOne({ appointmentId: appointment._id }),
    col(COLLECTIONS.PRESCRIPTIONS).findOne({ appointmentId: appointment._id }),
  ]);
  return {
    appointment: serializeAppointment(appointment),
    payment: payment ? {
      id: String(payment._id),
      status: payment.status,
      amount: Number(payment.amount),
      currency: payment.currency,
      receiptNumber: payment.receiptNumber || null,
      transactionId: payment.stripePaymentIntentId || payment.stripeSessionId || null,
      paidAt: payment.paidAt,
    } : null,
    prescription: prescription ? {
      id: String(prescription._id),
      summary: prescription.summary,
      advice: prescription.advice,
      medications: prescription.medications || [],
      issuedAt: prescription.issuedAt,
    } : null,
  };
}

async function updateAppointmentStatus(idInput, input, auth) {
  const parsed = parse(statusSchema, input);
  const { appointment, isPatient, isDoctor, isAdmin } = await loadAuthorizedAppointment(idInput, auth);
  const now = new Date();
  const set = { status: parsed.status, updatedAt: now };

  if (isPatient) {
    if (parsed.status !== "cancelled") throw forbidden("Patients may only cancel their own appointments");
    if (!["pending", "confirmed"].includes(appointment.status)) {
      throw conflict("This appointment can no longer be cancelled");
    }
    set.cancelledBy = "patient";
    set.cancellationReason = parsed.reason || "Cancelled by patient";
  } else if (isDoctor) {
    if (auth.verificationStatus !== "verified") {
      throw forbidden("Operator verification is required to manage appointments");
    }
    if (!["confirmed", "in-progress", "completed"].includes(parsed.status)) {
      throw forbidden("Doctors may only move appointments to In-Progress or Completed");
    }
    if (!["confirmed", "in-progress"].includes(appointment.status)) {
      throw conflict("Only confirmed or in-progress appointments can be updated");
    }
    if (parsed.markAttendance || parsed.status === "in-progress") set.attendanceMarked = true;
  } else if (!isAdmin) {
    throw forbidden("Not authorized");
  }

  if (parsed.status === "cancelled") {
    await col(COLLECTIONS.SLOTS).updateOne(
      { _id: appointment.slotId, status: { $in: ["reserved", "booked"] } },
      { $set: { status: "available" }, $unset: { reservedAt: "", reservedBy: "" } },
    );
    if (appointment.paymentStatus === "paid") {
      set.cancellationReason = `${set.cancellationReason || parsed.reason || "Cancelled"}. Paid appointments require manual refund review by support.`;
    }
  }

  const updated = await col(COLLECTIONS.APPOINTMENTS).findOneAndUpdate(
    { _id: appointment._id },
    { $set: set },
    { returnDocument: "after" },
  );
  return serializeAppointment(updated);
}

async function updateConsultationNotes(idInput, notesInput, auth) {
  const { consultationNotes } = parse(z.object({ consultationNotes: z.string().trim().max(3000) }), notesInput);
  const appointment = await col(COLLECTIONS.APPOINTMENTS).findOne({
    _id: toObjectId(idInput, "appointmentId"),
  });
  if (!appointment) throw notFound("Appointment not found");
  if (String(appointment.doctorId) !== auth.userId) {
    throw forbidden("You can only add notes to your assigned appointments");
  }
  if (appointment.status !== "in-progress" && appointment.status !== "completed") {
    throw badRequest("Notes can be added once the consultation is in progress");
  }
  const updated = await col(COLLECTIONS.APPOINTMENTS).findOneAndUpdate(
    { _id: appointment._id },
    { $set: { consultationNotes, updatedAt: new Date() } },
    { returnDocument: "after" },
  );
  return serializeAppointment(updated);
}

const cancelByCodeSchema = z.object({
  appointmentCode: z.string().trim().min(5).max(40),
});

async function cancelPendingByCode(input, auth) {
  const { appointmentCode } = parse(cancelByCodeSchema, input);
  const appointment = await col(COLLECTIONS.APPOINTMENTS).findOne({ appointmentCode });
  if (!appointment) throw notFound("Appointment not found");
  if (String(appointment.patientId) !== auth.userId) {
    throw forbidden("You can only cancel your own appointments");
  }
  if (appointment.paymentStatus === "paid") {
    return { released: false, reason: "already_paid", appointment: serializeAppointment(appointment) };
  }
  if (appointment.status === "cancelled") {
    return { released: false, reason: "already_cancelled", appointment: serializeAppointment(appointment) };
  }
  if (appointment.status !== "pending") {
    return { released: false, reason: "not_pending", appointment: serializeAppointment(appointment) };
  }

  const payment = await col(COLLECTIONS.PAYMENTS).findOne({ appointmentId: appointment._id });
  if (payment?.stripeSessionId) {
    const session = await getStripe().checkout.sessions.retrieve(payment.stripeSessionId);
    if (session.payment_status === "paid") {
      await fulfillPaidSession(session);
      const paidAppointment = await col(COLLECTIONS.APPOINTMENTS).findOne({ _id: appointment._id });
      return { released: false, reason: "already_paid", appointment: serializeAppointment(paidAppointment || appointment) };
    }
  }

  const now = new Date();
  const updated = await col(COLLECTIONS.APPOINTMENTS).findOneAndUpdate(
    { _id: appointment._id, status: "pending", paymentStatus: "pending" },
    {
      $set: {
        status: "cancelled",
        paymentStatus: "failed",
        cancelledBy: "patient",
        cancellationReason: "Checkout cancelled by patient",
        updatedAt: now,
      },
    },
    { returnDocument: "after" },
  );

  if (!updated) {
    const latest = await col(COLLECTIONS.APPOINTMENTS).findOne({ _id: appointment._id });
    if (latest?.paymentStatus === "paid") {
      return { released: false, reason: "already_paid", appointment: serializeAppointment(latest) };
    }
    if (latest?.status === "cancelled") {
      return { released: false, reason: "already_cancelled", appointment: serializeAppointment(latest) };
    }
    return { released: false, reason: "not_pending", appointment: serializeAppointment(latest || appointment) };
  }

  await col(COLLECTIONS.PAYMENTS).updateOne(
    { appointmentId: appointment._id, status: { $in: ["pending", "failed"] } },
    { $set: { status: "failed", updatedAt: now } },
  );
  if (appointment.slotId) {
    await col(COLLECTIONS.SLOTS).updateOne(
      { _id: appointment.slotId, status: "reserved" },
      { $set: { status: "available" }, $unset: { reservedAt: "", reservedBy: "" } },
    );
  }

  return { released: true, reason: "released", appointment: serializeAppointment(updated) };
}

module.exports = {
  bookAppointment,
  listAppointments,
  getAppointmentDetail,
  updateAppointmentStatus,
  updateConsultationNotes,
  cancelPendingByCode,
  serializeAppointment,
};
