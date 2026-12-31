"use strict";

const env = require("../config/env");
const { AppError } = require("../utils/response");

function notFoundHandler(req, _res, next) {
  next(new AppError(404, `Route not found: ${req.method} ${req.path}`, "NOT_FOUND"));
}

function errorHandler(err, _req, res, _next) {
  if (res.headersSent) return;

  if (err instanceof AppError) {
    return res.status(err.statusCode).json({
      success: false,
      error: { code: err.code, message: err.message, details: err.details },
    });
  }

  // MongoDB duplicate key -> conflict; cast errors -> bad request.
  if (err && err.code === 11000) {
    const fields = Object.keys(err.keyPattern || {}).join(", ");
    return res.status(409).json({
      success: false,
      error: {
        code: "CONFLICT",
        message: "This resource already exists or conflicts with another record",
        details: fields ? { fields } : undefined,
      },
    });
  }

  if (err && (err.name === "CastError" || err.name === "BSONTypeError")) {
    return res.status(400).json({
      success: false,
      error: { code: "VALIDATION_ERROR", message: "Invalid identifier or value" },
    });
  }

  if (err && err.type === "entity.too.large") {
    return res.status(413).json({
      success: false,
      error: { code: "PAYLOAD_TOO_LARGE", message: "Request payload is too large" },
    });
  }

  if (err && (err.code === "LIMIT_FILE_SIZE" || err.name === "MulterError" || err.message === "Only JPG, PNG, and WebP images are allowed")) {
    return res.status(400).json({
      success: false,
      error: { code: "VALIDATION_ERROR", message: err.code === "LIMIT_FILE_SIZE" ? "Image must be 2 MB or smaller" : err.message },
    });
  }

  if (env.nodeEnv !== "production") {
    console.error("[CareSync API error]", err.message);
  } else {
    console.error("[CareSync API error]", err.name);
  }

  return res.status(500).json({
    success: false,
    error: {
      code: "INTERNAL_ERROR",
      message: "An unexpected server error occurred",
    },
  });
}

module.exports = { notFoundHandler, errorHandler };
