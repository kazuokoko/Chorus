"use client";

import { useTranslations } from "next-intl";
import { AlertTriangle, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { PixelCanvas } from "@/components/pixel-canvas";
import { workersToSlots } from "@/components/pixel-workspace-workers";
import { useProjectActiveWorkers } from "@/hooks/use-project-active-workers";

interface ProjectWorkspaceViewProps {
  projectUuid: string;
  projectName: string;
}

/**
 * Client view for the project Pixel Workspace page.
 *
 * Polls active workers via {@link useProjectActiveWorkers} (5s, visibility-aware)
 * and renders:
 * - the pixel canvas with slot-capped workers and a locale-driven worker-count
 *   label (the canvas top bar shows the TRUE total count);
 * - a worker list with the TRUE total count badge (even when slots are capped);
 * - explicit loading / empty / error (with retry) / non-blocking refresh-error
 *   states.
 */
export function ProjectWorkspaceView({
  projectUuid,
  projectName,
}: ProjectWorkspaceViewProps) {
  const t = useTranslations("pixelWorkspace");
  const tc = useTranslations("pixelCanvas");
  const { workers, workerCount, isLoading, hasData, refreshError, refresh } =
    useProjectActiveWorkers(projectUuid);

  const slots = workersToSlots(workers);

  // Initial load failed with no data at all → explicit error state (retry).
  const initialLoadFailed = !hasData && refreshError !== null;

  if (isLoading) {
    return (
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 p-4 sm:p-6">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-64 w-full rounded-xl" />
        <Skeleton className="h-40 w-full rounded-xl" />
      </div>
    );
  }

  if (initialLoadFailed) {
    return (
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 p-4 sm:p-6">
        <Card className="border-destructive/40">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base text-destructive">
              <AlertTriangle className="h-4 w-4" />
              {/* Dedicated copy: NOTHING has ever loaded here, so the
                  "showing last known data" refresh wording would be wrong. */}
              {t("loadError")}
            </CardTitle>
            <CardDescription>{t("description", { projectName })}</CardDescription>
          </CardHeader>
          <CardContent>
            <Button variant="outline" size="sm" onClick={refresh}>
              {t("retry")}
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 p-4 sm:gap-6 sm:p-6">
      {/* Page header */}
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <h1 className="text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
            {t("title")}
          </h1>
          <Badge variant="secondary" className="gap-1">
            <Users className="h-3 w-3" />
            {t("workerCount", { count: workerCount })}
          </Badge>
        </div>
        <p className="text-sm text-muted-foreground">
          {t("description", { projectName })}
        </p>
      </div>

      {/* Non-blocking refresh error: last-good data stays visible */}
      {refreshError && hasData && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2">
          <div className="flex items-center gap-2 text-sm text-destructive">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{t("refreshError")}</span>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={refresh}
            className="border-destructive/40 bg-background text-destructive hover:bg-destructive/10"
          >
            {t("retry")}
          </Button>
        </div>
      )}

      {/* Pixel canvas — slot-capped workers, TRUE total count in the top bar */}
      <Card className="overflow-hidden">
        <CardContent className="p-0">
          <div className="overflow-hidden rounded-lg border border-border">
            <PixelCanvas
              slots={slots}
              projectName={projectName}
              agentCount={workerCount}
              agentCountLabel={tc("workerCount", { count: workerCount })}
              collapsed={false}
              effects={[]}
              onEffectsConsumed={() => {}}
            />
          </div>
        </CardContent>
      </Card>

      {/* Worker list */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("workers")}</CardTitle>
          <CardDescription>
            {t("workerCount", { count: workerCount })}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {workerCount === 0 ? (
            <div className="py-8 text-center text-sm text-muted-foreground">
              {t("empty")}
            </div>
          ) : (
            <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {workers.map((worker) => (
                <li
                  key={`${worker.agentUuid}-${worker.sessionUuid}`}
                  className="flex items-center justify-between gap-2 rounded-md border border-border bg-muted/30 px-3 py-2"
                >
                  {/* Sessionless workers have sessionUuid='' and sessionName=agentName */}
                  <span className="truncate text-sm font-medium text-foreground">
                    {worker.sessionName || worker.agentName}
                  </span>
                  <Badge variant="outline" className="shrink-0 text-xs">
                    {worker.agentName}
                  </Badge>
                </li>
              ))}
              {/* Slot-capped list: explain the missing workers next to the true total */}
              {workerCount > workers.length && (
                <li className="flex items-center rounded-md border border-dashed border-border px-3 py-2 text-sm text-muted-foreground">
                  {t("moreAgents", { count: workerCount - workers.length })}
                </li>
              )}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}