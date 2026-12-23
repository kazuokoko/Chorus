"use client";

/**
 * Shared pagination controls for the account-management tabs.
 * Điều khiển phân trang dùng chung cho các tab quản lý tài khoản.
 */
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import type { PageMeta } from "./types";

/** Props for PaginationControls. / Thuộc tính của PaginationControls. */
export interface PaginationControlsProps {
  /** Pagination metadata from the API envelope. / Metadata phân trang từ envelope API. */
  meta: PageMeta;
  /** Disabled while a request is in flight. / Tắt khi request đang chạy. */
  disabled?: boolean;
  /** Move to the previous page. / Chuyển sang trang trước. */
  onPrev: () => void;
  /** Move to the next page. / Chuyển sang trang sau. */
  onNext: () => void;
}

/** Render prev/next buttons plus a page indicator. / Hiển thị nút trước/sau kèm chỉ báo trang. */
export function PaginationControls({ meta, disabled = false, onPrev, onNext }: PaginationControlsProps) {
  const t = useTranslations("admin.accountManagement");
  const totalPages = Math.max(1, Math.ceil(meta.total / Math.max(1, meta.pageSize)));
  return (
    <div className="flex items-center justify-end gap-2">
      <Button type="button" variant="outline" size="sm" disabled={disabled || meta.page <= 1} onClick={onPrev}>
        {t("common.previous")}
      </Button>
      <span className="text-sm text-muted-foreground">
        {t("common.pageIndicator", { page: meta.page, total: totalPages })}
      </span>
      <Button type="button" variant="outline" size="sm" disabled={disabled || meta.page >= totalPages} onClick={onNext}>
        {t("common.next")}
      </Button>
    </div>
  );
}