"use strict";

const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const env = require("./config/env");
const { apiLimiter } = require("./middleware/rateLimit");
const { notFoundHandler, errorHandler } = require("./middleware/error");

const healthRoutes = require("./routes/health.routes");
const authRoutes = require("./routes/auth.routes");
const departmentRoutes = require("./routes/department.routes");
const doctorRoutes = require("./routes/doctor.routes");
const slotRoutes = require("./routes/slot.routes");
const appointmentRoutes = require("./routes/appointment.routes");
const paymentRoutes = require("./routes/payment.routes");
const prescriptionRoutes = require("./routes/prescription.routes");
const reviewRoutes = require("./routes/review.routes");
const wishlistRoutes = require("./routes/wishlist.routes");
const analyticsRoutes = require("./routes/analytics.routes");
const adminRoutes = require("./routes/admin.routes");
const aiRoutes = require("./routes/ai.routes");
const uploadRoutes = require("./routes/upload.routes");

function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);

  const allowedOrigins = new Set([
    env.corsOrigin,
    env.clientUrl,
    env.authOrigin,
    "http://localhost:3000",
    "http://127.0.0.1:3000",
  ]);

  app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
  app.use(cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.has(origin.replace(/\/+$/, ""))) {
        return callback(null, true);
      }
      return callback(new Error("Origin not allowed by CORS"));
    },
    credentials: true,
    methods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  }));

  // Stripe webhook signature verification requires the exact raw request body.
  app.use("/api/payments/webhook", express.raw({ type: "application/json", limit: "1mb" }));
  app.use(express.json({ limit: "1mb" }));
  app.use(express.urlencoded({ extended: true, limit: "1mb" }));
  app.use("/api", apiLimiter);

  app.use("/api/health", healthRoutes);
  app.use("/api/auth", authRoutes.router);
  app.use("/api/departments", departmentRoutes);
  app.use("/api/doctors", doctorRoutes);
  app.use("/api/slots", slotRoutes);
  app.use("/api/appointments", appointmentRoutes);
  app.use("/api/payments", paymentRoutes);
  app.use("/api/prescriptions", prescriptionRoutes);
  app.use("/api/reviews", reviewRoutes);
  app.use("/api/wishlists", wishlistRoutes);
  app.use("/api/analytics", analyticsRoutes);
  app.use("/api/admin", adminRoutes);
  app.use("/api/ai", aiRoutes);
  app.use("/api/upload", uploadRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

module.exports = { createApp };
