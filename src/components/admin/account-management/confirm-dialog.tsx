"use client";

/**
 * Generic destructive/confirm dialog for account management actions.
 * Hộp thoại xác nhận/hủy dùng chung cho các hành động quản lý tài khoản.
 * The confirmation copy must name the action and the target account; the
 * dialog blocks dismissal while a request is in flight.
 * Nội dung xác nhận phải nêu rõ hành động và đối tượng; hộp thoại chặn đóng
 * khi request đang chạy.
 */
import { useTranslations } from "next-intl";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

/** Props for ConfirmDialog. / Thuộc tính của ConfirmDialog. */
export interface ConfirmDialogProps {
  /** Whether the dialog is open. / Hộp thoại có đang mở không. */
  open: boolean;
  /** Called when the dialog closes (both confirm-cancel and overlay). / Gọi khi hộp thoại đóng. */
  onOpenChange: (open: boolean) => void;
  /** Dialog title (names the action). / Tiêu đề hộp thoại (nêu tên hành động). */
  title: string;
  /** Description naming the target account. / Mô tả nêu rõ đối tượng tài khoản. */
  description: string;
  /** Confirm button label; defaults to a translated destructive label. / Nhãn nút xác nhận; mặc dùng nhãn dịch mặc định. */
  confirmLabel?: string;
  /** Whether the action is destructive (renders destructive styling). / Hành động có tính hủy hoại (kiểu màu destructive). */
  destructive?: boolean;
  /** Whether a request is in flight (disables controls). / Request đang chạy (tắt điều khiển). */
  busy?: boolean;
  /** Optional error message shown inside the dialog when an action fails. / Thông báo lỗi (tùy chọn) hiển thị trong hộp thoại khi hành động thất bại. */
  error?: string | null;
  /** Runs when the user confirms. / Chạy khi người dùng xác nhận. */
  onConfirm: () => void | Promise<void>;
}

/**
 * Confirmation dialog that names the action and target account.
 * Hộp thoại xác nhận nêu rõ hành động và tài khoản đích.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  destructive = true,
  busy = false,
  error = null,
  onConfirm,
}: ConfirmDialogProps) {
  const t = useTranslations("admin.accountManagement");
  return (
    <AlertDialog open={open} onOpenChange={(next) => { if (!busy) onOpenChange(next); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {error && (
          <div role="alert" className="text-sm text-destructive">
            {error}
          </div>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            disabled={busy}
            className={destructive ? undefined : undefined}
            onClick={(event) => {
              event.preventDefault();
              void onConfirm();
            }}
          >
            {busy ? t("common.working") : confirmLabel ?? t("common.confirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}