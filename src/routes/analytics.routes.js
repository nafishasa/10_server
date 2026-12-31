"use strict";

const { Router } = require("express");
const { requireAuth, requireRole } = require("../middleware/auth");
const { sendSuccess, asyncHandler } = require("../utils/response");
const { getOperatorAnalytics, getAdminAnalytics } = require("../services/analyticsService");

const router = Router();

router.get(
  "/operator",
  requireAuth,
  requireRole("operator"),
  asyncHandler(async (req, res) => {
    // Identity is taken exclusively from the verified JWT/session.
    sendSuccess(res, await getOperatorAnalytics(req.auth.userId));
  }),
);

router.get(
  "/admin",
  requireAuth,
  requireRole("admin"),
  asyncHandler(async (_req, res) => {
    sendSuccess(res, await getAdminAnalytics());
  }),
);

module.exports = router;
