"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useRouter } from "@/hooks/use-progress-router";

export interface ActivityPaginationLabels {
  previous: string;
  next: string;
  pageOf: string;
  totalActivities: string;
}

interface ActivityPaginationProps {
  basePath: string;
  searchParamsString: string;
  page: number;
  totalPages: number;
  labels: ActivityPaginationLabels;
}

export function ActivityPagination({
  basePath,
  searchParamsString,
  page,
  totalPages,
  labels,
}: ActivityPaginationProps) {
  const router = useRouter();

  const goToPage = (targetPage: number) => {
    const safeTarget = Math.min(Math.max(1, targetPage), totalPages);
    const params = new URLSearchParams(searchParamsString);
    if (safeTarget <= 1) params.delete("page");
    else params.set("page", String(safeTarget));
    const query = params.toString();
    router.push(`${basePath}${query ? `?${query}` : ""}`, { scroll: false });
  };

  return (
    <nav
      className="mt-8 flex flex-wrap items-center justify-between gap-3"
      aria-label={labels.pageOf}
    >
      <p className="text-xs text-muted-foreground">{labels.totalActivities}</p>
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => goToPage(page - 1)}
          disabled={page <= 1}
          aria-label={labels.previous}
        >
          <ChevronLeft className="h-4 w-4" aria-hidden />
          {labels.previous}
        </Button>
        <span className="text-xs font-medium text-foreground">
          {labels.pageOf}
        </span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => goToPage(page + 1)}
          disabled={page >= totalPages}
          aria-label={labels.next}
        >
          {labels.next}
          <ChevronRight className="h-4 w-4" aria-hidden />
        </Button>
      </div>
    </nav>
  );
}
