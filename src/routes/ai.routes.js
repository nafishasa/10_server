"use strict";

const { Router } = require("express");
const { aiLimiter } = require("../middleware/rateLimit");
const { parse, z } = require("../utils/validation");
const { sendSuccess, asyncHandler } = require("../utils/response");
const { getHealthGuidance } = require("../services/ai");

const router = Router();

const historyItemSchema = z.object({
  role: z.enum(["user", "assistant", "model"]),
  text: z.string().trim().min(1).max(2000),
});

const chatSchema = z.object({
  message: z.string().trim().min(1, "Please enter a message").max(1200, "Message must be 1200 characters or fewer"),
  history: z.array(historyItemSchema).max(30).optional().default([]),
});

router.post(
  "/chat",
  aiLimiter,
  asyncHandler(async (req, res) => {
    const { message, history } = parse(chatSchema, req.body);
    sendSuccess(res, await getHealthGuidance(message, history));
  }),
);

module.exports = router;
