import { randomBytes, randomUUID, scryptSync } from "node:crypto";
import { getSupabaseServiceClient, isStandaloneMode, query } from "../shared/supabase.mjs";

const DEFAULT_USERS = [
  ["operator@hiveweb.local", "Workflow Operator", "operator", "operator123"],
  ["senior@hiveweb.local", "Senior Reviewer", "senior", "senior123"],
  ["admin@hiveweb.local", "Admin Operator", "admin", "admin123"],
];

export async function seedAuthUsers(users = DEFAULT_USERS) {
  if (isStandaloneMode()) {
    for (const [email, displayName, role, password] of users) {
      const normalizedEmail = email.trim().toLowerCase();
      const userId = randomUUID();
      await query(
        `insert into auth.users (id, email, created_at)
         values (?, ?, now())
         on conflict (email) do nothing`,
        [userId, normalizedEmail],
      );
      const row = await query("select id from auth.users where email = ? limit 1", [normalizedEmail]);
      await query(
        `insert into profiles (id, email, display_name, role, password_hash, created_at)
         values (?, ?, ?, ?, ?, now())
         on conflict (id) do update set
           email = excluded.email,
           display_name = excluded.display_name,
           role = excluded.role,
           password_hash = excluded.password_hash`,
        [row[0].id, normalizedEmail, displayName, role, makePasswordRecord(password)],
      );
    }
    return;
  }

  const client = getSupabaseServiceClient();
  for (const [email, displayName, role, password] of users) {
    const normalizedEmail = email.trim().toLowerCase();
    const { data, error } = await client.auth.admin.createUser({
      email: normalizedEmail,
      password,
      email_confirm: true,
      user_metadata: { display_name: displayName, role },
    });
    if (error && !String(error.message || "").toLowerCase().includes("already")) throw error;

    let userId = data?.user?.id;
    if (!userId) {
      const { data: listData, error: listError } = await client.auth.admin.listUsers();
      if (listError) throw listError;
      userId = listData?.users?.find((user) => user.email?.toLowerCase() === normalizedEmail)?.id;
    }
    if (!userId) throw new Error(`Unable to find Supabase user ${normalizedEmail}`);

    await query(
      `insert into profiles (id, email, display_name, role, created_at)
       values (?, ?, ?, ?, now())
       on conflict (id) do update set
         email = excluded.email,
         display_name = excluded.display_name,
         role = excluded.role`,
      [userId, normalizedEmail, displayName, role],
    );
  }
}

function makePasswordRecord(password) {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}
