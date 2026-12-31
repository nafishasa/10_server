"use strict";

const { Router } = require("express");
const { requireAuth, requireRole, requireVerifiedOperator, optionalAuth } = require("../middleware/auth");
const { parse, z, dateSchema } = require("../utils/validation");
const { sendSuccess, asyncHandler } = require("../utils/response");
const slotService = require("../services/slotService");

const router = Router();

const listQuerySchema = z.object({
  doctorId: z.string().regex(/^[a-f\d]{24}$/i).optional(),
  date: dateSchema.optional(),
  from: dateSchema.optional(),
  to: dateSchema.optional(),
  status: z.enum(["available", "reserved", "booked", "blocked"]).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

router.get("/", optionalAuth(async (req, res) => {
  sendSuccess(res, await slotService.listSlots(parse(listQuerySchema, req.query), req.auth));
}));

router.post("/", requireAuth, requireRole("operator"), requireVerifiedOperator, asyncHandler(async (req, res) => {
  sendSuccess(res, await slotService.createSlot(req.body, req.auth), 201);
}));

router.patch("/:id", requireAuth, requireRole("operator"), requireVerifiedOperator, asyncHandler(async (req, res) => {
  sendSuccess(res, await slotService.updateSlot(req.params.id, req.body, req.auth));
}));

router.delete("/:id", requireAuth, requireRole("operator"), requireVerifiedOperator, asyncHandler(async (req, res) => {
  sendSuccess(res, await slotService.deleteSlot(req.params.id, req.auth));
}));

module.exports = router;
