"use client";

/**
 * Dialog that shows a freshly issued credential link (or a one-time raw
 * API key) with visible copy success/failure feedback.
 * Hộp thoại hiển thị liên kết credentials vừa cấp (hoặc API-key thô một lần)
 * kèm phản hồi sao chép thành công/thất bại rõ ràng.
 * Security: the server returns a server-relative path; the public origin is
 * always composed in the browser via window.location.origin and
 * credentialLinkUrl() validation — the server-supplied origin is never
 * trusted. Raw secrets are rendered only once and never logged.
 * Bảo mật: server trả đường dẫn tương đối; origin công khai luôn được ghép
 * trong trình duyệt qua window.location.origin và credentialLinkUrl() —
 * không tin origin do server cung cấp. Bí mật thô chỉ hiển thị một lần,
 * không bao giờ log.
 */
import { useCallback, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { credentialLinkUrl } from "@/lib/credential-link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { AdminAccountCredentialLink } from "./types";

/** Copy feedback state: idle, success or failure. / Trạng thái phản hồi sao chép: chờ, thành công hoặc thất bại. */
type CopyStatus = "" | "copied" | "copyFailed";

/** Props for CredentialLinkDialog. / Thuộc tính của CredentialLinkDialog. */
export interface CredentialLinkDialogProps {
  /** Whether the dialog is open. / Hộp thoại có đang mở không. */
  open: boolean;
  /** Called when the dialog closes. / Gọi khi hộp thoại đóng. */
  onOpenChange: (open: boolean) => void;
  /** Credential link payload from the server (relative url). / Payload liên kết credentials từ server (url tương đối). */
  link: AdminAccountCredentialLink | null;
}

/**
 * Render a credential link dialog with origin-composed URL and copy button.
 * Hiển thị hộp thoại liên kết credentials với URL ghép origin và nút sao chép.
 */
export function CredentialLinkDialog({ open, onOpenChange, link }: CredentialLinkDialogProps) {
  const t = useTranslations("admin.accountManagement");
  const [copyStatus, setCopyStatus] = useState<CopyStatus>("");
  const generation = useRef(0);

  // Compose the public URL in the browser; never trust a server origin.
  // Ghép URL công khai trong trình duyệt; không tin origin của server.
  const composed = link ? credentialLinkUrl(link.url, typeof window !== "undefined" ? window.location.origin : "") : "";

  /** Copy the composed URL to the clipboard with visible feedback. / Sao chép URL đã ghép vào clipboard kèm phản hồi rõ ràng. */
  const handleCopy = useCallback(async () => {
    const current = ++generation.current;
    if (!composed) {
      setCopyStatus("copyFailed");
      return;
    }
    try {
      await navigator.clipboard.writeText(composed);
      if (current === generation.current) setCopyStatus("copied");
    } catch {
      if (current === generation.current) setCopyStatus("copyFailed");
    }
  }, [composed]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setCopyStatus("");
        onOpenChange(next);
      }}
    >
      <DialogContent onEscapeKeyDown={(event) => event.preventDefault()} onPointerDownOutside={(event) => event.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{t("credentialLink.title")}</DialogTitle>
          <DialogDescription>{t("credentialLink.description", { purpose: link?.purpose === "reset" ? t("credentialLink.purposeReset") : t("credentialLink.purposeInvite") })}</DialogDescription>
        </DialogHeader>
        {composed ? (
          <>
            <Input
              readOnly
              value={composed}
              onFocus={(event) => event.currentTarget.select()}
              aria-label={t("credentialLink.inputLabel")}
            />
            <div className="flex items-center gap-2">
              <Button type="button" variant="outline" onClick={handleCopy}>
                {t("credentialLink.copy")}
              </Button>
              <span className="text-sm text-muted-foreground">
                {t("credentialLink.expiresAt", { time: new Date(link!.expiresAt).toLocaleString() })}
              </span>
            </div>
          </>
        ) : (
          <p className="text-sm text-destructive">{t("credentialLink.invalidLink")}</p>
        )}
        <div role="status" aria-live="polite" className="text-sm">
          {copyStatus === "copied" && <span className="text-emerald-600 dark:text-emerald-400">{t("credentialLink.copySuccess")}</span>}
        </div>
        <div role="alert" aria-live="assertive" className="text-sm">
          {copyStatus === "copyFailed" && <span className="text-destructive">{t("credentialLink.copyFailed")}</span>}
        </div>
      </DialogContent>
    </Dialog>
  );
}