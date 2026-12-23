"use client";

// src/app/change-password/page.tsx
// Server-driven forced password rotation page. The login route issues a
// restricted `password_change` session (sessionScope) when the account has
// passwordChangeRequiredAt set; this page is the only surface such a session
// may use besides the bootstrap endpoints. The form is non-dismissable —
// there is no back/cancel affordance — so a user whose password must be
// rotated cannot fall through into ordinary app usage. On success the
// sessionVersion bump kills the restricted session, so we route to
// /login?passwordChanged=1 for a fresh sign-in with the new password.
//
// Trang ép đổi mật khẩu theo quyết định của server. Route login phát hành
// phiên `password_change` hạn chế (sessionScope) khi tài liệu khoản có
// passwordChangeRequiredAt; đây là surface duy nhất phiên hạn chế đó được
// dùng ngoài các endpoint bootstrap. Form không thể bỏ qua — không có nút
// back/cancel — nên người dùng buộc phải đổi mật khẩu chứ không thể lọt vào
// app. Sau khi thành công, sessionVersion bump giết phiên hạn chế, nên điều
// hướng về /login?passwordChanged=1 để đăng nhập lại bằng mật khẩu mới.

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { ShieldCheck } from "lucide-react";
import { useRouter } from "@/hooks/use-progress-router";
import { Card, CardContent } from "@/components/ui/card";
import { clientLogger } from "@/lib/logger-client";
import { authFetch } from "@/lib/auth-client";
import { PasswordChangeForm, type PasswordChangeSubmitResult } from "@/components/password-change-form";
import { mapPasswordChangeErrorKey } from "@/components/security-password-settings";

/** Subset of GET /api/users/me/security this page needs (secret-free). */
interface OwnSecurityState {
  localCredentialEnabled?: boolean;
  passwordChangeRequired?: boolean;
  sessionScope?: string;
}

/** Guard state while we verify the session is a restricted rotation session. */
type GuardState =
  | { status: "checking" }
  | { status: "required" }
  | { status: "redirecting" };

/**
 * Forced password rotation page. Renders the shared change form only after
 * GET /api/users/me/security confirms passwordChangeRequired &&
 * sessionScope === "password_change" && localCredentialEnabled. Any other
 * answer redirects to /login (a full session should never land here; an
 * expired 15-minute restricted cookie must sign in again).
 * Trang ép đổi mật khẩu. Chỉ render form dùng chung sau khi
 * GET /api/users/me/security xác nhận passwordChangeRequired &&
 * sessionScope === "password_change" && localCredentialEnabled. Mọi câu trả
 * lời khác redirect sang /login.
 */
export default function ChangePasswordPage() {
  const t = useTranslations("forcedPassword");
  const router = useRouter();
  const [guard, setGuard] = useState<GuardState>({ status: "checking" });

  // Verify on mount that the visitor holds a restricted rotation session for
  // an account that still requires rotation with a local credential.
  // Xác minh khi mount rằng khách đang giữ phiên rotation hạn chế cho tài
  // khoản vẫn yêu cầu đổi mật khẩu với local credential.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await authFetch("/api/users/me/security");
        if (cancelled) return;
        if (!res.ok) {
          // 401 (restricted cookie expired / no session) or any failure —
          // send the user back to sign in.
          router.replace("/login");
          return;
        }
        const data = await res.json().catch(() => ({}));
        const state = data?.success ? (data.data as OwnSecurityState) : null;
        if (
          state?.passwordChangeRequired === true &&
          state.sessionScope === "password_change" &&
          state.localCredentialEnabled === true
        ) {
          setGuard({ status: "required" });
        } else {
          // Not in a forced-rotation posture (e.g. a full session): ordinary
          // usage lives at /projects, so bounce to the login screen.
          router.replace("/login");
        }
      } catch {
        if (!cancelled) router.replace("/login");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [router]);

  /**
   * Submit handler: POST the change, map failures to localized error keys,
   * and on success route to the re-login screen with the changed banner
   * (the sessionVersion bump invalidated this restricted session).
   * Xử lý submit: POST thay đổi, ánh xạ lỗi thành khóa lỗi localize, và khi
   * thành công điều hướng về màn đăng nhập lại kèm banner đã đổi mật khẩu.
   */
  async function submitChange(currentPassword: string, newPassword: string): Promise<PasswordChangeSubmitResult> {
    try {
      const res = await authFetch("/api/users/me/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      if (res.status === 401) {
        // Restricted session expired (15-minute window) — sign in again.
        // Phiên hạn chế hết hạn (cửa sổ 15 phút) — đăng nhập lại.
        router.replace("/login");
        return { ok: true };
      }
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.success) {
        clientLogger.info("[change-password] forced rotation completed; routing to re-login");
        router.replace("/login?passwordChanged=1");
        return { ok: true };
      }
      return { ok: false, errorKey: mapPasswordChangeErrorKey(res.status, data?.error?.message) };
    } catch {
      return { ok: false, errorKey: "networkError" };
    }
  }

  if (guard.status !== "required") {
    // checking or redirecting — hold a neutral placeholder; the router
    // navigation is in flight.
    return (
      <div className="flex min-h-screen items-center justify-center bg-background p-4">
        <p role="status" aria-live="polite" className="text-sm text-muted-foreground">
          {t("title")}
        </p>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4">
      <Card className="w-full max-w-md">
        <CardContent className="p-10">
          {/* Non-dismissable header: no back/cancel affordance exists, so the
              user cannot leave this page without rotating the password. */}
          <div className="mb-8 flex flex-col items-center gap-2 text-center">
            <ShieldCheck className="h-10 w-10 text-primary" aria-hidden="true" />
            <h1 className="text-[24px] font-semibold text-foreground">{t("title")}</h1>
            <p className="text-sm text-muted-foreground">{t("description")}</p>
          </div>
          <p role="status" aria-live="polite" className="mb-6 rounded-lg bg-primary/10 p-3 text-center text-sm text-foreground">
            {t("requiredMessage")}
          </p>
          <PasswordChangeForm namespace="forcedPassword" onSubmit={submitChange} idPrefix="forced-pw" />
        </CardContent>
      </Card>
    </div>
  );
}