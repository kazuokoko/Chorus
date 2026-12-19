"use client";

// Workgroup lens data for the presence popover.
//
// The popover's "Nhóm làm việc" mode needs agentUuid → projects. The connection
// projection does not carry it, and calling /api/projects + /api/projects/:id/team
// per agent would be an N+1. The aggregate endpoint
// GET /api/agent-connections/workgroups resolves it in one scoped read (service
// and sectioning logic live in agent-workgroup.service.ts / roster-sections.ts).
//
// Fetch policy (tech design): fetch ONCE when the popover opens and cache for
// that open session. No polling, no extra EventSource, no refetch on connection
// poll ticks. Because Radix unmounts PopoverContent while closed, mounting this
// hook inside the popover body naturally gives "one fetch per open session" —
// closing and reopening starts a fresh fetch.
//
// Failure is LOCAL to this lens: `status: "error"` renders inside the workgroup
// section only; the trigger and the other three lenses keep the already-loaded
// connection data.

import { useCallback, useEffect, useState } from "react";
import { authFetch } from "@/lib/auth-client";
import { clientLogger } from "@/lib/logger-client";
import type { AgentWorkgroup, AgentWorkgroupMap } from "./roster-sections";

export type WorkgroupsStatus = "loading" | "ok" | "error";

export interface WorkgroupsState {
  status: WorkgroupsStatus;
  workgroups: AgentWorkgroupMap;
  /** Re-run the single fetch (error-state Retry button). */
  retry: () => void;
}

function isAgentWorkgroup(value: unknown): value is AgentWorkgroup {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as AgentWorkgroup).projectUuid === "string" &&
    typeof (value as AgentWorkgroup).projectName === "string"
  );
}

/**
 * Normalize the endpoint payload defensively: keep only well-formed
 * `{ projectUuid, projectName }` entries and dedupe by projectUuid per agent.
 * A malformed slice degrades to "no workgroup for that agent" rather than
 * crashing the popover.
 *
 * @param payload - Raw `data.workgroups` object returned by the endpoint.
 * @returns Sanitized agentUuid → workgroups map.
 */
export function normalizeAgentWorkgroups(payload: unknown): AgentWorkgroupMap {
  if (typeof payload !== "object" || payload === null) return {};
  const result: AgentWorkgroupMap = {};
  for (const [agentUuid, value] of Object.entries(
    payload as Record<string, unknown>,
  )) {
    if (!Array.isArray(value)) continue;
    const seen = new Set<string>();
    const projects: AgentWorkgroup[] = [];
    for (const entry of value) {
      if (!isAgentWorkgroup(entry)) continue;
      if (seen.has(entry.projectUuid)) continue;
      seen.add(entry.projectUuid);
      projects.push({
        projectUuid: entry.projectUuid,
        projectName: entry.projectName,
      });
    }
    if (projects.length > 0) result[agentUuid] = projects;
  }
  return result;
}

/**
 * Fetch + cache the workgroup lens for the currently-open popover. The effect
 * runs once per mount; `retry()` bumps a generation counter to run it again.
 * State is intentionally not persisted across opens (tech design: cache within
 * the open session only).
 *
 * @returns Current load status, normalized workgroups map, and a retry callback.
 */
export function useAgentWorkgroups(): WorkgroupsState {
  const [status, setStatus] = useState<WorkgroupsStatus>("loading");
  const [workgroups, setWorkgroups] = useState<AgentWorkgroupMap>({});
  const [generation, setGeneration] = useState(0);

  // The `cancelled` flag below guards against setting state after the popover
  // closed mid-request (the hook unmounts with PopoverContent).
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setStatus("loading");
      try {
        const res = await authFetch("/api/agent-connections/workgroups");
        if (!res.ok) {
          if (!cancelled) setStatus("error");
          return;
        }
        const json = await res.json();
        if (!json?.success) {
          if (!cancelled) setStatus("error");
          return;
        }
        if (!cancelled) {
          setWorkgroups(normalizeAgentWorkgroups(json.data?.workgroups));
          setStatus("ok");
        }
      } catch (error) {
        clientLogger.error("Failed to fetch agent workgroups:", error);
        if (!cancelled) setStatus("error");
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [generation]);

  const retry = useCallback(() => setGeneration((value) => value + 1), []);

  return { status, workgroups, retry };
}
