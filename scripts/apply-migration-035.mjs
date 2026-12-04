#!/usr/bin/env node
/**
 * Apply supabase/migrations/035_sync_pitch_electric_inventory.sql
 *
 * Usage:
 *   DATABASE_URL='postgresql://...' node scripts/apply-migration-035.mjs
 *   SUPABASE_DB_PASSWORD='...' node scripts/apply-migration-035.mjs
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PROJECT_REF = "kkefsiihuozospzavzmg";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationPath = path.join(
  __dirname,
  "..",
  "supabase",
  "migrations",
  "035_sync_pitch_electric_inventory.sql"
);
const sql = readFileSync(migrationPath, "utf8");

function buildDatabaseUrl() {
  if (process.env.DATABASE_URL?.trim()) return process.env.DATABASE_URL.trim();
  const password = process.env.SUPABASE_DB_PASSWORD?.trim();
  if (!password) return null;
  const host = process.env.SUPABASE_DB_HOST?.trim() || `db.${PROJECT_REF}.supabase.co`;
  const user = process.env.SUPABASE_DB_USER?.trim() || "postgres";
  const port = process.env.SUPABASE_DB_PORT?.trim() || "5432";
  const database = process.env.SUPABASE_DB_NAME?.trim() || "postgres";
  return `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${database}`;
}

async function main() {
  const url = buildDatabaseUrl();
  if (!url) {
    console.error(
      "Defina DATABASE_URL ou SUPABASE_DB_PASSWORD para aplicar a migração 035."
    );
    process.exit(1);
  }

  const { Client } = await import("pg");
  const client = new Client({
    connectionString: url,
    ssl: { rejectUnauthorized: false },
  });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query(sql);
    await client.query("COMMIT");
    console.log("✓ Migração 035 aplicada (category / max_amperage alinhados com electric).");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
