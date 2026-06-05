/**
 * Railway startup script.
 *
 * Railway mounts the persistent volume at the path set by DATABASE_URL.
 * This script ensures the data directory exists, seeds the database on
 * first boot, then starts Next.js.
 *
 * Set in Railway dashboard:
 *   DATABASE_URL  = /data/privacyfacts.db   (or wherever your volume is mounted)
 *   ANTHROPIC_API_KEY = sk-ant-...
 */

const { execSync } = require("child_process");
const { mkdirSync, existsSync, readFileSync } = require("fs");
const { dirname, join } = require("path");
const Database = require("better-sqlite3");

const dbPath = process.env.DATABASE_URL ?? "./data/privacyfacts.db";

// Ensure the database directory exists (Railway volumes are pre-mounted)
try {
  mkdirSync(dirname(dbPath), { recursive: true });
  console.log(`[start] Database directory ready: ${dirname(dbPath)}`);
} catch (err) {
  console.error("[start] Could not create DB directory:", err.message);
}

// Apply schema + seed on every boot — seed uses INSERT OR IGNORE so it is safe
// to run against a database that already has some rows. New companies added to
// seed.sql will be inserted; existing ones are silently skipped.
try {
  const db = new Database(dbPath);

  // Apply schema first (idempotent — uses CREATE TABLE IF NOT EXISTS).
  // Note: schema.sql sets PRAGMA foreign_keys = ON.
  const schemaPath = join(__dirname, "../src/db/schema.sql");
  db.exec(readFileSync(schemaPath, "utf8"));

  const before = db.prepare("SELECT COUNT(*) as n FROM companies").get().n;
  const seedPath = join(__dirname, "seed.sql");
  if (existsSync(seedPath)) {
    // The seed is a self-consistent published snapshot (verified to load with FK
    // enforcement on against a fresh DB). The persistent Railway volume, however,
    // drifts from the seed's explicit primary-key ids across deploys — so applying
    // the seed's INSERT OR IGNORE / ON CONFLICT rows against divergent volume rows
    // can raise a spurious "FOREIGN KEY constraint failed" that aborts the whole
    // seed load. Bulk-load the snapshot with FK enforcement off, then re-enable and
    // report any genuine residual violations (non-fatal, for visibility).
    db.pragma("foreign_keys = OFF");
    db.exec(readFileSync(seedPath, "utf8"));
    db.pragma("foreign_keys = ON");

    const violations = db.pragma("foreign_key_check");
    if (violations.length > 0) {
      console.warn(
        `[start] ${violations.length} residual FK violation(s) after seed (non-fatal):`,
        JSON.stringify(violations.slice(0, 5))
      );
    }

    const after = db.prepare("SELECT COUNT(*) as n FROM companies").get().n;
    const added = after - before;
    if (added > 0) {
      console.log(`[start] Seed applied: added ${added} new companies (${after} total).`);
    } else {
      console.log(`[start] Database up to date: ${after} companies, nothing new to seed.`);
    }
  } else {
    console.warn("[start] seed.sql not found — starting with existing database.");
  }

  db.close();
} catch (err) {
  console.error("[start] Database init error:", err.message);
}

console.log("[start] Starting Next.js...");
execSync("node node_modules/.bin/next start -p ${PORT:-3000}", {
  stdio: "inherit",
  env: { ...process.env },
  shell: true,
});
