"use strict";

const { COLLECTIONS, col } = require("../config/db");
const { AppError, badRequest, forbidden, notFound, conflict } = require("../utils/response");
const { toObjectId } = require("../utils/validation");
const { sanitizeUser } = require("../routes/auth.routes");
const { serializeAppointment } = require("./appointmentService");

const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

async function listUsers(query = {}) {
  const filter = {};
  if (query.role && ["user", "operator", "admin"].includes(query.role)) filter.role = query.role;
  if (query.verificationStatus) filter.verificationStatus = query.verificationStatus;
  if (query.accountStatus) filter.accountStatus = query.accountStatus;
  if (query.q) {
    const rx = new RegExp(escapeRegex(query.q), "i");
    filter.$or = [{ name: rx }, { email: rx }, { specialty: rx }];
  }
  const limit = Math.min(Number(query.limit) || 50, 100);
  const page = Math.max(Number(query.page) || 1, 1);
  const [total, users] = await Promise.all([
    col(COLLECTIONS.USERS).countDocuments(filter),
    col(COLLECTIONS.USERS)
      .find(filter, { projection: { password: 0 } })
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .toArray(),
  ]);
  return {
    users: users.map(sanitizeUser),
    meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
  };
}

async function updateUserStatus(targetUserId, accountStatus, actingAdminId) {
  if (!["active", "suspended"].includes(accountStatus)) throw badRequest("Invalid account status");
  if (String(targetUserId) === String(actingAdminId)) {
    throw forbidden("You cannot suspend or reactivate your own admin account");
  }
  const target = await col(COLLECTIONS.USERS).findOne({ _id: targetUserId });
  if (!target) throw notFound("User not found");
  if (target.role === "admin" && accountStatus === "suspended") {
    throw forbidden("Admin accounts cannot be suspended through this endpoint");
  }
  const updated = await col(COLLECTIONS.USERS).findOneAndUpdate(
    { _id: targetUserId },
    { $set: { accountStatus, updatedAt: new Date() } },
    { returnDocument: "after", projection: { password: 0 } },
  );
  if (accountStatus === "suspended") {
    await col(COLLECTIONS.SESSIONS).deleteMany({ userId: targetUserId });
  }
  return sanitizeUser(updated);
}

async function updateUserRole(targetUserId, role, actingAdminId) {
  if (!["user", "operator", "admin"].includes(role)) throw badRequest("Invalid role");
  if (String(targetUserId) === String(actingAdminId)) {
    throw forbidden("You cannot change your own role");
  }
  const target = await col(COLLECTIONS.USERS).findOne({ _id: targetUserId });
  if (!target) throw notFound("User not found");
  if (target.role === "admin" && role !== "admin") {
    const adminCount = await col(COLLECTIONS.USERS).countDocuments({ role: "admin" });
    if (adminCount <= 1) throw conflict("Cannot demote the last remaining admin");
  }
  const verificationStatus = role === "operator"
    ? (target.verificationStatus === "verified" ? "verified" : "unverified")
    : "not-applicable";
  const updated = await col(COLLECTIONS.USERS).findOneAndUpdate(
    { _id: targetUserId },
    { $set: { role, verificationStatus, updatedAt: new Date() } },
    { returnDocument: "after", projection: { password: 0 } },
  );
  return sanitizeUser(updated);
}

async function reviewDoctor(targetUserId, action, notes = "", actingAdminId = null) {
  if (String(targetUserId) === String(actingAdminId)) {
    throw forbidden("You cannot review your own verification");
  }
  const target = await col(COLLECTIONS.USERS).findOne({ _id: targetUserId });
  if (!target || target.role !== "operator") throw notFound("Operator account not found");

  let verificationStatus;
  let accountStatus = target.accountStatus || "active";
  let verificationBadge = target.verificationBadge || false;
  const set = { reviewedAt: new Date(), reviewedBy: actingAdminId ? toObjectId(actingAdminId) : null, updatedAt: new Date() };

  switch (action) {
    case "approve":
      verificationStatus = "verified";
      verificationBadge = true;
      accountStatus = "active";
      set.rejectedReason = "";
      break;
    case "reject":
      verificationStatus = "rejected";
      verificationBadge = false;
      set.rejectedReason = notes || "Application did not meet verification requirements";
      break;
    case "suspend":
      verificationStatus = "suspended";
      verificationBadge = false;
      accountStatus = "suspended";
      break;
    case "reactivate":
      verificationStatus = target.medicalRegistrationNumber ? "verified" : "unverified";
      verificationBadge = Boolean(target.medicalRegistrationNumber);
      accountStatus = "active";
      set.rejectedReason = "";
      break;
    default:
      throw badRequest("Invalid verification action");
  }

  set.verificationStatus = verificationStatus;
  set.accountStatus = accountStatus;
  set.verificationBadge = verificationBadge;
  if (notes) set.reviewNotes = notes.slice(0, 1000);

  const updated = await col(COLLECTIONS.USERS).findOneAndUpdate(
    { _id: targetUserId },
    { $set: set },
    { returnDocument: "after", projection: { password: 0 } },
  );
  if (accountStatus === "suspended") {
    await col(COLLECTIONS.SESSIONS).deleteMany({ userId: targetUserId });
  }
  return sanitizeUser(updated);
}

async function listDepartments() {
  return col(COLLECTIONS.DEPARTMENTS).find({}).sort({ name: 1 }).toArray();
}

async function createDepartment(input) {
  const now = new Date();
  const doc = {
    name: input.name,
    slug: input.slug,
    description: input.description || "",
    icon: input.icon || "stethoscope",
    isActive: input.isActive !== false,
    createdAt: now,
    updatedAt: now,
  };
  const result = await col(COLLECTIONS.DEPARTMENTS).insertOne(doc);
  doc._id = result.insertedId;
  return doc;
}

async function updateDepartment(id, input) {
  const updated = await col(COLLECTIONS.DEPARTMENTS).findOneAndUpdate(
    { _id: id },
    { $set: { ...input, updatedAt: new Date() } },
    { returnDocument: "after" },
  );
  if (!updated) throw notFound("Department not found");
  return updated;
}

async function deleteDepartment(id) {
  const used = await col(COLLECTIONS.APPOINTMENTS).countDocuments({ departmentId: id }, { limit: 1 });
  if (used > 0) {
    // Preserve historical appointment data: deactivate instead of deleting.
    const updated = await col(COLLECTIONS.DEPARTMENTS).findOneAndUpdate(
      { _id: id },
      { $set: { isActive: false, updatedAt: new Date() } },
      { returnDocument: "after" },
    );
    return { deleted: false, deactivated: true, department: updated };
  }
  await col(COLLECTIONS.DEPARTMENTS).deleteOne({ _id: id });
  return { deleted: true, deactivated: false, id: String(id) };
}

async function listAllAppointments(query = {}) {
  const filter = {};
  if (query.status) filter.status = query.status;
  if (query.paymentStatus) filter.paymentStatus = query.paymentStatus;
  if (query.q) {
    const rx = new RegExp(escapeRegex(query.q), "i");
    filter.$or = [{ appointmentCode: rx }, { patientName: rx }, { doctorName: rx }];
  }
  const limit = Math.min(Number(query.limit) || 50, 100);
  const page = Math.max(Number(query.page) || 1, 1);
  const [total, items] = await Promise.all([
    col(COLLECTIONS.APPOINTMENTS).countDocuments(filter),
    col(COLLECTIONS.APPOINTMENTS)
      .find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .toArray(),
  ]);
  return {
    appointments: items.map(serializeAppointment),
    meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
  };
}

async function updateAppointmentStatus(id, status, reason = "") {
  if (!["pending", "confirmed", "in-progress", "completed", "cancelled"].includes(status)) {
    throw badRequest("Invalid appointment status");
  }
  const existing = await col(COLLECTIONS.APPOINTMENTS).findOne({ _id: id });
  if (!existing) throw notFound("Appointment not found");
  const set = { status, updatedAt: new Date() };
  if (status === "cancelled") {
    set.cancellationReason = reason || "Cancelled by administrator";
    set.cancelledBy = "admin";
    await col(COLLECTIONS.SLOTS).updateOne(
      { _id: existing.slotId, status: { $in: ["reserved", "booked"] } },
      { $set: { status: "available" }, $unset: { reservedAt: "", reservedBy: "" } },
    );
  }
  const updated = await col(COLLECTIONS.APPOINTMENTS).findOneAndUpdate(
    { _id: id },
    { $set: set },
    { returnDocument: "after" },
  );
  return serializeAppointment(updated);
}

module.exports = {
  listUsers,
  updateUserStatus,
  updateUserRole,
  reviewDoctor,
  listDepartments,
  createDepartment,
  updateDepartment,
  deleteDepartment,
  listAllAppointments,
  updateAppointmentStatus,
};
