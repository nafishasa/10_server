"use strict";

const { COLLECTIONS, col } = require("../config/db");
const { badRequest, forbidden, notFound, conflict } = require("../utils/response");
const { toObjectId, timeToMinutes, dateSchema, timeSchema, z, parse } = require("../utils/validation");
const { withSlotLock, hasOverlap, ACTIVE_SLOT_STATUSES } = require("./booking");

const slotInputSchema = z.object({
  date: dateSchema,
  startTime: timeSchema,
  endTime: timeSchema,
  feeBdt: z.coerce.number().min(600, "Consultation fee must be at least ৳600").max(1000000),
  mode: z.enum(["online", "in-person"]).default("online"),
});

function validateTimeRange(startTime, endTime) {
  const start = timeToMinutes(startTime);
  const end = timeToMinutes(endTime);
  if (end <= start) throw badRequest("End time must be after start time");
  if (end - start < 10 || end - start > 240) {
    throw badRequest("Slot duration must be between 10 minutes and 4 hours");
  }
}

function validateFutureDate(date) {
  if (date < new Date().toISOString().slice(0, 10)) {
    throw badRequest("Slots cannot be created in the past");
  }
}

function serializeSlot(slot) {
  return {
    id: String(slot._id),
    doctorId: String(slot.doctorId),
    doctorName: slot.doctorName || "",
    specialty: slot.specialty || "",
    departmentId: slot.departmentId || null,
    departmentName: slot.departmentName || "",
    date: slot.date,
    startTime: slot.startTime,
    endTime: slot.endTime,
    feeBdt: Number(slot.feeBdt),
    mode: slot.mode,
    status: slot.status,
    createdAt: slot.createdAt,
    updatedAt: slot.updatedAt,
  };
}

async function listSlots(query, auth) {
  const filter = {};
  if (query.doctorId) filter.doctorId = toObjectId(query.doctorId, "doctorId");
  if (query.date) filter.date = query.date;
  else if (query.from || query.to) {
    filter.date = { ...(query.from ? { $gte: query.from } : {}), ...(query.to ? { $lte: query.to } : {}) };
  }
  const isOwnerOperator = auth?.role === "operator" && query.doctorId === auth.userId;
  filter.status = isOwnerOperator
    ? (query.status || { $in: ACTIVE_SLOT_STATUSES })
    : "available";

  const slots = await col(COLLECTIONS.SLOTS)
    .find(filter)
    .sort({ date: 1, startTime: 1 })
    .limit(query.limit)
    .toArray();
  return slots.map(serializeSlot);
}

async function createSlot(input, auth) {
  const parsed = parse(slotInputSchema, input);
  validateFutureDate(parsed.date);
  validateTimeRange(parsed.startTime, parsed.endTime);

  const doctor = auth.user;
  const doctorId = auth.userId;
  const escaped = String(doctor.specialty || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const department = await col(COLLECTIONS.DEPARTMENTS).findOne({
    $or: [
      { name: new RegExp(`^${escaped}$`, "i") },
      { slug: String(doctor.departmentSlug || "") },
    ],
  });

  const created = await withSlotLock(doctorId, parsed.date, async () => {
    const overlapping = await hasOverlap(doctorId, parsed.date, parsed.startTime, parsed.endTime);
    if (overlapping) throw conflict("This time range overlaps with an existing slot or appointment");
    const now = new Date();
    const slot = {
      doctorId: toObjectId(doctorId),
      doctorName: doctor.name,
      specialty: doctor.specialty || "",
      departmentId: department?._id || null,
      departmentName: department?.name || doctor.specialty || "General Medicine",
      date: parsed.date,
      startTime: parsed.startTime,
      endTime: parsed.endTime,
      feeBdt: parsed.feeBdt,
      mode: parsed.mode,
      status: "available",
      createdAt: now,
      updatedAt: now,
    };
    const result = await col(COLLECTIONS.SLOTS).insertOne(slot);
    slot._id = result.insertedId;
    return slot;
  });
  return serializeSlot(created);
}

async function updateSlot(slotIdInput, input, auth) {
  const slotId = toObjectId(slotIdInput, "slotId");
  const parsed = parse(slotInputSchema.partial(), input);
  const doctorId = auth.userId;
  const slots = col(COLLECTIONS.SLOTS);
  const existing = await slots.findOne({ _id: slotId });
  if (!existing) throw notFound("Slot not found");
  if (String(existing.doctorId) !== doctorId) throw forbidden("You can only edit your own slots");
  if (existing.status !== "available") throw conflict("Only available slots can be edited");

  const next = { ...existing, ...parsed };
  if (parsed.date) validateFutureDate(next.date);
  validateTimeRange(next.startTime, next.endTime);

  const updated = await withSlotLock(doctorId, next.date, async () => {
    const overlapping = await hasOverlap(doctorId, next.date, next.startTime, next.endTime, slotId);
    if (overlapping) throw conflict("This time range overlaps with an existing slot or appointment");
    return slots.findOneAndUpdate(
      { _id: slotId, status: "available" },
      { $set: { ...parsed, updatedAt: new Date() } },
      { returnDocument: "after" },
    );
  });
  if (!updated) throw conflict("Slot state changed. Please refresh.");
  return serializeSlot(updated);
}

async function deleteSlot(slotIdInput, auth) {
  const slotId = toObjectId(slotIdInput, "slotId");
  const slots = col(COLLECTIONS.SLOTS);
  const existing = await slots.findOne({ _id: slotId });
  if (!existing) throw notFound("Slot not found");
  if (String(existing.doctorId) !== auth.userId) throw forbidden("You can only delete your own slots");
  if (existing.status !== "available") throw conflict("Booked or reserved slots cannot be deleted");
  await slots.deleteOne({ _id: slotId, status: "available" });
  return { deleted: true, id: String(slotId) };
}

module.exports = { listSlots, createSlot, updateSlot, deleteSlot, serializeSlot };
