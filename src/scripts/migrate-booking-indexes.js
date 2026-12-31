"use strict";

// Opt-in one-time migration for H3 unique partial indexes.
// READ-ONLY by default! Pass --apply to actually drop and recreate outdated indexes:
//   node src/scripts/migrate-booking-indexes.js           (dry-run / inspect only)
//   node src/scripts/migrate-booking-indexes.js --dry-run (dry-run / inspect only)
//   node src/scripts/migrate-booking-indexes.js --apply   (drop & recreate target indexes)
//
// Targets:
//   1. appointments.slotId_1       -> unique only for non-cancelled appointments
//   2. payments.stripeSessionId_1  -> unique only when stripeSessionId is a string
//
// Existing documents are NEVER modified or deleted.
const { MongoClient } = require("mongodb");
const env = require("../config/env");
const { COLLECTIONS } = require("../config/db");

const ACTIVE_APPOINTMENT_STATUSES = ["pending", "confirmed", "in-progress", "completed"];

const TARGET_INDEXES = [
  {
    collection: COLLECTIONS.APPOINTMENTS,
    name: "slotId_1",
    key: { slotId: 1 },
    unique: true,
    partialFilterExpression: {
      slotId: { $exists: true },
      status: { $in: ACTIVE_APPOINTMENT_STATUSES },
    },
    duplicatePipeline: [
      {
        $match: {
          slotId: { $exists: true },
          status: { $in: ACTIVE_APPOINTMENT_STATUSES },
        },
      },
      { $group: { _id: "$slotId", count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
      { $limit: 5 },
    ],
  },
  {
    collection: COLLECTIONS.PAYMENTS,
    name: "stripeSessionId_1",
    key: { stripeSessionId: 1 },
    unique: true,
    partialFilterExpression: {
      stripeSessionId: { $type: "string" },
    },
    duplicatePipeline: [
      { $match: { stripeSessionId: { $type: "string" } } },
      { $group: { _id: "$stripeSessionId", count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
      { $limit: 5 },
    ],
  },
];

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = canonicalize(value[key]);
    }
    return out;
  }
  return value;
}

function deepEqual(a, b) {
  return JSON.stringify(canonicalize(a ?? null)) === JSON.stringify(canonicalize(b ?? null));
}

async function listIndexesSafe(collection) {
  try {
    return await collection.indexes();
  } catch (error) {
    if (error && error.code === 26) return null; // NamespaceNotFound (collection not created yet)
    throw error;
  }
}

function matchesTarget(existing, target) {
  return Boolean(
    existing &&
      existing.unique === target.unique &&
      deepEqual(existing.key, target.key) &&
      deepEqual(existing.partialFilterExpression, target.partialFilterExpression),
  );
}

async function runMigration(db, { apply = false } = {}) {
  const report = [];

  // Phase 1: Inspect every target index and run read-only duplicate preflight checks.
  for (const target of TARGET_INDEXES) {
    const collection = db.collection(target.collection);
    const indexes = await listIndexesSafe(collection);
    const existing = indexes ? indexes.find((idx) => idx.name === target.name) || null : null;
    const matches = matchesTarget(existing, target);
    const duplicates = indexes ? await collection.aggregate(target.duplicatePipeline).toArray() : [];

    const entry = {
      collection: target.collection,
      name: target.name,
      collectionExists: indexes !== null,
      existing: existing
        ? {
            name: existing.name,
            key: existing.key,
            unique: Boolean(existing.unique),
            partialFilterExpression: existing.partialFilterExpression ?? null,
          }
        : null,
      matchesExpected: matches,
      duplicateConflicts: duplicates.length,
      action: matches
        ? "skip_already_matches"
        : duplicates.length > 0
          ? "abort_duplicates_found"
          : existing
            ? "drop_and_recreate"
            : "create",
    };
    report.push(entry);

    console.log(`\n[migrate] ${target.collection}.${target.name}`);
    console.log(`  collection exists : ${entry.collectionExists}`);
    console.log(`  existing index    : ${entry.existing ? JSON.stringify(entry.existing) : "none"}`);
    console.log(`  expected filter   : ${JSON.stringify(target.partialFilterExpression)}`);
    console.log(`  duplicate groups  : ${entry.duplicateConflicts}`);
    console.log(`  planned action    : ${entry.action}`);
  }

  const conflicts = report.filter((r) => r.duplicateConflicts > 0);
  if (conflicts.length > 0) {
    throw new Error(
      `Aborting migration: duplicate data conflicts found on ${conflicts.map((c) => `${c.collection}.${c.name}`).join(", ")}. No indexes were dropped.`,
    );
  }

  if (!apply) {
    console.log("\n[migrate] Dry-run complete. No database indexes or documents were changed.");
    console.log("[migrate] Re-run with --apply to execute the planned index changes.");
    return { applied: false, report };
  }

  // Phase 2: Apply each target index one at a time, recreating immediately after drop.
  for (const target of TARGET_INDEXES) {
    const entry = report.find((r) => r.collection === target.collection && r.name === target.name);
    if (entry.action === "skip_already_matches") continue;

    const collection = db.collection(target.collection);
    if (entry.action === "drop_and_recreate") {
      console.log(`\n[migrate] Rollback definition for ${target.collection}.${target.name}:`);
      console.log(`  ${JSON.stringify(entry.existing)}`);
      console.log(`[migrate] Dropping outdated index ${target.collection}.${target.name} ...`);
      await collection.dropIndex(target.name);
    }

    console.log(`[migrate] Creating index ${target.collection}.${target.name} ...`);
    await collection.createIndex(target.key, {
      name: target.name,
      unique: target.unique,
      partialFilterExpression: target.partialFilterExpression,
    });

    const updatedIndexes = await listIndexesSafe(collection);
    const verified = updatedIndexes ? updatedIndexes.find((idx) => idx.name === target.name) : null;
    if (!matchesTarget(verified, target)) {
      throw new Error(`Verification failed for ${target.collection}.${target.name} after creation`);
    }
    console.log(`[migrate] Verified ${target.collection}.${target.name} matches expected definition.`);
  }

  console.log("\n[migrate] Migration complete. All target indexes verified.");
  return { applied: true, report };
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");

  if (!env.mongoUrl) {
    throw new Error("MONGO_URL is not configured on the server");
  }

  const client = new MongoClient(env.mongoUrl, {
    serverSelectionTimeoutMS: 8000,
  });

  try {
    await client.connect();
    await runMigration(client.db(), { apply });
  } finally {
    await client.close();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error("[migrate] Failed:", error.message);
    process.exit(1);
  });
}

module.exports = { runMigration, deepEqual, matchesTarget, TARGET_INDEXES };
