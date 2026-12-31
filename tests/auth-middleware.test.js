"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { requireAuth, requireRole, requireVerifiedOperator } = require("../src/middleware/auth");

function runMiddleware(mw, req) {
  return new Promise((resolve) => {
    const out = {};
    mw(req, out, (err) => resolve({ err: err || null, res: out }));
  });
}

test("requireAuth rejects missing Authorization header with 401", async () => {
  const { err } = await runMiddleware(requireAuth, { headers: {} });
  assert.ok(err);
  assert.equal(err.statusCode, 401);
  assert.equal(err.code, "UNAUTHORIZED");
});

test("requireAuth rejects non-Bearer and malformed Bearer tokens with 401", async () => {
  const nonBearer = await runMiddleware(requireAuth, { headers: { authorization: "Basic abc123" } });
  assert.equal(nonBearer.err?.statusCode, 401);

  const badJwt = await runMiddleware(requireAuth, { headers: { authorization: "Bearer not-a-valid-jwt" } });
  assert.equal(badJwt.err?.statusCode, 401);
});

test("requireRole enforces 401 without req.auth and 403 for wrong role", () => {
  const guard = requireRole("admin");

  let nextArg = "unset";
  guard({}, {}, (err) => { nextArg = err; });
  assert.equal(nextArg?.statusCode, 401);

  guard({ auth: { role: "user" } }, {}, (err) => { nextArg = err; });
  assert.equal(nextArg?.statusCode, 403);
  assert.equal(nextArg?.code, "FORBIDDEN");

  nextArg = "not-called";
  guard({ auth: { role: "admin" } }, {}, (err) => { nextArg = err; });
  assert.equal(nextArg, undefined);

  nextArg = "not-called";
  requireRole("operator", "admin")({ auth: { role: "operator" } }, {}, (err) => { nextArg = err; });
  assert.equal(nextArg, undefined);
});

test("requireVerifiedOperator blocks patients and unverified operators with 403", () => {
  let result = "unset";
  requireVerifiedOperator({ auth: { role: "operator", verificationStatus: "unverified" } }, {}, (err) => { result = err; });
  assert.equal(result?.statusCode, 403);

  result = "unset";
  requireVerifiedOperator({ auth: { role: "user", verificationStatus: "not-applicable" } }, {}, (err) => { result = err; });
  assert.equal(result?.statusCode, 403);

  result = "unset";
  requireVerifiedOperator({ auth: { role: "operator", verificationStatus: "verified" } }, {}, (err) => { result = err; });
  assert.equal(result, undefined);
});
