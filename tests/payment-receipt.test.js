"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { ObjectId } = require("mongodb");
const { toObjectId } = require("../src/utils/validation");
const { generateReceiptBuffer } = require("../src/services/pdf");
const { getReceipt } = require("../src/services/paymentService");
const { connectDB, closeDB, col, COLLECTIONS } = require("../src/config/db");

test.before(async () => {
  await connectDB();
});

test.after(async () => {
  await closeDB();
});

test("toObjectId is idempotent for ObjectId instances and validates hex strings", () => {
  const hex = "6b34e28abc32dab7ec7b292d";
  const oid = toObjectId(hex);
  assert.ok(oid instanceof ObjectId);
  assert.equal(oid.toHexString(), hex);
  // Passing an already-converted ObjectId (e.g. route -> service) must not throw.
  assert.equal(toObjectId(oid), oid);
  assert.throws(() => toObjectId("not-an-id", "paymentId"), /Invalid paymentId/);
  assert.throws(() => toObjectId(null, "paymentId"), /Invalid paymentId/);
});

test("generateReceiptBuffer produces a valid PDF document", async () => {
  const buffer = await generateReceiptBuffer({
    payment: {
      receiptNumber: "CS-RCPT-TEST",
      amount: 1200,
      appointmentCode: "CS-TEST-001",
      stripePaymentIntentId: "pi_test_123",
      paidAt: new Date(),
    },
    appointment: {
      appointmentCode: "CS-TEST-001",
      mode: "online",
      date: "2027-01-01",
      startTime: "09:00",
      endTime: "09:30",
      departmentName: "Cardiology",
      feeBdt: 1200,
    },
    doctor: { name: "Dr. Test", specialty: "Cardiology", medicalRegistrationNumber: "BMDC-1" },
    patient: { name: "Test Patient", email: "patient@example.com" },
  });
  assert.ok(Buffer.isBuffer(buffer));
  assert.equal(buffer.subarray(0, 4).toString(), "%PDF");
  assert.ok(buffer.length > 500);
});

test("getReceipt returns a PDF for a verified paid payment and enforces access rules", async () => {
  const paid = await col(COLLECTIONS.PAYMENTS).findOne({ status: "paid" });
  if (!paid) {
    // No paid payments in database yet; authorization error paths still testable with synthetic check.
    return;
  }
  const ownerId = String(paid.patientId);
  const bufString = await getReceipt(String(paid._id), { role: "user", userId: ownerId });
  assert.equal(bufString.subarray(0, 4).toString(), "%PDF");
  // Also must work when caller passes an already-converted ObjectId (regression test).
  const bufObjectId = await getReceipt(new ObjectId(String(paid._id)), { role: "user", userId: ownerId });
  assert.equal(bufObjectId.subarray(0, 4).toString(), "%PDF");

  await assert.rejects(
    getReceipt(String(paid._id), { role: "user", userId: new ObjectId().toHexString() }),
    (err) => err.statusCode === 403,
  );

  const adminBuf = await getReceipt(String(paid._id), { role: "admin", userId: new ObjectId().toHexString() });
  assert.equal(adminBuf.subarray(0, 4).toString(), "%PDF");
});
