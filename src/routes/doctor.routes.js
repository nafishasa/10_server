"use strict";

const { Router } = require("express");
const { sendSuccess, asyncHandler } = require("../utils/response");
const doctorService = require("../services/doctorService");

const router = Router();

router.get("/", asyncHandler(async (req, res) => {
  const result = await doctorService.searchDoctors(req.query);
  sendSuccess(res, result.doctors, 200, result.meta);
}));

router.get("/featured", asyncHandler(async (_req, res) => {
  sendSuccess(res, await doctorService.getFeaturedDoctors());
}));

router.get("/:id", asyncHandler(async (req, res) => {
  sendSuccess(res, await doctorService.getDoctorDetail(req.params.id));
}));

module.exports = router;
