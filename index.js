"use strict";

const env = require("./src/config/env");
const { createApp } = require("./src/app");
const { connectDB, closeDB } = require("./src/config/db");
const { ensureSeedData } = require("./src/services/seed");

async function start() {
  env.validateRequiredEnv();
  await connectDB();
  await ensureSeedData();
  const app = createApp();
  const server = app.listen(env.port, () => {
    console.log(`[CareSync API] listening on http://localhost:${env.port}`);
    console.log(`[CareSync API] auth origin: ${env.authOrigin}`);
    console.log(`[CareSync API] stripe webhook: ${env.stripeWebhookSecret ? "configured" : "optional (not configured)"}`);
  });

  const shutdown = async () => {
    server.close(async () => {
      await closeDB();
      process.exit(0);
    });
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

start().catch((error) => {
  console.error("[CareSync API] failed to start:", error.message);
  process.exit(1);
});
