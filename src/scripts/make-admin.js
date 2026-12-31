"use strict";

// Explicit server-side admin promotion. Never auto-assigns admin rights.
// Usage: npm run make-admin -- user@example.com
const { connectDB, closeDB, COLLECTIONS, col } = require("../config/db");

async function main() {
  const email = process.argv[2];
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    console.error("Usage: npm run make-admin -- <existing-user-email>");
    process.exit(1);
  }
  await connectDB();
  const user = await col(COLLECTIONS.USERS).findOneAndUpdate(
    { email: email.toLowerCase() },
    { $set: { role: "admin", verificationStatus: "not-applicable", accountStatus: "active", updatedAt: new Date() } },
    { returnDocument: "after" },
  );
  if (!user) {
    console.error("No user found with that email. Register first.");
    await closeDB();
    process.exit(1);
  }
  console.log(`Admin role granted to ${user.email}.`);
  await closeDB();
}

main().catch(async (error) => {
  console.error("Failed to grant admin role:", error.message);
  await closeDB().catch(() => {});
  process.exit(1);
});
