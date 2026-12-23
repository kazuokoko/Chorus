import { describe, expect, it } from "vitest";
import { POST } from "../route";

describe("POST /api/auth/logout", () => {
  it.each(["user_session", "oidc_access_token", "admin_session"])("expires %s", async (name) => {
    const cookie = (await POST()).cookies.get(name);
    expect(cookie).toMatchObject({ value: "", maxAge: 0 });
  });
});
