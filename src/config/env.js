"use strict";

const path = require("path");
const fs = require("fs");
const dotenv = require("dotenv");

// Primary configuration always comes from 10server/.env.
dotenv.config({ path: path.resolve(__dirname, "../../.env") });

// Fallback to the frontend env file for shared non-public configuration
// when the backend file does not define them. Values are never logged or copied.
const frontendEnvPath = path.resolve(__dirname, "../../../10/.env");
let frontendEnv = {};
if (fs.existsSync(frontendEnvPath)) {
  frontendEnv = dotenv.parse(fs.readFileSync(frontendEnvPath));
  for (const name of ["GOOGLE_GEMINI_API_KEY", "BETTER_AUTH_URL"]) {
    if (!process.env[name] && frontendEnv[name]) {
      process.env[name] = frontendEnv[name];
    }
  }
}

const cleanUrl = (value, fallback) => (value ? value.replace(/\/+$/, "") : fallback);

// Better Auth runs in the Next.js frontend. Its public origin is used to fetch JWKS
// and validate iss/aud, even when BETTER_AUTH_URL in this file points at the API server.
const authOrigin = cleanUrl(
  process.env.CORS_ORIGIN || process.env.CLIENT_URL || frontendEnv.BETTER_AUTH_URL,
  "http://localhost:3000",
);

const env = {
  port: Number(process.env.PORT) || 3001,
  nodeEnv: process.env.NODE_ENV || "development",
  mongoUrl: process.env.MONGO_URL || "",
  betterAuthUrl: cleanUrl(process.env.BETTER_AUTH_URL, "http://localhost:3001"),
  authOrigin,
  corsOrigin: cleanUrl(process.env.CORS_ORIGIN, authOrigin),
  clientUrl: cleanUrl(process.env.CLIENT_URL, authOrigin),
  stripeSecretKey: process.env.STRIPE_SECRET_KEY || "",
  stripeWebhookSecret: process.env.STRIPE_WEBHOOK_SECRET || "",
  googleApiKey: process.env.GOOGLE_GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "",
  imgbbApiKey: process.env.IMAGE_BB || process.env.IMGBB_API_KEY || "",
};

function validateRequiredEnv() {
  const required = ["MONGO_URL", "STRIPE_SECRET_KEY", "CORS_ORIGIN"];
  const missing = required.filter((name) => !process.env[name]);
  if (missing.length) {
    throw new Error(`Missing required server environment variables: ${missing.join(", ")}`);
  }
}

module.exports = env;
module.exports.validateRequiredEnv = validateRequiredEnv;
