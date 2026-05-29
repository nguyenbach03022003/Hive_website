import mysql from "mysql2/promise";
import { readFile } from "node:fs/promises";

function envInt(name, fallback) {
  const value = Number(process.env[name] || fallback);
  return Number.isFinite(value) ? value : fallback;
}

function assertDatabaseName(name) {
  if (!/^[a-zA-Z0-9_]+$/.test(name)) {
    throw new Error(`Invalid DB_NAME: ${name}`);
  }
  return name;
}

export function mysqlConfig(includeDatabase = true) {
  const database = assertDatabaseName(process.env.DB_NAME || "hive_web");
  return {
    host: process.env.DB_HOST || "127.0.0.1",
    port: envInt("DB_PORT", 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    ...(includeDatabase ? { database } : {}),
    charset: "utf8mb4",
    waitForConnections: true,
    connectionLimit: envInt("DB_POOL_SIZE", 10),
  };
}

let pool;

export function getPool() {
  if (!pool) {
    pool = mysql.createPool(mysqlConfig(true));
  }
  return pool;
}

export async function closePool() {
  if (!pool) return;
  const activePool = pool;
  pool = undefined;
  await activePool.end();
}

export async function query(sql, params = []) {
  const [rows] = await getPool().query(sql, params);
  return rows;
}

export async function execute(sql, params = []) {
  const [result] = await getPool().execute(sql, params);
  return result;
}

export async function one(sql, params = []) {
  const rows = await query(sql, params);
  return rows[0] || null;
}

export async function withTransaction(callback) {
  const connection = await getPool().getConnection();
  try {
    await connection.beginTransaction();
    const api = {
      query: async (sql, params = []) => {
        const [rows] = await connection.query(sql, params);
        return rows;
      },
      execute: async (sql, params = []) => {
        const [result] = await connection.execute(sql, params);
        return result;
      },
      one: async (sql, params = []) => {
        const [rows] = await connection.query(sql, params);
        return rows[0] || null;
      },
    };
    const result = await callback(api);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

export async function ensureDatabaseExists() {
  const config = mysqlConfig(false);
  const database = assertDatabaseName(process.env.DB_NAME || "hive_web");
  const connection = await mysql.createConnection({
    ...config,
    multipleStatements: true,
  });
  try {
    await connection.query(`create database if not exists \`${database}\` character set utf8mb4 collate utf8mb4_unicode_ci`);
  } finally {
    await connection.end();
  }
}

export async function runSqlFile(filePath) {
  const sql = await readFile(filePath, "utf8");
  const connection = await mysql.createConnection({
    ...mysqlConfig(true),
    multipleStatements: true,
  });
  try {
    await connection.query(sql);
  } finally {
    await connection.end();
  }
}
