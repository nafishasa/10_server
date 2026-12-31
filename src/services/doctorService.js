"use strict";

const { COLLECTIONS, col } = require("../config/db");
const { parse, z, toObjectId } = require("../utils/validation");
const { notFound } = require("../utils/response");
const { sanitizeUser } = require("../routes/auth.routes");

const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const DOCTOR_PUBLIC_PROJECTION = { password: 0, email: 0, account: 0, session: 0, licenseDocumentUrl: 0 };

const searchSchema = z.object({
  department: z.string().trim().max(120).optional(),
  specialty: z.string().trim().max(120).optional(),
  location: z.string().trim().max(120).optional(),
  q: z.string().trim().max(120).optional(),
  minFee: z.coerce.number().min(0).max(10_000_000).optional(),
  maxFee: z.coerce.number().min(0).max(10_000_000).optional(),
  minRating: z.coerce.number().min(0).max(5).optional(),
  sort: z.enum(["rating", "fee_asc", "fee_desc", "name", "newest"]).default("rating"),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(12),
});

function buildDoctorQuery(params) {
  const query = {
    role: "operator",
    verificationStatus: "verified",
    accountStatus: { $ne: "suspended" },
  };
  if (params.department) {
    query.$or = [
      { departmentName: new RegExp(`^${escapeRegex(params.department)}$`, "i") },
      { specialty: new RegExp(escapeRegex(params.department), "i") },
    ];
  }
  if (params.specialty) query.specialty = new RegExp(escapeRegex(params.specialty), "i");
  if (params.location) query.location = new RegExp(escapeRegex(params.location), "i");
  if (params.q) {
    const rx = new RegExp(escapeRegex(params.q), "i");
    query.$and = [
      ...(query.$and || []),
      { $or: [{ name: rx }, { specialty: rx }, { bio: rx }, { location: rx }, { qualifications: rx }, { clinicAffiliation: rx }] },
    ];
  }
  const fee = {};
  if (params.minFee !== undefined) fee.$gte = params.minFee;
  if (params.maxFee !== undefined) fee.$lte = params.maxFee;
  if (Object.keys(fee).length) {
    query.consultationFee = fee;
    query.$and = [...(query.$and || []), { consultationFee: { $exists: true, $type: "number" } }];
  }
  if (params.minRating !== undefined) query.ratingAverage = { $gte: params.minRating };
  return query;
}

function buildSort(sort) {
  switch (sort) {
    case "fee_asc": return { consultationFee: 1, ratingAverage: -1 };
    case "fee_desc": return { consultationFee: -1, ratingAverage: -1 };
    case "name": return { name: 1 };
    case "newest": return { createdAt: -1 };
    default: return { ratingAverage: -1, ratingCount: -1, name: 1 };
  }
}

async function searchDoctors(rawQuery) {
  const params = parse(searchSchema, rawQuery);
  const query = buildDoctorQuery(params);
  const collection = col(COLLECTIONS.USERS);
  const [total, doctors] = await Promise.all([
    collection.countDocuments(query),
    collection.find(query, { projection: DOCTOR_PUBLIC_PROJECTION })
      .sort(buildSort(params.sort))
      .skip((params.page - 1) * params.limit)
      .limit(params.limit)
      .toArray(),
  ]);
  return {
    doctors: doctors.map(sanitizeUser),
    meta: {
      page: params.page,
      limit: params.limit,
      total,
      totalPages: Math.ceil(total / params.limit),
      hasNext: params.page * params.limit < total,
      hasPrev: params.page > 1,
    },
  };
}

async function getFeaturedDoctors() {
  const doctors = await col(COLLECTIONS.USERS)
    .find({ role: "operator", verificationStatus: "verified", accountStatus: { $ne: "suspended" } }, { projection: DOCTOR_PUBLIC_PROJECTION })
    .sort({ ratingAverage: -1, ratingCount: -1, createdAt: -1 })
    .limit(6)
    .toArray();
  return doctors.map(sanitizeUser);
}

async function getDoctorDetail(idInput) {
  const doctorId = toObjectId(idInput, "doctorId");
  const doctor = await col(COLLECTIONS.USERS).findOne(
    { _id: doctorId, role: "operator", verificationStatus: "verified", accountStatus: { $ne: "suspended" } },
    { projection: DOCTOR_PUBLIC_PROJECTION },
  );
  if (!doctor) throw notFound("Verified specialist not found");

  const today = new Date().toISOString().slice(0, 10);
  const [slots, reviews] = await Promise.all([
    col(COLLECTIONS.SLOTS).find({ doctorId, status: "available", date: { $gte: today } })
      .sort({ date: 1, startTime: 1 }).limit(60).toArray(),
    col(COLLECTIONS.REVIEWS).find({ doctorId }).sort({ createdAt: -1 }).limit(10).toArray(),
  ]);
  return {
    doctor: sanitizeUser(doctor),
    slots: slots.map((slot) => ({
      id: String(slot._id),
      date: slot.date,
      startTime: slot.startTime,
      endTime: slot.endTime,
      feeBdt: Number(slot.feeBdt),
      mode: slot.mode,
      status: slot.status,
    })),
    reviews: reviews.map((review) => ({
      id: String(review._id),
      rating: review.rating,
      comment: review.comment,
      patientName: review.patientName,
      createdAt: review.createdAt,
    })),
  };
}

module.exports = { searchDoctors, getFeaturedDoctors, getDoctorDetail };
