"use strict";

const { Router } = require("express");
const { requireAuth, requireRole } = require("../middleware/auth");
const { parse, z, toObjectId } = require("../utils/validation");
const { sendSuccess, asyncHandler } = require("../utils/response");
const adminService = require("../services/adminService");

const router = Router();
router.use(requireAuth, requireRole("admin"));

const querySchema = z.object({
  q: z.string().trim().max(120).optional(),
  role: z.enum(["user", "operator", "admin"]).optional(),
  verificationStatus: z.enum(["unverified", "pending", "verified", "rejected", "suspended"]).optional(),
  accountStatus: z.enum(["active", "suspended"]).optional(),
  status: z.enum(["pending", "confirmed", "in-progress", "completed", "cancelled"]).optional(),
  paymentStatus: z.enum(["pending", "paid", "failed", "refunded"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

router.get("/users", asyncHandler(async (req, res) => {
  sendSuccess(res, await adminService.listUsers(parse(querySchema, req.query)));
}));

router.patch("/users/:id/status", asyncHandler(async (req, res) => {
  const { accountStatus } = parse(z.object({ accountStatus: z.enum(["active", "suspended"]) }), req.body);
  sendSuccess(res, await adminService.updateUserStatus(
    toObjectId(req.params.id, "userId"), accountStatus, req.auth.userId,
  ));
}));

router.patch("/users/:id/role", asyncHandler(async (req, res) => {
  const { role } = parse(z.object({ role: z.enum(["user", "operator", "admin"]) }), req.body);
  sendSuccess(res, await adminService.updateUserRole(
    toObjectId(req.params.id, "userId"), role, req.auth.userId,
  ));
}));

router.get("/verifications", asyncHandler(async (req, res) => {
  const { q, page, limit } = parse(querySchema, req.query);
  const filter = { role: "operator", verificationStatus: { $in: ["pending", "unverified", "rejected", "suspended"] } };
  if (q) {
    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const rx = new RegExp(escaped, "i");
    filter.$or = [{ name: rx }, { email: rx }, { medicalRegistrationNumber: rx }];
  }
  const { col } = require("../config/db");
  const [total, applications] = await Promise.all([
    col("user").countDocuments(filter),
    col("user").find(filter, { projection: { password: 0 } }).sort({ createdAt: -1 })
      .skip((page - 1) * limit).limit(limit).toArray(),
  ]);
  const { sanitizeUser } = require("./auth.routes");
  sendSuccess(res, applications.map(sanitizeUser), 200, { total, page, limit, totalPages: Math.ceil(total / limit) });
}));

router.post("/verifications/:id/review", asyncHandler(async (req, res) => {
  const input = parse(
    z.object({
      action: z.enum(["approve", "reject", "suspend", "reactivate"]),
      notes: z.string().trim().max(1000).optional(),
    }),
    req.body,
  );
  sendSuccess(res, await adminService.reviewDoctor(
    toObjectId(req.params.id, "userId"), input.action, input.notes || "", req.auth.userId,
  ));
}));

router.get("/departments", asyncHandler(async (_req, res) => {
  sendSuccess(res, await adminService.listDepartments());
}));

router.post("/departments", asyncHandler(async (req, res) => {
  const input = parse(z.object({
    name: z.string().trim().min(2).max(100),
    slug: z.string().trim().min(2).max(100).regex(/^[a-z0-9-]+$/),
    description: z.string().trim().max(500).optional(),
    icon: z.string().trim().max(50).optional(),
    isActive: z.boolean().optional(),
  }), req.body);
  sendSuccess(res, await adminService.createDepartment(input), 201);
}));

router.patch("/departments/:id", asyncHandler(async (req, res) => {
  const input = parse(z.object({
    name: z.string().trim().min(2).max(100).optional(),
    slug: z.string().trim().min(2).max(100).regex(/^[a-z0-9-]+$/).optional(),
    description: z.string().trim().max(500).optional(),
    icon: z.string().trim().max(50).optional(),
    isActive: z.boolean().optional(),
  }), req.body);
  sendSuccess(res, await adminService.updateDepartment(toObjectId(req.params.id, "departmentId"), input));
}));

router.delete("/departments/:id", asyncHandler(async (req, res) => {
  sendSuccess(res, await adminService.deleteDepartment(toObjectId(req.params.id, "departmentId")));
}));

router.get("/appointments", asyncHandler(async (req, res) => {
  sendSuccess(res, await adminService.listAllAppointments(parse(querySchema, req.query)));
}));

router.patch("/appointments/:id/status", asyncHandler(async (req, res) => {
  const input = parse(z.object({
    status: z.enum(["pending", "confirmed", "in-progress", "completed", "cancelled"]),
    reason: z.string().trim().max(500).optional(),
  }), req.body);
  sendSuccess(res, await adminService.updateAppointmentStatus(
    toObjectId(req.params.id, "appointmentId"), input.status, input.reason,
  ));
}));

module.exports = router;
