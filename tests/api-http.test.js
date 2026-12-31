"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createApp } = require("../src/app");
const { connectDB, closeDB } = require("../src/config/db");

let server;
let baseUrl;

test.before(async () => {
  await connectDB();
  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await closeDB();
});

test("GET /api/health returns 200 with connected database", async () => {
  const res = await fetch(`${baseUrl}/api/health`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.success, true);
  assert.equal(body.database, "connected");
});

test("unknown routes return structured 404 JSON", async () => {
  const res = await fetch(`${baseUrl}/api/definitely-not-a-route`);
  assert.equal(res.status, 404);
  const body = await res.json();
  assert.equal(body.success, false);
  assert.equal(body.error.code, "NOT_FOUND");
});

const protectedRoutes = [
  ["GET", "/api/auth/me"],
  ["GET", "/api/appointments"],
  ["POST", "/api/appointments"],
  ["GET", "/api/payments/history"],
  ["GET", "/api/payments/000000000000000000000000/receipt"],
  ["GET", "/api/payments/"],
  ["GET", "/api/analytics/operator"],
  ["GET", "/api/analytics/admin"],
  ["GET", "/api/admin/users"],
  ["POST", "/api/slots"],
  ["GET", "/api/wishlists"],
  ["POST", "/api/prescriptions"],
];

for (const [method, path] of protectedRoutes) {
  test(`${method} ${path} returns 401 without a JWT`, async () => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: method === "GET" ? undefined : "{}",
    });
    assert.equal(res.status, 401);
    const body = await res.json();
    assert.equal(body.success, false);
    assert.equal(body.error.code, "UNAUTHORIZED");
  });
}

test("protected routes return 401 for a malformed Bearer token", async () => {
  const res = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Authorization: "Bearer invalid.token.value" },
  });
  assert.equal(res.status, 401);
});

test("AI chat validation rejects empty messages with 400 and never leaks internals", async () => {
  const res = await fetch(`${baseUrl}/api/ai/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: "   " }),
  });
  assert.equal(res.status, 400);
  const remaining = res.headers.get("ratelimit-remaining");
  const body = await res.json();
  assert.equal(body.success, false);
  assert.equal(body.error.code, "VALIDATION_ERROR");
  console.log(`[test] AI limiter remaining after validation test: ${remaining}`);
});

test("Stripe webhook without configured secret returns safe 503 (raw body route works)", async () => {
  const res = await fetch(`${baseUrl}/api/payments/webhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "stripe-signature": "t=1,v1=fake" },
    body: JSON.stringify({ id: "evt_fake", type: "checkout.session.completed" }),
  });
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.equal(body.success, false);
  assert.equal(body.error.code, "SERVICE_UNAVAILABLE");
});

test("CORS allows configured frontend origin and rejects untrusted origin", async () => {
  const allowed = await fetch(`${baseUrl}/api/departments`, {
    headers: { Origin: "http://localhost:3000" },
  });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get("access-control-allow-origin"), "http://localhost:3000");

  const rejected = await fetch(`${baseUrl}/api/departments`, {
    headers: { Origin: "https://evil.example" },
  });
  assert.notEqual(rejected.status, 200);
});
