"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { ObjectId } = require("mongodb");

const dbPath = require.resolve("../src/config/db");
const { ObjectId: MongoObjectId } = require("mongodb");

function matches(doc, query) {
  return Object.entries(query || {}).every(([key, cond]) => {
    if (key === "$or") return cond.some((sub) => matches(doc, sub));
    if (key === "$and") return cond.every((sub) => matches(doc, sub));
    const value = doc[key];
    if (cond instanceof RegExp) return typeof value === "string" && cond.test(value);
    if (cond !== null && typeof cond === "object" && !(cond instanceof ObjectId) && !Array.isArray(cond)) {
      return Object.entries(cond).every(([op, operand]) => {
        if (op === "$in") return operand.some((v) => matches({ v }, { v }));
        if (op === "$ne") return String(value) !== String(operand) && !(operand instanceof ObjectId && value instanceof ObjectId && value.equals(operand));
        if (op === "$lt") return value < operand;
        if (op === "$gt") return value > operand;
        if (op === "$gte") return value >= operand;
        if (op === "$lte") return value <= operand;
        if (op === "$exists") return (value !== undefined) === operand;
        if (op === "$type") return operand === "number" && typeof value === "number";
        return false;
      });
    }
    if (value instanceof ObjectId && cond instanceof ObjectId) return value.equals(cond);
    return value === cond;
  });
}

function makeMemoryCollection(initial = []) {
  const docs = [...initial];
  return {
    docs,
    async insertOne(doc) {
      if (docs.some((d) => String(d._id) === String(doc._id))) {
        const err = new Error("duplicate key");
        err.code = 11000;
        throw err;
      }
      const stored = { ...doc, _id: doc._id || new MongoObjectId() };
      docs.push(stored);
      return { insertedId: stored._id };
    },
    async findOne(query) {
      return docs.find((d) => matches(d, query)) || null;
    },
    find(query = {}) {
      return docs.filter((d) => matches(d, query));
    },
    async findOneAndUpdate(query, update) {
      const doc = docs.find((d) => matches(d, query));
      if (!doc) return null;
      Object.assign(doc, update.$set || {});
      return doc;
    },
    async updateOne(query, update) {
      const doc = docs.find((d) => matches(d, query));
      if (!doc) return { modifiedCount: 0 };
      Object.assign(doc, update.$set || {});
      for (const k of Object.keys(update.$unset || {})) delete doc[k];
      return { modifiedCount: 1 };
    },
    async deleteOne(query) {
      const idx = docs.findIndex((d) => matches(d, query));
      if (idx >= 0) docs.splice(idx, 1);
      return { deletedCount: idx >= 0 ? 1 : 0 };
    },
  };
}

const doctorId = new MongoObjectId();
const patientAId = new MongoObjectId();
const patientBId = new MongoObjectId();
const futureDate = new Date(Date.now() + 5 * 86400_000).toISOString().slice(0, 10);

const slot = {
  _id: new MongoObjectId(),
  doctorId,
  date: futureDate,
  startTime: "10:00",
  endTime: "10:30",
  feeBdt: 1000,
  mode: "online",
  status: "available",
};

const collections = {
  user: makeMemoryCollection([
    { _id: patientAId, name: "Patient A", email: "a@example.com", role: "user" },
    { _id: patientBId, name: "Patient B", email: "b@example.com", role: "user" },
    { _id: doctorId, name: "Dr. Test", role: "operator", verificationStatus: "verified", accountStatus: "active", specialty: "Cardiology" },
  ]),
  slots: makeMemoryCollection([slot]),
  appointments: makeMemoryCollection([]),
  payments: makeMemoryCollection([]),
  slot_locks: makeMemoryCollection([]),
};

require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: {
    COLLECTIONS: {
      USERS: "user",
      SLOTS: "slots",
      APPOINTMENTS: "appointments",
      PAYMENTS: "payments",
      SLOT_LOCKS: "slot_locks",
    },
    col: (name) => collections[name],
  },
};

const { createBookingReservation, generateAppointmentCode } = require("../src/services/booking");
const doctorService = require("../src/services/doctorService");

test("generateAppointmentCode produces unique coded references", () => {
  const a = generateAppointmentCode("2027-01-15");
  const b = generateAppointmentCode("2027-01-15");
  assert.match(a, /^CS-20270115-[A-F0-9]{6}$/);
  assert.notEqual(a, b);
});

test("concurrent booking requests for the same slot cannot double-book", async () => {
  const results = await Promise.allSettled([
    createBookingReservation({ slotId: String(slot._id), patientId: String(patientAId), symptoms: "chest tightness" }),
    createBookingReservation({ slotId: String(slot._id), patientId: String(patientBId), symptoms: "checkup" }),
  ]);

  const fulfilled = results.filter((r) => r.status === "fulfilled");
  const rejected = results.filter((r) => r.status === "rejected");

  assert.equal(fulfilled.length, 1, "exactly one concurrent booking should succeed");
  assert.equal(rejected.length, 1, "second concurrent booking must be rejected");
  assert.equal(rejected[0].reason.statusCode, 409);
  assert.equal(rejected[0].reason.code, "CONFLICT");

  assert.equal(collections.appointments.docs.length, 1);
  assert.equal(collections.payments.docs.length, 1);
  assert.equal(slot.status, "reserved");
});

test("booking still rejects a slot that overlaps another booked appointment for the same doctor", async (t) => {
  const slotB = {
    _id: new MongoObjectId(),
    doctorId,
    date: futureDate,
    startTime: "10:15",
    endTime: "10:45",
    feeBdt: 1000,
    mode: "online",
    status: "available",
  };
  collections.slots.docs.push(slotB);
  t.after(() => {
    const idx = collections.slots.docs.findIndex((s) => s._id.equals(slotB._id));
    if (idx >= 0) collections.slots.docs.splice(idx, 1);
  });

  await assert.rejects(
    () => createBookingReservation({ slotId: String(slotB._id), patientId: String(patientBId) }),
    (err) => err.statusCode === 409 && err.code === "CONFLICT",
  );
  assert.equal(collections.appointments.docs.length, 1);
});

test("searchDoctors applies compound filters, sort, projection, and skip/limit pagination", async (t) => {
  const calls = {};
  const fakeRows = [
    {
      _id: new ObjectId(),
      name: "Dr. Cardio",
      email: "private@example.com",
      role: "operator",
      verificationStatus: "verified",
      consultationFee: 800,
      specialty: "Cardiology",
    },
  ];

  const userCollection = {
    countDocuments: t.mock.fn(async (query) => {
      calls.countQuery = query;
      return 25;
    }),
    find: t.mock.fn((query, options) => {
      calls.findQuery = query;
      calls.findOptions = options;
      return {
        sort(s) { calls.sort = s; return this; },
        skip(n) { calls.skip = n; return this; },
        limit(n) { calls.limit = n; return this; },
        async toArray() {
          // Apply exclusion projection like MongoDB does.
          const proj = options?.projection || {};
          return fakeRows.map((row) => {
            const copy = { ...row };
            for (const [k, v] of Object.entries(proj)) if (v === 0) delete copy[k];
            return copy;
          });
        },
      };
    }),
  };

  const originalUsers = collections.user;
  collections.user = userCollection;
  t.after(() => { collections.user = originalUsers; });

  const result = await doctorService.searchDoctors({
    department: "Cardiology",
    specialty: "Cardio",
    location: "Dhaka",
    q: "heart",
    minFee: "600",
    maxFee: "2000",
    minRating: "4",
    sort: "fee_asc",
    page: "2",
    limit: "10",
  });

  assert.equal(calls.findQuery.role, "operator");
  assert.equal(calls.findQuery.verificationStatus, "verified");
  assert.deepEqual(calls.findQuery.accountStatus, { $ne: "suspended" });
  assert.ok(calls.findQuery.specialty instanceof RegExp);
  assert.ok(calls.findQuery.location instanceof RegExp);
  assert.ok(Array.isArray(calls.findQuery.$and) && calls.findQuery.$and.length >= 2);
  assert.deepEqual(calls.findQuery.consultationFee, { $gte: 600, $lte: 2000 });
  assert.deepEqual(calls.findQuery.ratingAverage, { $gte: 4 });

  assert.deepEqual(calls.sort, { consultationFee: 1, ratingAverage: -1 });
  assert.equal(calls.skip, 10);
  assert.equal(calls.limit, 10);
  assert.equal(calls.findOptions.projection.password, 0);
  assert.equal(calls.findOptions.projection.email, 0);

  assert.deepEqual(result.meta, {
    page: 2,
    limit: 10,
    total: 25,
    totalPages: 3,
    hasNext: true,
    hasPrev: true,
  });
  assert.equal(result.doctors[0].email, undefined, "doctor email must not be exposed in public search");
  assert.equal(typeof result.doctors[0].id, "string");
});

test("searchDoctors rejects invalid sort and out-of-range limits with 400", async () => {
  await assert.rejects(() => doctorService.searchDoctors({ sort: "price_hack" }), (err) => err.statusCode === 400);
  await assert.rejects(() => doctorService.searchDoctors({ limit: "5000" }), (err) => err.statusCode === 400);
});
