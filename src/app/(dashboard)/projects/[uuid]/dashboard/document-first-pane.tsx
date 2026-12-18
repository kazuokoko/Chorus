"use client";

// Document-first branch of the unified "Start A Feature" dialog.
// Nhánh Document-first của popup "Bắt đầu một chức năng".
//
// This task ships the always-enabled workflow switcher and the Idea-first
// branch; the full Document-first source/run form lands in the follow-up task
// "Nhánh Document-first trong Start A Feature" (multi-doc source + minimal
// seed start run + toast links). This pane is that branch's mount point.

import { useTranslations } from "next-intl";
import { FileText } from "lucide-react";

export function DocumentFirstPane() {
  const t = useTranslations("ideaTracker.startFeature.documentFirst");

  return (
    <div className="space-y-3 py-2">
      <div className="rounded-lg border border-border bg-muted/40 px-4 py-6 text-center">
        <FileText className="mx-auto mb-2 h-8 w-8 text-muted-foreground" />
        <p className="text-[13px] font-medium text-foreground">
          {t("heading")}
        </p>
        <p className="mx-auto mt-1 max-w-[340px] text-[12px] leading-relaxed text-muted-foreground">
          {t("description")}
        </p>
      </div>
    </div>
  );
}
