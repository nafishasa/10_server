"use strict";

const express = require("express");
const { createApp } = require("../src/app");
const { connectDB } = require("../src/config/db");
const { ensureSeedData } = require("../src/services/seed");
const env = require("../src/config/env");

const serverlessApp = express();
serverlessApp.disable("x-powered-by");

let initPromise = null;

function ensureInitialized() {
  if (!initPromise) {
    initPromise = (async () => {
      env.validateRequiredEnv();
      await connectDB();
      await ensureSeedData();
    })().catch((error) => {
      initPromise = null;
      throw error;
    });
  }
  return initPromise;
}

serverlessApp.use(async (_req, res, next) => {
  try {
    await ensureInitialized();
    next();
  } catch {
    res.status(503).json({
      success: false,
      error: { code: "SERVICE_UNAVAILABLE", message: "Service is initializing. Please retry shortly." },
    });
  }
});

serverlessApp.use(createApp());

module.exports = serverlessApp;
