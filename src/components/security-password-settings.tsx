"use client";

// src/components/security-password-settings.tsx
// Settings "Password & Security" card. Renders ONLY after GET
// /api/users/me/security proves the signed-in user has a local Chorus
// credential (localCredentialEnabled) — OIDC-only users never see it. The
// form posts { currentPassword, newPassword } to POST /api/users/me/password;
// a successful change bumps sessionVersion server-side and kills the current
// session, so we route the user back to /login?passwordChanged=1 to sign in
// again with the new password.
//
// Thẻ "Mật khẩu & Bảo mật" trong Cài đặt. Chỉ render sau khi GET
// /api/users/me/security chứng minh người dùng có credential local
// (localCredentialEnabled) — người dùng chỉ OIDC không bao giờ thấy thẻ này.
// Đổi mật khẩu thành công sẽ bump sessionVersion phía server và giết phiên hiện
// tại, nên điều hướng người dùng về /login?passwordChanged=1 để đăng nhập lại.

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { ShieldCheck } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useRouter } from "@/hooks/use-progress-router";
import { authFetch } from "@/lib/auth-client";
import { clientLogger } from "@/lib/logger-client";
import { PasswordChangeForm, type PasswordChangeSubmitResult } from "@/components/password-change-form";

/** Shape of GET /api/users/me/security's `data` payload (secret-free subset). */
interface OwnSecurityState {
  localCredentialEnabled?: boolean;
  passwordChangeRequired?: boolean;
  sessionScope?: string;
}

/**
 * Map an HTTP failure of POST /api/users/me/password to a localized error key
 * inside the given namespace. Ánh xạ lỗi HTTP của POST /api/users/me/password
 * thành khóa lỗi đã localize trong namespace cho trước.
 */
export function mapPasswordChangeErrorKey(status: number, message: string | undefined): string {
  if (status === 401) return "sessionExpired";
  if (status === 409) return "noLocalCredential";
  if (message && /current password/i.test(message)) return "currentPasswordIncorrect";
  if (message && message.startsWith("Password")) return "passwordPolicy";
  return "unknownError";
}

/**
 * Settings security/password card. Hidden entirely unless the server reports a
 * local credential. Thẻ bảo mật/mật khẩu trong Cài đặt; ẩn hoàn toàn trừ khi
 * server báo có local credential.
 */
export function SecurityPasswordSettings() {
  const t = useTranslations("settings.securityPassword");
  const router = useRouter();
  const [visible, setVisible] = useState(false);

  // Probe the security posture on mount. A 401 or any failure hides the card
  // (fail closed — never show a password form we cannot prove applies).
  // Probe trạng thái bảo mật khi mount. 401 hoặc lỗi nào cũng ẩn thẻ (fail
  // closed — không bao giờ hiện form mật khẩu khi không chứng minh được).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await authFetch("/api/users/me/security");
        if (!res.ok) {
          if (!cancelled) setVisible(false);
          return;
        }
        const data = await res.json().catch(() => ({}));
        const state = data?.success ? (data.data as OwnSecurityState) : null;
        if (!cancelled) setVisible(Boolean(state?.localCredentialEnabled));
      } catch {
        if (!cancelled) setVisible(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  /**
   * Submit handler for the shared form: POST the change, map failures to error
   * keys, and on success navigate to the re-login screen (the change killed the
   * current session via the sessionVersion bump).
   */
  async function submitChange(currentPassword: string, newPassword: string): Promise<PasswordChangeSubmitResult> {
    try {
      const res = await authFetch("/api/users/me/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.success) {
        clientLogger.info("[security-password-settings] password changed; routing to re-login");
        router.push("/login?passwordChanged=1");
        return { ok: true };
      }
      return { ok: false, errorKey: mapPasswordChangeErrorKey(res.status, data?.error?.message) };
    } catch {
      return { ok: false, errorKey: "networkError" };
    }
  }

  if (!visible) return null;

  return (
    <Card className="mb-8">
      <CardHeader>
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
          <CardTitle>{t("title")}</CardTitle>
        </div>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent>
        <PasswordChangeForm namespace="settings.securityPassword" onSubmit={submitChange} idPrefix="settings-pw" />
      </CardContent>
    </Card>
  );
}