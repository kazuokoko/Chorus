import { authFetch } from "@/lib/auth-client";

/** Whether this browser holds a live super-admin session. */
export async function hasAdminSession(): Promise<boolean> {
  const response = await fetch("/api/admin/session", { cache: "no-store" });
  const body = await response.json().catch(() => null);
  return body?.success === true;
}

/**
 * Landing page for a browser with a super-admin session, or null without one.
 * When a workspace session is active too, the workspace is the everyday panel.
 */
export async function adminLandingPath(): Promise<"/admin" | "/projects" | null> {
  if (!(await hasAdminSession())) return null;
  const workspace = await authFetch("/api/session").catch(() => null);
  return workspace?.ok ? "/projects" : "/admin";
}
