"use client";

import { useTranslations } from "next-intl";
import { AlertTriangle, RefreshCcw, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { PixelCanvas } from "@/components/pixel-canvas";
import { workersToSlots } from "@/components/pixel-workspace-workers";
import { useActiveWorkspaces } from "@/hooks/use-active-workspaces";
import type { PixelWorkspaceSummary } from "@/services/pixel-workspace.service";

/**
 * Read-only tile for one project in the global Pixel Workspace grid.
 *
 * Strictly non-interactive by contract: a plain <div> with NO link/button
 * semantics (no <a>/<button>, no role, no tabIndex, no onClick), no pointer
 * cursor and no hover affordance — tiles are a passive live display only.
 *
 * Ô chỉ đọc cho một dự án trong lưới Pixel Workspace toàn cục.
 * Strictly read-only: <div> thuần, không semantics điều hướng/tương tác
 * (no link/button semantics), không onClick, không cursor/hover affordance.
 */
function WorkspaceTile({ summary }: { summary: PixelWorkspaceSummary }) {
  const tCanvas = useTranslations("pixelCanvas");
  return (
    <div
      data-testid="tile"
      className="space-y-3 overflow-hidden rounded-lg border bg-card p-4 text-card-foreground"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-sm font-medium" title={summary.projectName}>
          {summary.projectName}
        </span>
        <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
          <Users className="h-3.5 w-3.5" aria-hidden="true" />
          {tCanvas("workerCount", { count: summary.workerCount })}
        </span>
      </div>
      <div className="rounded-lg border">
        <PixelCanvas
          slots={workersToSlots(summary.workers)}
          projectName={summary.projectName}
          agentCount={summary.workerCount}
          agentCountLabel={tCanvas("workerCount", {
            count: summary.workerCount,
          })}
          collapsed={false}
          effects={[]}
          onEffectsConsumed={() => {}}
        />
      </div>
    </div>
  );
}

/**
 * Global read-only Pixel Workspace grid shown at /workspace.
 *
 * Renders one passive tile per active accessible project (batched via
 * {@link useActiveWorkspaces}) in a mobile-responsive grid. States:
 * - initial loading → skeleton grid;
 * - initial failure (no data yet) → dedicated error card with retry;
 * - refresh failure with last-good data → non-blocking banner, tiles kept;
 * - no active workers anywhere → localized global empty state.
 *
 * Tiles are strictly read-only (see {@link WorkspaceTile}). Lazy-mounting
 * offscreen canvases is intentionally NOT done: measurement showed no real
 * rendering cost worth the complexity (per task AC).
 *
 * Lưới Pixel Workspace toàn cục chỉ đọc tại /workspace. Một ô thụ động cho
 * mỗi dự án đang có agent hoạt động, responsive theo mobile. Ô strictly
 * read-only; không lazy-mount canvas vì đo lường cho thấy không cần.
 */
export function GlobalWorkspaceView() {
  const t = useTranslations("pixelWorkspace");
  const { workspaces, isLoading, hasData, refreshError, refresh } =
    useActiveWorkspaces();

  // Defensive filter: the service already excludes projects without active
  // workers, but the "omit empty projects" contract is enforced here too.
  const activeWorkspaces = workspaces.filter((w) => w.workerCount > 0);

  const initialLoadFailed = !hasData && refreshError !== null;

  if (isLoading) {
    return (
      <div className="space-y-6">
        <div className="space-y-2">
          <div className="h-7 w-48 animate-pulse rounded bg-muted" />
          <div className="h-4 w-72 animate-pulse rounded bg-muted" />
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="h-56 animate-pulse rounded-lg bg-muted" />
          ))}
        </div>
      </div>
    );
  }

  if (initialLoadFailed) {
    return (
      <Card className="border-destructive/40">
        <CardContent className="flex flex-col items-center gap-3 py-10 text-center">
          <AlertTriangle className="h-8 w-8 text-destructive" aria-hidden="true" />
          <p className="text-sm text-muted-foreground">{t("loadError")}</p>
          <Button variant="outline" size="sm" onClick={refresh}>
            <RefreshCcw className="mr-2 h-4 w-4" aria-hidden="true" />
            {t("retry")}
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">{t("globalTitle")}</h1>
        <p className="text-sm text-muted-foreground">{t("globalDescription")}</p>
      </div>

      {refreshError && hasData && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-2">
          <p className="text-sm text-muted-foreground">{t("refreshError")}</p>
          <Button variant="outline" size="sm" onClick={refresh}>
            <RefreshCcw className="mr-2 h-4 w-4" aria-hidden="true" />
            {t("retry")}
          </Button>
        </div>
      )}

      {activeWorkspaces.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-2 py-10 text-center">
            <p className="text-sm text-muted-foreground">{t("globalEmpty")}</p>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {activeWorkspaces.map((summary) => (
            <WorkspaceTile key={summary.projectUuid} summary={summary} />
          ))}
        </div>
      )}
    </div>
  );
}