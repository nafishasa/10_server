"use strict";

const Stripe = require("stripe");
const env = require("../config/env");
const { COLLECTIONS, col } = require("../config/db");
const { AppError, conflict } = require("../utils/response");
const { toObjectId } = require("../utils/validation");

let stripeClient = null;

function getStripe() {
  if (!env.stripeSecretKey) {
    throw new AppError(503, "Stripe payment service is not configured", "SERVICE_UNAVAILABLE");
  }
  if (!stripeClient) stripeClient = new Stripe(env.stripeSecretKey);
  return stripeClient;
}

async function createCheckoutSession({ appointment, payment }) {
  const stripe = getStripe();
  const amount = Math.round(Number(appointment.feeBdt) * 100);
  if (!Number.isFinite(amount) || amount < 60000) {
    throw conflict("Consultation fee must be at least ৳600 for Stripe BDT payments");
  }

  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    customer_email: appointment.patientEmail,
    client_reference_id: appointment.appointmentCode,
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: "bdt",
          unit_amount: amount,
          product_data: {
            name: `CareSync Consultation — ${appointment.doctorName}`,
            description: `${appointment.departmentName} | ${appointment.date} ${appointment.startTime}-${appointment.endTime} (${appointment.mode})`,
          },
        },
      },
    ],
    metadata: {
      appointmentId: String(appointment._id),
      appointmentCode: appointment.appointmentCode,
      paymentId: String(payment._id),
      patientId: String(appointment.patientId),
      doctorId: String(appointment.doctorId),
    },
    success_url: `${env.clientUrl}/checkout/success?session_id={CHECKOUT_SESSION_ID}&appointment=${encodeURIComponent(appointment.appointmentCode)}`,
    cancel_url: `${env.clientUrl}/checkout/cancel?appointment=${encodeURIComponent(appointment.appointmentCode)}`,
    expires_at: Math.floor(Date.now() / 1000) + 30 * 60,
  });

  await col(COLLECTIONS.PAYMENTS).updateOne(
    { _id: payment._id },
    { $set: { stripeSessionId: session.id, updatedAt: new Date() } },
  );
  return session;
}

async function fulfillPaidSession(session) {
  const now = new Date();
  const payments = col(COLLECTIONS.PAYMENTS);
  const payment = await payments.findOne({ stripeSessionId: session.id });
  if (!payment) return false;

  // Idempotent: only the first verified paid confirmation mutates records.
  const claimed = await payments.findOneAndUpdate(
    { _id: payment._id, status: { $ne: "paid" } },
    {
      $set: {
        status: "paid",
        stripePaymentIntentId: session.payment_intent
          ? String(session.payment_intent)
          : payment.stripePaymentIntentId,
        amount: Number(session.amount_total) / 100 || payment.amount,
        currency: String(session.currency || payment.currency).toLowerCase(),
        receiptNumber: `CS-RCPT-${payment.appointmentCode}`,
        paidAt: now,
        updatedAt: now,
      },
    },
    { returnDocument: "after" },
  );
  if (!claimed) return false;

  const appointment = await col(COLLECTIONS.APPOINTMENTS).findOne({ _id: payment.appointmentId });
  if (appointment) {
    await col(COLLECTIONS.APPOINTMENTS).updateOne(
      { _id: appointment._id },
      {
        $set: {
          paymentStatus: "paid",
          status: appointment.status === "pending" ? "confirmed" : appointment.status,
          updatedAt: now,
        },
      },
    );
    if (appointment.slotId) {
      await col(COLLECTIONS.SLOTS).updateOne(
        { _id: appointment.slotId, status: { $in: ["reserved", "available"] } },
        { $set: { status: "booked" }, $unset: { reservedAt: "", reservedBy: "" } },
      );
    }
  }
  return true;
}

async function markSessionUnpaid(session, reason = "Payment was not completed") {
  const now = new Date();
  const payment = await col(COLLECTIONS.PAYMENTS).findOne({ stripeSessionId: session.id });
  if (!payment || payment.status === "paid") return false;

  await col(COLLECTIONS.PAYMENTS).updateOne(
    { _id: payment._id, status: { $ne: "paid" } },
    { $set: { status: "failed", updatedAt: now } },
  );

  const appointment = await col(COLLECTIONS.APPOINTMENTS).findOne({
    _id: payment.appointmentId,
    status: "pending",
  });
  if (appointment) {
    await col(COLLECTIONS.APPOINTMENTS).updateOne(
      { _id: appointment._id, status: "pending" },
      {
        $set: {
          status: "cancelled",
          paymentStatus: "failed",
          cancellationReason: reason,
          updatedAt: now,
        },
      },
    );
    if (appointment.slotId) {
      await col(COLLECTIONS.SLOTS).updateOne(
        { _id: appointment.slotId, status: "reserved" },
        { $set: { status: "available" }, $unset: { reservedAt: "", reservedBy: "" } },
      );
    }
  }
  return true;
}

async function verifySessionWithStripe(sessionId) {
  const stripe = getStripe();
  const session = await stripe.checkout.sessions.retrieve(sessionId);
  if (session.payment_status === "paid") {
    await fulfillPaidSession(session);
  } else if (session.status === "expired" || session.payment_status === "unpaid") {
    await markSessionUnpaid(session, "Checkout session expired or payment failed");
  }
  return session;
}

async function handleStripeEvent(event) {
  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object;
      if (session.payment_status === "paid") {
        await fulfillPaidSession(session);
      }
      return;
    }
    case "checkout.session.async_payment_succeeded": {
      await fulfillPaidSession(event.data.object);
      return;
    }
    case "checkout.session.expired":
    case "checkout.session.async_payment_failed": {
      await markSessionUnpaid(event.data.object, "Stripe reported payment failure or expiry");
      return;
    }
    case "payment_intent.payment_failed": {
      const intent = event.data.object;
      const payment = await col(COLLECTIONS.PAYMENTS).findOne({
        stripePaymentIntentId: String(intent.id),
      });
      if (payment && payment.status !== "paid") {
        const session = payment.stripeSessionId
          ? { id: payment.stripeSessionId }
          : { id: `__intent_${intent.id}` };
        await markSessionUnpaid(session, "Stripe payment intent failed");
      }
      return;
    }
    default:
      return;
  }
}

function constructWebhookEvent(payload, signature) {
  if (!env.stripeWebhookSecret) {
    throw new AppError(503, "Stripe webhook secret is not configured", "SERVICE_UNAVAILABLE");
  }
  return getStripe().webhooks.constructEvent(payload, signature, env.stripeWebhookSecret);
}

async function recordWebhookEvent(eventId) {
  try {
    await col(COLLECTIONS.WEBHOOK_EVENTS).insertOne({ eventId, processedAt: new Date() });
    return true;
  } catch (error) {
    if (error && error.code === 11000) return false;
    throw error;
  }
}

module.exports = {
  getStripe,
  createCheckoutSession,
  fulfillPaidSession,
  markSessionUnpaid,
  verifySessionWithStripe,
  handleStripeEvent,
  constructWebhookEvent,
  recordWebhookEvent,
};
