import { createClient } from "npm:@supabase/supabase-js@2";

export function calendarStore() {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("Kalender-Speicher nicht konfiguriert.");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export async function readCalendar(season: string, ids: string[]) {
  const { data, error } = await calendarStore().from("nbv_calendar_snapshots")
    .select("discipline_id, events, fetched_at").eq("season", season).in("discipline_id", ids);
  if (error) throw error;
  return data || [];
}

export async function canRefreshCalendar(request: Request) {
  const client = calendarStore();
  const token = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) return false;
  const { data: user, error } = await client.auth.getUser(token);
  if (error || !user.user) return false;
  const { data: role, error: roleError } = await client.from("user_roles")
    .select("role, calendar_access, admin_center_access").eq("user_id", user.user.id).maybeSingle();
  return !roleError && !!role && (role.role === "admin" || role.calendar_access === "edit" || role.admin_center_access === true);
}
