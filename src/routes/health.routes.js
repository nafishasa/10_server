"use strict";

const { Router } = require("express");
const { getDb } = require("../config/db");
const { sendSuccess, asyncHandler, AppError } = require("../utils/response");

const router = Router();

router.get(
  "/",
  asyncHandler(async (_req, res) => {
    let database = "unknown";
    try {
      const result = await getDb().command({ ping: 1 });
      database = result.ok === 1 ? "connected" : "degraded";
    } catch {
      throw new AppError(503, "Database is unavailable", "SERVICE_UNAVAILABLE");
    }
    res.json({
      success: true,
      service: "CareSync API",
      database,
      timestamp: new Date().toISOString(),
    });
  }),
);

module.exports = router;
