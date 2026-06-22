import "dotenv/config";
import { createClient } from "@supabase/supabase-js";
import { Pool } from "pg";
import { readFile } from "node:fs/promises";

function envInt(name, fallback) {
  const value = Number(process.env[name] || fallback);
  return Number.isFinite(value) ? value : fallback;
}

export function supabaseUrl() {
  return process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "http://127.0.0.1:54321";
}

export function supabaseAnonKey() {
  return process.env.SUPABASE_ANON_KEY || "";
}

export function supabaseServiceRoleKey() {
  return process.env.SUPABASE_SERVICE_ROLE_KEY || "";
}

export function isStandaloneMode() {
  return String(process.env.SUPABASE_MODE || "").toLowerCase() === "standalone";
}

export function postgresConfig() {
  if (process.env.SUPABASE_DB_URL || process.env.DATABASE_URL) {
    return {
      connectionString: process.env.SUPABASE_DB_URL || process.env.DATABASE_URL,
      max: envInt("DB_POOL_SIZE", 10),
    };
  }
  return {
    host: process.env.DB_HOST || "127.0.0.1",
    port: envInt("DB_PORT", 54322),
    user: process.env.DB_USER || "postgres",
    password: process.env.DB_PASSWORD || "postgres",
    database: process.env.DB_NAME || "postgres",
    max: envInt("DB_POOL_SIZE", 10),
  };
}

let pool;
let anonClient;
let serviceClient;

export function getPool() {
  if (!pool) pool = new Pool(postgresConfig());
  return pool;
}

export async function closePool() {
  if (!pool) return;
  const activePool = pool;
  pool = undefined;
  await activePool.end();
}

function toPostgresParams(sql, params) {
  let index = 0;
  const text = String(sql).replace(/\?/g, () => `$${++index}`);
  return { text, values: params };
}

export async function query(sql, params = []) {
  const { text, values } = toPostgresParams(sql, params);
  const result = await getPool().query(text, values);
  return result.rows;
}

export async function execute(sql, params = []) {
  const { text, values } = toPostgresParams(sql, params);
  const result = await getPool().query(text, values);
  return {
    ...result,
    affectedRows: result.rowCount,
    insertId: result.rows?.[0]?.id,
  };
}

export async function one(sql, params = []) {
  const rows = await query(sql, params);
  return rows[0] || null;
}

export async function withTransaction(callback) {
  const client = await getPool().connect();
  try {
    await client.query("begin");
    const api = {
      query: async (sql, params = []) => {
        const { text, values } = toPostgresParams(sql, params);
        return (await client.query(text, values)).rows;
      },
      execute: async (sql, params = []) => {
        const { text, values } = toPostgresParams(sql, params);
        const result = await client.query(text, values);
        return { ...result, affectedRows: result.rowCount, insertId: result.rows?.[0]?.id };
      },
      one: async (sql, params = []) => {
        const rows = await api.query(sql, params);
        return rows[0] || null;
      },
    };
    const result = await callback(api);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

export async function runSqlFile(filePath) {
  const sql = await readFile(filePath, "utf8");
  await getPool().query(sql);
}

export function getSupabaseAnonClient() {
  if (!supabaseAnonKey()) throw new Error("SUPABASE_ANON_KEY is required");
  if (!anonClient) {
    anonClient = createClient(supabaseUrl(), supabaseAnonKey(), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return anonClient;
}

export function getSupabaseServiceClient() {
  if (!supabaseServiceRoleKey()) throw new Error("SUPABASE_SERVICE_ROLE_KEY is required");
  if (!serviceClient) {
    serviceClient = createClient(supabaseUrl(), supabaseServiceRoleKey(), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return serviceClient;
}

export async function ensureStorageBucket(bucket = process.env.SUPABASE_STORAGE_BUCKET || "hive-web") {
  if (isStandaloneMode()) return bucket;
  const client = getSupabaseServiceClient();
  const { data: buckets, error: listError } = await client.storage.listBuckets();
  if (listError) throw listError;
  if (buckets?.some((entry) => entry.name === bucket)) return bucket;
  const { error } = await client.storage.createBucket(bucket, { public: false });
  if (error) throw error;
  return bucket;
}
