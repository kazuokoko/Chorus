"use client";

// src/components/password-change-form.tsx
// Shared self-service password-change form used by BOTH the Settings security
// card and the server-driven forced-rotation page. Owns field state, the
// independent show/hide toggles, live password-policy feedback (min 8 Unicode
// chars, max 72 UTF-8 bytes), the IME-safe Enter guard and error/success
// rendering. The parent surface owns navigation and API error mapping and
// supplies localized error keys via onSubmit.
//
// Biểu mẫu đổi mật khẩu tự dịch vụ dùng chung cho BOTH thẻ bảo mật trong Cài đặt
// và trang ép đổi mật khẩu (forced rotation). Giữ trạng thái trường nhập, nút
// hiện/ẩn riêng, phản hồi chính sách mật khẩu theo thời gian thực (tối thiểu 8 ký
// tự Unicode, tối đa 72 byte UTF-8), chốt Enter an toàn IME và hiển thị
// lỗi/thành công. Surfaces cha tự quản lý điều hướng và ánh xạ lỗi API.

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Check, Circle, Eye, EyeOff } from "lucide-react";
import { isImeComposing } from "@/lib/ime";

/**
 * Result of a parent-submitted password change.
 * Kết quả đổi mật khẩu từ phía surfaces cha.
 * - `{ ok: true }` — server accepted the change (session is now dead; the
 *   parent is expected to navigate away).
 * - `{ ok: false, errorKey }` — a key of THIS form's locale namespace naming
 *   the localized error message to render in the role=alert region.
 */
export type PasswordChangeSubmitResult =
  | { ok: true }
  | { ok: false; errorKey: string };

interface PasswordChangeFormProps {
  /**
   * Locale namespace holding this surface's copy (e.g.
   * "settings.securityPassword" or "forcedPassword"). Keys expected inside:
   * currentPassword, newPassword, confirmation, showPassword, hidePassword,
   * showConfirmation, hideConfirmation, passwordPolicy, minimumLength,
   * maximumBytes, requirementsMet ({count}/{total}), requirementMet,
   * requirementUnmet, mismatch, networkError, saving, submit.
   */
  namespace: string;
  /**
   * Validate + submit handler provided by the parent surface. Must resolve to
   * `{ ok: true }` on success or `{ ok: false, errorKey }` with a localized
   * error key from `namespace`. Throw-safe: a rejected promise renders the
   * `networkError` key.
   */
  onSubmit: (
    currentPassword: string,
    newPassword: string,
  ) => Promise<PasswordChangeSubmitResult>;
  /**
   * Optional prefix for DOM ids so multiple forms can coexist on one page
   * without duplicate `id`/`aria-describedby` attributes.
   */
  idPrefix?: string;
}

/**
 * Shared current/new/confirm password form with accessibility affordances.
 * Biểu mẫu current/new/confirm dùng chung với các tiện ích accessibility.
 */
export function PasswordChangeForm({ namespace, onSubmit, idPrefix = "pw" }: PasswordChangeFormProps) {
  const t = useTranslations(namespace);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirmation, setShowConfirmation] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);

  // Live policy feedback mirrors the server rules: >= 8 Unicode code points
  // and <= 72 UTF-8 bytes. Phản hồi chính sách sống phản chiếu rule server.
  const lengthMet = [...newPassword].length >= 8;
  const bytesMet = newPassword.length > 0 && new TextEncoder().encode(newPassword).length <= 72;
  const requirementsMet = Number(lengthMet) + Number(bytesMet);

  /**
   * Submit handler: client-side validation first (mismatch, policy), then the
   * parent onSubmit. Clears fields on success.
   * Xử lý submit: kiểm tra phía client trước (mismatch, chính sách), rồi gọi
   * onSubmit của cha. Xóa trường khi thành công.
   */
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErrorKey(null);
    if (newPassword !== confirmation) {
      setErrorKey("mismatch");
      return;
    }
    if (!lengthMet || !bytesMet) {
      setErrorKey("passwordPolicy");
      return;
    }
    setLoading(true);
    try {
      const result = await onSubmit(currentPassword, newPassword);
      if (result.ok) {
        setCurrentPassword("");
        setNewPassword("");
        setConfirmation("");
        setShowCurrent(false);
        setShowNew(false);
        setShowConfirmation(false);
        return;
      }
      setErrorKey(result.errorKey);
    } catch {
      setErrorKey("networkError");
    } finally {
      setLoading(false);
    }
  }

  const currentId = `${idPrefix}-current`;
  const newPasswordId = `${idPrefix}-new`;
  const confirmationId = `${idPrefix}-confirm`;

  return (
    // IME-safe: never submit while a composition is in-flight. IME-safe: không
    // submit khi đang.compose.
    <form
      onSubmit={submit}
      onKeyDown={(e) => {
        if (e.key === "Enter" && isImeComposing(e)) e.preventDefault();
      }}
      className="space-y-4"
    >
      <div className="space-y-2">
        <Label htmlFor={currentId}>{t("currentPassword")}</Label>
        <div className="relative">
          <Input
            id={currentId}
            type={showCurrent ? "text" : "password"}
            autoComplete="current-password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            required
            disabled={loading}
            className="pr-10"
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            disabled={loading}
            onClick={() => setShowCurrent(!showCurrent)}
            aria-label={t(showCurrent ? "hidePassword" : "showPassword")}
            aria-pressed={showCurrent}
            className="absolute right-0 top-0 h-full px-3 hover:bg-transparent"
          >
            {showCurrent ? (
              <Eye className="h-5 w-5 text-muted-foreground" />
            ) : (
              <EyeOff className="h-5 w-5 text-muted-foreground" />
            )}
          </Button>
        </div>
      </div>

      <div className="space-y-2">
        <Label htmlFor={newPasswordId}>{t("newPassword")}</Label>
        <div className="relative">
          <Input
            id={newPasswordId}
            type={showNew ? "text" : "password"}
            autoComplete="new-password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            required
            disabled={loading}
            className="pr-10"
            aria-describedby={`${newPasswordId}-requirements`}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            disabled={loading}
            onClick={() => setShowNew(!showNew)}
            aria-label={t(showNew ? "hideNewPassword" : "showNewPassword")}
            aria-pressed={showNew}
            className="absolute right-0 top-0 h-full px-3 hover:bg-transparent"
          >
            {showNew ? (
              <Eye className="h-5 w-5 text-muted-foreground" />
            ) : (
              <EyeOff className="h-5 w-5 text-muted-foreground" />
            )}
          </Button>
        </div>
        <div id={`${newPasswordId}-requirements`} className="space-y-1 text-xs text-muted-foreground">
          <p role="status" aria-live="polite">
            {t("requirementsMet", { count: requirementsMet, total: 2 })}
          </p>
          {[
            { key: "minimumLength", met: lengthMet },
            { key: "maximumBytes", met: bytesMet },
          ].map(({ key, met }) => (
            <p key={key} className="flex items-center gap-2">
              {met ? (
                <Check className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
              ) : (
                <Circle className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span className="sr-only">{t(met ? "requirementMet" : "requirementUnmet")} </span>
              {t(key)}
            </p>
          ))}
        </div>
      </div>

      <div className="space-y-2">
        <Label htmlFor={confirmationId}>{t("confirmation")}</Label>
        <div className="relative">
          <Input
            id={confirmationId}
            type={showConfirmation ? "text" : "password"}
            autoComplete="new-password"
            value={confirmation}
            onChange={(e) => setConfirmation(e.target.value)}
            required
            disabled={loading}
            className="pr-10"
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            disabled={loading}
            onClick={() => setShowConfirmation(!showConfirmation)}
            aria-label={t(showConfirmation ? "hideConfirmation" : "showConfirmation")}
            aria-pressed={showConfirmation}
            className="absolute right-0 top-0 h-full px-3 hover:bg-transparent"
          >
            {showConfirmation ? (
              <Eye className="h-5 w-5 text-muted-foreground" />
            ) : (
              <EyeOff className="h-5 w-5 text-muted-foreground" />
            )}
          </Button>
        </div>
      </div>

      {errorKey && (
        <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive">
          {t(errorKey)}
        </p>
      )}

      <Button type="submit" className="w-full" disabled={loading}>
        {loading ? t("saving") : t("submit")}
      </Button>
    </form>
  );
}