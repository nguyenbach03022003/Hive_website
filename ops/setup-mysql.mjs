import { resolve } from "node:path";
import { ensureDatabaseExists, runSqlFile } from "../shared/mysql.mjs";

const schemaPath = resolve(import.meta.dirname, "schema.sql");

await ensureDatabaseExists();
await runSqlFile(schemaPath);

console.log("MySQL schema is ready.");
