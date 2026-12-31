"use strict";

const { Router } = require("express");
const { requireAuth, requireRole } = require("../middleware/auth");
const { parse, z } = require("../utils/validation");
const { sendSuccess, asyncHandler } = require("../utils/response");
const {
  verifyCheckoutForUser,
  processWebhook,
  getPaymentHistory,
  getReceipt,
} = require("../services/paymentService");
const { COLLECTIONS, col } = require("../config/db");

const router = Router();

// Stripe webhook uses the raw body registered in app.js before express.json().
router.post(
  "/webhook",
  asyncHandler(async (req, res) => {
    const signature = req.headers["stripe-signature"];
    const result = await processWebhook(req.body, signature);
    sendSuccess(res, { received: true, ...result });
  }),
);

// Server-side verification of a Stripe Checkout redirect.
// Never trusts the browser's success claim: retrieves the session from Stripe API.
router.post(
  "/verify",
  requireAuth,
  asyncHandler(async (req, res) => {
    const { sessionId } = parse(z.object({ sessionId: z.string().min(10).max(200) }), req.body);
    const result = await verifyCheckoutForUser(sessionId, req.auth);
    sendSuccess(res, result);
  }),
);

router.get(
  "/history",
  requireAuth,
  requireRole("user"),
  asyncHandler(async (req, res) => {
    sendSuccess(res, await getPaymentHistory(req.auth.userId));
  }),
);

router.get(
  "/",
  requireAuth,
  requireRole("admin"),
  asyncHandler(async (req, res) => {
    const payments = await col(COLLECTIONS.PAYMENTS)
      .find({})
      .sort({ createdAt: -1 })
      .limit(200)
      .toArray();
    sendSuccess(res, payments.map((payment) => ({
      id: String(payment._id),
      appointmentId: String(payment.appointmentId),
      appointmentCode: payment.appointmentCode,
      patientId: String(payment.patientId),
      doctorId: String(payment.doctorId),
      amount: Number(payment.amount),
      currency: payment.currency,
      status: payment.status,
      receiptNumber: payment.receiptNumber || null,
      transactionId: payment.stripePaymentIntentId || payment.stripeSessionId || null,
      paidAt: payment.paidAt,
      createdAt: payment.createdAt,
    })));
  }),
);

router.get(
  "/:id/receipt",
  requireAuth,
  asyncHandler(async (req, res) => {
    const buffer = await getReceipt(req.params.id, req.auth);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="CareSync-Receipt-${req.params.id}.pdf"`);
    res.setHeader("Content-Length", String(buffer.length));
    res.send(buffer);
  }),
);

module.exports = router;
