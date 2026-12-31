"use strict";

const { MongoClient } = require("mongodb");
const env = require("./env");

const COLLECTIONS = {
  USERS: "user",
  SESSIONS: "session",
  ACCOUNTS: "account",
  VERIFICATIONS: "verification",
  JWKS: "jwks",
  DEPARTMENTS: "departments",
  SLOTS: "slots",
  SLOT_LOCKS: "slot_locks",
  APPOINTMENTS: "appointments",
  PAYMENTS: "payments",
  WEBHOOK_EVENTS: "webhook_events",
  PRESCRIPTIONS: "prescriptions",
  REVIEWS: "reviews",
  WISHLISTS: "wishlists",
};

let client = null;
let db = null;
let connecting = null;

async function connectDB() {
  if (db) return db;
  if (connecting) return connecting;

  if (!env.mongoUrl) {
    throw new Error("MONGO_URL is not configured on the server");
  }

  connecting = (async () => {
    client = new MongoClient(env.mongoUrl, {
      serverSelectionTimeoutMS: 8000,
      maxPoolSize: 20,
    });
    await client.connect();
    db = client.db();
    await ensureIndexes(db);
    return db;
  })();

  try {
    return await connecting;
  } catch (error) {
    connecting = null;
    client = null;
    throw error;
  }
}

function getDb() {
  if (!db) throw new Error("Database not initialized. Call connectDB() first.");
  return db;
}

function col(name) {
  return getDb().collection(name);
}

async function closeDB() {
  if (client) await client.close();
  client = null;
  db = null;
  connecting = null;
}

async function ensureIndexes(database) {
  // Non-destructive: createIndexes only, never drops collections or indexes.
  await Promise.all([
    database.collection(COLLECTIONS.USERS).createIndexes([
      { key: { role: 1, verificationStatus: 1 } },
      { key: { verificationStatus: 1 } },
      { key: { accountStatus: 1 } },
    ]),
    database.collection(COLLECTIONS.DEPARTMENTS).createIndexes([
      { key: { slug: 1 }, unique: true },
    ]),
    database.collection(COLLECTIONS.SLOTS).createIndexes([
      { key: { doctorId: 1, date: 1, startTime: 1 }, unique: true },
      { key: { doctorId: 1, date: 1, status: 1 } },
      { key: { date: 1, status: 1 } },
      { key: { status: 1, date: 1, startTime: 1 } },
    ]),
    database.collection(COLLECTIONS.APPOINTMENTS).createIndexes([
      { key: { appointmentCode: 1 }, unique: true },
      {
        key: { slotId: 1 },
        unique: true,
        partialFilterExpression: {
          slotId: { $exists: true },
          status: { $in: ["pending", "confirmed", "in-progress", "completed"] },
        },
      },
      { key: { patientId: 1, createdAt: -1 } },
      { key: { doctorId: 1, date: -1, startTime: 1 } },
      { key: { status: 1, createdAt: -1 } },
    ]),
    database.collection(COLLECTIONS.PAYMENTS).createIndexes([
      { key: { appointmentId: 1 }, unique: true },
      {
        key: { stripeSessionId: 1 },
        unique: true,
        partialFilterExpression: { stripeSessionId: { $type: "string" } },
      },
      { key: { stripePaymentIntentId: 1 }, sparse: true },
      { key: { status: 1, createdAt: -1 } },
    ]),
    database.collection(COLLECTIONS.WEBHOOK_EVENTS).createIndexes([
      { key: { eventId: 1 }, unique: true },
    ]),
    database.collection(COLLECTIONS.PRESCRIPTIONS).createIndexes([
      { key: { appointmentId: 1 }, unique: true },
      { key: { doctorId: 1, issuedAt: -1 } },
    ]),
    database.collection(COLLECTIONS.REVIEWS).createIndexes([
      { key: { appointmentId: 1 }, unique: true },
      { key: { doctorId: 1, createdAt: -1 } },
    ]),
    database.collection(COLLECTIONS.WISHLISTS).createIndexes([
      { key: { patientId: 1, doctorId: 1 }, unique: true },
    ]),
  ]);
}

module.exports = { COLLECTIONS, connectDB, getDb, col, closeDB, ensureIndexes };
