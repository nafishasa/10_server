"use strict";

const env = require("../config/env");
const { COLLECTIONS, col } = require("../config/db");
const { forbidden, unauthorized, asyncHandler } = require("../utils/response");
const { toObjectId } = require("../utils/validation");

// Better Auth signs session JWTs with its own managed JWKS (EdDSA by default).
// Express validates signature, issuer, audience, expiry, and live session/user state
// without ever receiving the Better Auth secret.
// `jose` is loaded via dynamic import() so it works under ESM-only webapi builds and
// CJS hosts (including Vercel serverless) without require(esm) errors.
let josePromise = null;
const getJose = () => (josePromise ||= import("jose"));

let jwksPromise = null;
const getJwks = () =>
  (jwksPromise ||= getJose().then(({ createRemoteJWKSet }) =>
    createRemoteJWKSet(new URL(`${env.authOrigin}/api/auth/jwks`), {
      cacheMaxAge: 600_000,
      cooldownDuration: 30_000,
    })
  ));

const requireAuth = asyncHandler(async (req, _res, next) => {
  const header = req.headers.authorization || "";
  if (!header.startsWith("Bearer ")) {
    throw unauthorized("Missing authentication token");
  }
  const token = header.slice(7).trim();
  if (!token) throw unauthorized("Missing authentication token");

  let payload;
  try {
    const [{ jwtVerify }, jwks] = await Promise.all([getJose(), getJwks()]);
    ({ payload } = await jwtVerify(token, jwks, {
      issuer: env.authOrigin,
      audience: env.authOrigin,
      algorithms: ["EdDSA", "RS256", "ES256"],
      clockTolerance: 5,
    }));
  } catch {
    throw unauthorized("Invalid or expired authentication token");
  }

  if (!payload.sub || !payload.sid) {
    throw unauthorized("Invalid token claims");
  }

  let userId;
  let sessionId;
  try {
    userId = toObjectId(payload.sub, "subject");
    sessionId = toObjectId(payload.sid, "session");
  } catch {
    throw unauthorized("Invalid token claims");
  }

  const session = await col(COLLECTIONS.SESSIONS).findOne({
    _id: sessionId,
    userId,
    expiresAt: { $gt: new Date() },
  });
  if (!session) {
    throw unauthorized("Session is no longer active");
  }

  const user = await col(COLLECTIONS.USERS).findOne(
    { _id: userId },
    { projection: { password: 0 } },
  );
  if (!user) throw unauthorized("Account not found");
  if (user.accountStatus === "suspended") {
    throw forbidden("Your account has been suspended");
  }

  const role = ["admin", "operator", "user"].includes(user.role) ? user.role : "user";

  req.auth = {
    userId: user._id.toHexString(),
    user,
    role,
    verificationStatus: user.verificationStatus || "unverified",
    sessionId: sessionId.toHexString(),
  };
  next();
});

function requireRole(...roles) {
  return (req, _res, next) => {
    if (!req.auth) return next(unauthorized());
    if (!roles.includes(req.auth.role)) {
      return next(forbidden("Insufficient permissions for this resource"));
    }
    return next();
  };
}

function requireVerifiedOperator(req, _res, next) {
  if (!req.auth) return next(unauthorized());
  if (req.auth.role !== "operator") {
    return next(forbidden("Operator role required"));
  }
  if (req.auth.verificationStatus !== "verified") {
    return next(forbidden("Your operator account must be verified before performing this action"));
  }
  return next();
}

function optionalAuth(handler) {
  return asyncHandler(async (req, res, next) => {
    const header = req.headers.authorization || "";
    if (!header.startsWith("Bearer ")) {
      return handler(req, res, next);
    }
    try {
      await new Promise((resolve, reject) => {
        requireAuth(req, res, (err) => (err ? reject(err) : resolve()));
      });
    } catch {
      // Invalid optional token is ignored rather than failing a public route.
      req.auth = undefined;
    }
    return handler(req, res, next);
  });
}

module.exports = { requireAuth, requireRole, requireVerifiedOperator, optionalAuth };
