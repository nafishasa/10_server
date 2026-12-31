"use strict";

const { Router } = require("express");
const { requireAuth, requireRole, requireVerifiedOperator } = require("../middleware/auth");
const { sendSuccess, asyncHandler } = require("../utils/response");
const appointmentService = require("../services/appointmentService");

const router = Router();

router.post("/", requireAuth, requireRole("user"), asyncHandler(async (req, res) => {
  sendSuccess(res, await appointmentService.bookAppointment(req.body, req.auth), 201);
}));

router.post("/cancel-by-code", requireAuth, requireRole("user"), asyncHandler(async (req, res) => {
  sendSuccess(res, await appointmentService.cancelPendingByCode(req.body, req.auth));
}));

router.get("/", requireAuth, asyncHandler(async (req, res) => {
  const result = await appointmentService.listAppointments(req.query, req.auth);
  sendSuccess(res, result.items, 200, result.meta);
}));

router.get("/:id", requireAuth, asyncHandler(async (req, res) => {
  sendSuccess(res, await appointmentService.getAppointmentDetail(req.params.id, req.auth));
}));

router.patch("/:id/status", requireAuth, asyncHandler(async (req, res) => {
  sendSuccess(res, await appointmentService.updateAppointmentStatus(req.params.id, req.body, req.auth));
}));

router.patch("/:id/notes", requireAuth, requireRole("operator"), requireVerifiedOperator, asyncHandler(async (req, res) => {
  sendSuccess(res, await appointmentService.updateConsultationNotes(req.params.id, req.body, req.auth));
}));

module.exports = router;
