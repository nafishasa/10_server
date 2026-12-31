"use strict";

const { Router } = require("express");
const { COLLECTIONS, col } = require("../config/db");
const { sendSuccess, asyncHandler } = require("../utils/response");

const router = Router();

router.get(
  "/",
  asyncHandler(async (_req, res) => {
    const departments = await col(COLLECTIONS.DEPARTMENTS)
      .find({ isActive: { $ne: false } })
      .sort({ name: 1 })
      .toArray();
    sendSuccess(res, departments);
  }),
);

module.exports = router;
