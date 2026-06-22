import { resolve } from "node:path";
import { runSqlFile } from "../shared/supabase.mjs";
import { seedAuthUsers } from "./supabase-users.mjs";

const ROOT = resolve(import.meta.dirname, "..");

await runSqlFile(resolve(ROOT, "ops", "schema-supabase.sql"));
await seedAuthUsers();
console.log("Supabase schema and default users are ready.");
