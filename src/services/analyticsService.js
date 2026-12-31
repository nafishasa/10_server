"use strict";

const { COLLECTIONS, col } = require("../config/db");
const { toObjectId } = require("../utils/validation");

async function getOperatorAnalytics(operatorId) {
  const doctorId = toObjectId(operatorId, "doctorId");

  // Challenge 1: genuine MongoDB aggregation with $match, $group, $project.
  const [appointmentStats, revenueStats, monthlyVolume, ratings] = await Promise.all([
    col(COLLECTIONS.APPOINTMENTS)
      .aggregate([
        { $match: { doctorId } },
        {
          $group: {
            _id: "$doctorId",
            totalAppointments: { $sum: 1 },
            upcomingAppointments: {
              $sum: { $cond: [{ $in: ["$status", ["pending", "confirmed"]] }, 1, 0] },
            },
            completedAppointments: { $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] } },
            cancelledAppointments: { $sum: { $cond: [{ $eq: ["$status", "cancelled"] }, 1, 0] } },
          },
        },
        {
          $project: {
            _id: 0,
            doctorId: "$_id",
            totalAppointments: 1,
            upcomingAppointments: 1,
            completedAppointments: 1,
            cancelledAppointments: 1,
          },
        },
      ])
      .toArray(),
    col(COLLECTIONS.PAYMENTS)
      .aggregate([
        { $match: { doctorId, status: "paid" } },
        {
          $group: {
            _id: "$doctorId",
            totalRevenue: { $sum: "$amount" },
            paidTransactions: { $sum: 1 },
          },
        },
        {
          $project: {
            _id: 0,
            doctorId: "$_id",
            totalRevenue: 1,
            paidTransactions: 1,
          },
        },
      ])
      .toArray(),
    col(COLLECTIONS.APPOINTMENTS)
      .aggregate([
        { $match: { doctorId } },
        {
          $group: {
            _id: { year: { $year: "$createdAt" }, month: { $month: "$createdAt" } },
            appointments: { $sum: 1 },
            completed: { $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] } },
            revenue: { $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, "$feeBdt", 0] } },
          },
        },
        {
          $project: {
            _id: 0,
            year: "$_id.year",
            month: "$_id.month",
            period: {
              $concat: [
                { $toString: "$_id.year" },
                "-",
                { $cond: [{ $lt: ["$_id.month", 10] }, { $concat: ["0", { $toString: "$_id.month" }] }, { $toString: "$_id.month" }] },
              ],
            },
            appointments: 1,
            completed: 1,
            revenue: 1,
          },
        },
        { $sort: { period: 1 } },
      ])
      .toArray(),
    col(COLLECTIONS.REVIEWS)
      .aggregate([
        { $match: { doctorId } },
        {
          $group: {
            _id: "$doctorId",
            averageRating: { $avg: "$rating" },
            ratingCount: { $sum: 1 },
          },
        },
        {
          $project: {
            _id: 0,
            doctorId: "$_id",
            averageRating: { $round: ["$averageRating", 1] },
            ratingCount: 1,
          },
        },
      ])
      .toArray(),
  ]);

  const overview = appointmentStats[0] || {
    totalAppointments: 0,
    upcomingAppointments: 0,
    completedAppointments: 0,
    cancelledAppointments: 0,
  };
  const revenue = revenueStats[0] || { totalRevenue: 0, paidTransactions: 0 };
  const rating = ratings[0] || { averageRating: 0, ratingCount: 0 };

  return {
    overview,
    revenue,
    monthlyVolume,
    ratings: [rating],
    averageRating: Number(rating.averageRating || 0),
  };
}

async function getAdminAnalytics() {
  const [userStats, appointmentStats, revenueStats, specialties] = await Promise.all([
    col(COLLECTIONS.USERS)
      .aggregate([
        { $match: { role: { $in: ["user", "operator", "admin"] } } },
        {
          $group: {
            _id: "$role",
            count: { $sum: 1 },
            verified: { $sum: { $cond: [{ $eq: ["$verificationStatus", "verified"] }, 1, 0] } },
            pending: { $sum: { $cond: [{ $eq: ["$verificationStatus", "pending"] }, 1, 0] } },
          },
        },
        { $project: { _id: 0, role: "$_id", count: 1, verified: 1, pending: 1 } },
      ])
      .toArray(),
    col(COLLECTIONS.APPOINTMENTS)
      .aggregate([
        { $match: {} },
        {
          $group: {
            _id: "$status",
            count: { $sum: 1 },
          },
        },
        { $project: { _id: 0, status: "$_id", count: 1 } },
      ])
      .toArray(),
    col(COLLECTIONS.PAYMENTS)
      .aggregate([
        { $match: { status: "paid" } },
        {
          $group: {
            _id: "$currency",
            totalRevenue: { $sum: "$amount" },
            transactions: { $sum: 1 },
          },
        },
        { $project: { _id: 0, currency: "$_id", totalRevenue: 1, transactions: 1 } },
      ])
      .toArray(),
    col(COLLECTIONS.APPOINTMENTS)
      .aggregate([
        { $match: { status: { $ne: "cancelled" } } },
        { $group: { _id: "$departmentName", appointments: { $sum: 1 }, revenue: { $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, "$feeBdt", 0] } } } },
        { $project: { _id: 0, specialty: "$_id", appointments: 1, revenue: 1 } },
        { $sort: { appointments: -1 } },
        { $limit: 8 },
      ])
      .toArray(),
  ]);

  const roleSummary = { totalUsers: 0, totalPatients: 0, totalOperators: 0, verifiedDoctors: 0, pendingDoctorApplications: 0 };
  for (const row of userStats) {
    roleSummary.totalUsers += row.count;
    if (row.role === "user") roleSummary.totalPatients += row.count;
    if (row.role === "operator") {
      roleSummary.totalOperators += row.count;
      roleSummary.verifiedDoctors += row.verified;
      roleSummary.pendingDoctorApplications += row.pending;
    }
  }

  const statusSummary = { activeAppointments: 0, completedAppointments: 0, totalAppointments: 0 };
  for (const row of appointmentStats) {
    statusSummary.totalAppointments += row.count;
    if (["pending", "confirmed", "in-progress"].includes(row.status)) statusSummary.activeAppointments += row.count;
    if (row.status === "completed") statusSummary.completedAppointments += row.count;
  }

  const totalPlatformRevenue = revenueStats.reduce((sum, row) => sum + Number(row.totalRevenue || 0), 0);

  return {
    users: roleSummary,
    appointments: statusSummary,
    revenue: { totalPlatformRevenue, byCurrency: revenueStats },
    topSpecialties: specialties,
  };
}

module.exports = { getOperatorAnalytics, getAdminAnalytics };
