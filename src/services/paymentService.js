"use strict";

const { COLLECTIONS, col } = require("../config/db");
const { AppError, forbidden, notFound } = require("../utils/response");
const { toObjectId } = require("../utils/validation");
const {
  verifySessionWithStripe,
  handleStripeEvent,
  constructWebhookEvent,
  recordWebhookEvent,
} = require("./stripe");
const { generateReceiptBuffer } = require("./pdf");

async function verifyCheckoutForUser(sessionId, auth) {
  if (typeof sessionId !== "string" || !/^cs_(test|live)_[A-Za-z0-9]+$/.test(sessionId)) {
    throw new AppError(400, "Invalid Stripe checkout session");
  }
  const session = await verifySessionWithStripe(sessionId);
  const payment = await col(COLLECTIONS.PAYMENTS).findOne({ stripeSessionId: session.id });
  if (!payment) throw notFound("Payment record not found for this checkout session");
  if (auth.role === "user" && String(payment.patientId) !== auth.userId) {
    throw forbidden("You are not authorized to verify this payment");
  }
  if (auth.role === "operator" && String(payment.doctorId) !== auth.userId) {
    throw forbidden("You are not authorized to verify this payment");
  }

  const appointment = await col(COLLECTIONS.APPOINTMENTS).findOne({ _id: payment.appointmentId });
  return {
    sessionStatus: session.status,
    paymentStatus: payment.status,
    appointmentStatus: appointment?.status || null,
    appointmentCode: appointment?.appointmentCode || payment.appointmentCode,
    amount: Number(payment.amount),
    currency: payment.currency,
    receiptNumber: payment.receiptNumber || null,
    paid: payment.status === "paid",
  };
}

async function processWebhook(rawBody, signature) {
  const event = constructWebhookEvent(rawBody, signature);
  const isNew = await recordWebhookEvent(event.id);
  if (!isNew) return { duplicate: true, type: event.type };
  await handleStripeEvent(event);
  return { duplicate: false, type: event.type };
}

async function getPaymentHistory(userId) {
  const payments = await col(COLLECTIONS.PAYMENTS)
    .find({ patientId: toObjectId(userId) })
    .sort({ createdAt: -1 })
    .limit(100)
    .toArray();
  if (!payments.length) return [];

  const appointmentIds = payments.map((item) => item.appointmentId);
  const appointments = await col(COLLECTIONS.APPOINTMENTS)
    .find({ _id: { $in: appointmentIds } })
    .toArray();
  const doctorIds = [...new Set(appointments.map((item) => String(item.doctorId)))].map((id) => toObjectId(id));
  const doctors = doctorIds.length
    ? await col(COLLECTIONS.USERS).find({ _id: { $in: doctorIds } }).toArray()
    : [];

  const appointmentMap = new Map(appointments.map((item) => [String(item._id), item]));
  const doctorMap = new Map(doctors.map((item) => [String(item._id), item]));

  return payments.map((payment) => {
    const appointment = appointmentMap.get(String(payment.appointmentId));
    const doctor = appointment ? doctorMap.get(String(appointment.doctorId)) : null;
    return {
      id: String(payment._id),
      appointmentId: String(payment.appointmentId),
      appointmentCode: payment.appointmentCode,
      patientName: appointment?.patientName || "",
      doctorName: appointment?.doctorName || doctor?.name || "",
      doctorRegistrationNumber: doctor?.medicalRegistrationNumber || "",
      departmentName: appointment?.departmentName || "",
      date: appointment?.date || "",
      startTime: appointment?.startTime || "",
      endTime: appointment?.endTime || "",
      mode: appointment?.mode || "",
      amount: Number(payment.amount),
      currency: payment.currency,
      status: payment.status,
      receiptNumber: payment.receiptNumber || null,
      transactionId: payment.stripePaymentIntentId || payment.stripeSessionId || null,
      paidAt: payment.paidAt,
      createdAt: payment.createdAt,
    };
  });
}

async function getReceipt(paymentId, auth) {
  const payment = await col(COLLECTIONS.PAYMENTS).findOne({ _id: toObjectId(paymentId, "paymentId") });
  if (!payment) throw notFound("Payment not found");
  if (auth.role === "user" && String(payment.patientId) !== auth.userId) {
    throw forbidden("You can only download your own receipts");
  }
  if (auth.role === "operator" && String(payment.doctorId) !== auth.userId) {
    throw forbidden("You can only download receipts for your own appointments");
  }
  if (payment.status !== "paid") {
    throw new AppError(409, "Receipts are available only for verified paid payments", "PAYMENT_NOT_VERIFIED");
  }

  const [appointment, doctor, patient] = await Promise.all([
    col(COLLECTIONS.APPOINTMENTS).findOne({ _id: payment.appointmentId }),
    col(COLLECTIONS.USERS).findOne({ _id: payment.doctorId }),
    col(COLLECTIONS.USERS).findOne({ _id: payment.patientId }),
  ]);
  if (!appointment) throw notFound("Appointment not found");
  return generateReceiptBuffer({ payment, appointment, doctor, patient });
}

module.exports = {
  verifyCheckoutForUser,
  processWebhook,
  getPaymentHistory,
  getReceipt,
};
