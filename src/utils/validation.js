"use strict";

const { z } = require("zod");
const { badRequest } = require("./response");

function parse(schema, data) {
  const result = schema.safeParse(data);
  if (!result.success) {
    const details = result.error.issues.map((issue) => ({
      path: issue.path.join("."),
      message: issue.message,
    }));
    throw badRequest("Invalid request data", details);
  }
  return result.data;
}

const objectIdSchema = z.string().regex(/^[a-f\d]{24}$/i, "Invalid identifier");
const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD");
const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Time must be HH:MM (24h)");

function toObjectId(value, field = "id") {
  const { ObjectId } = require("mongodb");
  if (value instanceof ObjectId) {
    return value;
  }
  if (typeof value !== "string" || !/^[a-f\d]{24}$/i.test(value)) {
    throw badRequest(`Invalid ${field}`);
  }
  return new ObjectId(value);
}

function timeToMinutes(time) {
  const [hours, minutes] = time.split(":").map(Number);
  return hours * 60 + minutes;
}

function safeString(value, max = 200) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

module.exports = {
  z,
  parse,
  objectIdSchema,
  dateSchema,
  timeSchema,
  toObjectId,
  timeToMinutes,
  safeString,
};
