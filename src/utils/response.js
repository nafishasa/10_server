"use strict";

class AppError extends Error {
  constructor(statusCode, message, code = "ERROR", details = undefined) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    this.isOperational = true;
  }
}

const badRequest = (message, details) => new AppError(400, message, "VALIDATION_ERROR", details);
const unauthorized = (message = "Authentication required") => new AppError(401, message, "UNAUTHORIZED");
const forbidden = (message = "You do not have permission for this action") => new AppError(403, message, "FORBIDDEN");
const notFound = (message = "Resource not found") => new AppError(404, message, "NOT_FOUND");
const conflict = (message, details) => new AppError(409, message, "CONFLICT", details);

function sendSuccess(res, data, statusCode = 200, meta = undefined) {
  const payload = { success: true, data };
  if (meta) payload.meta = meta;
  return res.status(statusCode).json(payload);
}

function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

module.exports = {
  AppError,
  badRequest,
  unauthorized,
  forbidden,
  notFound,
  conflict,
  sendSuccess,
  asyncHandler,
};
