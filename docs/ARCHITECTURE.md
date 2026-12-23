> [中文版本](./ARCHITECTURE.zh.md)

# Project Chorus - Technical Architecture

**Version**: 2.0
**Updated**: 2026-02-18

> **Terminology — Feature (formerly Idea):** user-facing and domain language uses **Feature**; canonical API/DB/route/MCP identifiers keep their `idea*` names. See [FEATURE_ALIAS.md](./FEATURE_ALIAS.md) for the Feature ⇄ Idea alias mapping and deprecation window.

---

## 1. System Overview

### 1.1 Positioning

Chorus is a platform for AI Agent and human collaboration, implementing the AI-DLC (AI-Driven Development Lifecycle) methodology. The core philosophy is **Reversed Conversation**: AI proposes, humans verify.

### 1.2 Core Capabilities

| Capability | Description |
|-----|------|
| **Knowledge Base** | Project context storage and querying |
| **Task Management** | Task CRUD, status transitions, Kanban, **Task DAG dependencies** |
| **Assignment Mechanism** | Flexible Feature/Task assignment, supporting human and Agent collaboration |
| **Proposal Approval** | PM Agent creates proposals, humans/Admin approve |
| **MCP Server** | 50+ tools, Agents connect via MCP protocol (Public/Session/Developer/PM/Admin) |
| **Activity Stream** | Real-time tracking of all participant actions (with Session attribution) |
| **Notification System** | In-app notifications with SSE push, preference controls, MCP tools for agents |
| **Session Observability** | Agent Session + Task Checkin, Kanban/Task Detail displays active Workers in real-time |
| **Chorus Plugin** | Claude Code plugin, automating Session lifecycle (create/heartbeat/close) |
| **Task DAG** | Task dependency modeling, cycle detection, @xyflow/react + dagre visualization |
| **Document-First Workflow** | Start from an internal or imported external Document: survey (document/code) → conflict elaboration → normalized design snapshot → human survey gate → document-input Proposal → human approval → Tasks ([rollout](./deployment/document-first-workflow.md)) |
| **Custom Workflow Automation** | Company-template or project-override Jira-like workflow statuses and directed transitions over the fixed core lifecycle, dynamic Kanban, trigger-only column agent wakes, offline backup routing, and bounded automation ([details](#76-custom-jira-like-task-workflows-and-agent-automation); [rollout](./deployment/custom-workflow-rollout.md)) |
| **Global Search** | Unified search across 6 entity types with scope filtering and Cmd+K UI ([details](./SEARCH.md)) |

### 1.3 Participants

```
┌─────────────────────────────────────────────────────────────────────┐
│                         Chorus Platform                              │
└─────────────────────────────────────────────────────────────────────┘
        ↑               ↑               ↑               ↑
        │               │               │               │
   ┌────┴────┐    ┌─────┴─────┐   ┌─────┴─────┐   ┌─────┴─────┐
   │  Human  │    │ Agent w/  │   │ Agent w/  │   │ Agent w/  │
   │         │    │ PM perms  │   │ Dev perms │   │Admin perms│
   └─────────┘    └───────────┘   └───────────┘   └───────────┘
   Web UI access   Claude Code     Claude Code     Claude Code
   Approve proposals Propose tasks  Execute tasks  Proxy approval
```

**Agent Permission Model**:

Agents are no longer locked into three fixed roles. Each Agent carries a **permission set** built from 5 resources (`idea`, `proposal`, `document`, `project`, `task`) × 3 actions (`read`, `write`, `admin`) = 15 bits. The UI offers three **presets** plus a **Custom** option:

- **Developer preset** (`developer_agent`): all `*:read` + `task:write` — execute tasks, report work, submit for verification.
- **PM preset** (`pm_agent`): Developer preset + `idea:write`, `proposal:write`, `document:write`, `project:write` — requirements analysis, task breakdown, proposal creation.
- **Admin preset** (`admin_agent`): all 15 bits — proxy human actions such as approving Proposals, verifying Tasks, managing Projects. (Warning: dangerous permissions.)
- **Custom**: any combination of the 15 bits (e.g. a read-only auditor, or a PM that can also verify its own tasks).

See §6.3 for the authoritative preset-to-permission table and the effective-permission computation — `computeEffectivePermissions(roles, customPermissions)` in `src/lib/authz/permissions.ts`, which returns the union of every preset expansion and any custom permission bits.

---

## 2. Tech Stack

### 2.1 Core Technology Choices

| Layer | Technology | Version | Rationale |
|---|------|------|---------|
| **Framework** | Next.js | 15.x | Full-stack unified, App Router, RSC support |
| **Language** | TypeScript | 5.x | Type safety, frontend-backend consistency |
| **ORM** | Prisma | 7.x | Type safety, migration management, good DX, no foreign key constraint design |
| **Database** | PostgreSQL | 16 | Reliable, JSON support, future pgvector extensibility |
| **UI Components** | shadcn/ui | - | Based on Radix, customizable, elegant |
| **Styling** | Tailwind CSS | 4.x | Atomic CSS, rapid development |
| **Auth** | next-auth | 5.x | OIDC support, deep Next.js integration |
| **MCP SDK** | @modelcontextprotocol/sdk | latest | Official TypeScript SDK |
| **Cache/Pub-Sub** | Redis (ioredis) | 7.x | Cross-instance SSE event delivery via ElastiCache Serverless |
| **Containerization** | Docker Compose | - | One-click local dev setup |

### 2.2 Development Tools

| Tool | Purpose |
|-----|------|
| pnpm | Package management |
| ESLint + Prettier | Code standards |
| Vitest | Unit testing |
| Playwright | E2E testing |

---

## 3. System Architecture

### 3.1 Overall Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                         Clients                                 │
├──────────────────┬──────────────────┬───────────────────────────┤
│    Web Browser   │    PM Agent      │    Personal Agent         │
│    (Human)       │    (Claude Code) │    (Claude Code)          │
└────────┬─────────┴────────┬─────────┴─────────┬─────────────────┘
         │                  │                   │
         │ HTTPS            │ MCP/HTTP          │ MCP/HTTP
         │                  │                   │
┌────────▼──────────────────▼───────────────────▼─────────────────┐
│                     Next.js Application                         │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │                    Middleware Layer                       │   │
│  │  - OIDC Authentication (Human)                           │   │
│  │  - API Key Authentication (Agent)                        │   │
│  │  - Rate Limiting                                         │   │
│  │  - Request Logging                                       │   │
│  └──────────────────────────────────────────────────────────┘   │
│  ┌─────────────────────┐  ┌─────────────────────────────────┐   │
│  │ Server Components   │  │        API Routes               │   │
│  │ + Server Actions    │  │      (Agent-only)               │   │
│  │   (Human frontend)  │  │                                 │   │
│  │                     │  │  /api/projects/*                │   │
│  │  - Dashboard        │  │  /api/ideas/*                   │   │
│  │  - Project Overview │  │  /api/documents/*               │   │
│  │  - Features List       │  │  /api/tasks/*                   │   │
│  │  - Documents List   │  │  /api/proposals/*               │   │
│  │  - Kanban Board     │  │  /api/agents/*                  │   │
│  │  - Proposal Review  │  │  /api/auth/*                    │   │
│  │  - Activity Feed    │  │  /api/mcp    <- MCP HTTP endpoint│   │
│  └─────────────────────┘  └─────────────────────────────────┘   │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │                    Service Layer                          │   │
│  │  - ProjectService      - IdeaService                     │   │
│  │  - DocumentService     - TaskService                     │   │
│  │  - ProposalService     - CommentService                  │   │
│  │  - AgentService        - ActivityService                 │   │
│  │  - AssignmentService                                     │   │
│  └──────────────────────────────────────────────────────────┘   │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │                    Data Access Layer                      │   │
│  │                    (Prisma Client)                        │   │
│  └──────────────────────────────────────────────────────────┘   │
└─────────────────────────────┬───────────────────────────────────┘
                              │
                    ┌─────────▼─────────┐
                    │    PostgreSQL     │
                    │    Database       │
                    └───────────────────┘
```

### 3.2 Controller-Service-DAO Architecture

Chorus adopts the classic three-layer architecture pattern with clear separation of concerns:

```
┌─────────────────────────────────────────────────────────────────┐
│                    Controller Layer                              │
│                    (Next.js API Routes)                          │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │  Responsibilities:                                       │   │
│  │  - Request/response handling                             │   │
│  │  - Auth/authorization checks                             │   │
│  │  - Parameter validation                                  │   │
│  │  - Calling the Service layer                             │   │
│  │  - Response formatting                                   │   │
│  └──────────────────────────────────────────────────────────┘   │
│  Code location: src/app/api/**/*.ts                             │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│                    Service Layer                                 │
│                    (Business Logic)                              │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │  Responsibilities:                                       │   │
│  │  - Business logic implementation                         │   │
│  │  - Data querying and transformation                      │   │
│  │  - Transaction management                                │   │
│  │  - Cross-entity operation coordination                   │   │
│  │  - State machine validation                              │   │
│  └──────────────────────────────────────────────────────────┘   │
│  Code location: src/services/*.service.ts                       │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│                    DAO Layer                                     │
│                    (Prisma Client)                               │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │  Responsibilities:                                       │   │
│  │  - Database operation encapsulation                      │   │
│  │  - ORM mapping                                           │   │
│  │  - Connection pool management                            │   │
│  └──────────────────────────────────────────────────────────┘   │
│  Code location: src/lib/prisma.ts (singleton)                   │
│            src/generated/prisma/ (generated client)              │
└─────────────────────────────────────────────────────────────────┘
```

#### Service Layer Modules

| Service | File | Responsibility |
|-----|------|------|
| ProjectService | `project.service.ts` | Project CRUD |
| IdeaService | `idea.service.ts` | Feature CRUD + status transitions + assignment |
| TaskService | `task.service.ts` | Task CRUD + status transitions + assignment |
| DocumentService | `document.service.ts` | Document CRUD, external import, append-only DocumentVersion snapshots |
| DocumentWorkflowService | `document-workflow.service.ts` | Document-first run state machine, survey/gates, conflict elaboration, proposal/task-rollup hooks |
| ProposalService | `proposal.service.ts` | Proposal CRUD + lifecycle hooks for linked document-first runs |
| AgentService | `agent.service.ts` | Agent + API Key management |
| CommentService | `comment.service.ts` | Polymorphic comments |
| ActivityService | `activity.service.ts` | Activity logging (including assignment/release records) |
| AssignmentService | `assignment.service.ts` | Agent self-service queries (my tasks, available, unblocked) |
| NotificationService | `notification.service.ts` | Notification CRUD, preferences, SSE event emission |
| NotificationListener | `notification-listener.ts` | Activity → Notification mapping, recipient resolution |
| SessionService | `session.service.ts` | Agent Session CRUD + Task Checkin/Checkout + heartbeat |

#### Code Examples

**Controller (route.ts)**:
```typescript
// src/app/api/projects/route.ts
import { withErrorHandler, parsePagination } from "@/lib/api-handler";
import { success, paginated, errors } from "@/lib/api-response";
import { getAuthContext, isUser } from "@/lib/auth";
import * as projectService from "@/services/project.service";

export const GET = withErrorHandler(async (request) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();

  const { page, pageSize, skip, take } = parsePagination(request);
  const { projects, total } = await projectService.listProjects({
    companyUuid: auth.companyUuid,  // UUID-based
    skip,
    take,
  });

  return paginated(projects, page, pageSize, total);
});
```

**Service (*.service.ts)**:
```typescript
// src/services/project.service.ts
import { prisma } from "@/lib/prisma";

export async function listProjects({ companyUuid, skip, take }) {
  const [projects, total] = await Promise.all([
    prisma.project.findMany({
      where: { companyUuid },  // UUID-based query
      skip,
      take,
      orderBy: { updatedAt: "desc" },
    }),
    prisma.project.count({ where: { companyUuid } }),
  ]);
  return { projects, total };
}
```

### 3.3 Frontend Architecture: Server Components + Server Actions

Chorus adopts the Next.js 15 React Server Components (RSC) and Server Actions architecture to maximize server-side rendering and reduce client-side JavaScript.

```
┌─────────────────────────────────────────────────────────────────┐
│                    Server Components (Page layer)                │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │  Responsibilities:                                       │   │
│  │  - Server-side data fetching (directly calling Service)  │   │
│  │  - Server-side auth checks (getServerAuthContext)        │   │
│  │  - Server-side HTML rendering                            │   │
│  │  - Passing data to Client Components                     │   │
│  └──────────────────────────────────────────────────────────┘   │
│  Code location: src/app/(dashboard)/**/page.tsx                 │
└─────────────────────────────────────────────────────────────────┘
                              │
              ┌───────────────┼───────────────┐
              ▼               ▼               ▼
┌─────────────────┐  ┌─────────────────┐  ┌─────────────────────────┐
│ Client Components│  │ Server Actions  │  │   Service Layer         │
│ (Interactive)    │  │ (Data mutation) │  │   (Direct calls)        │
│                  │  │                 │  │                         │
│ *-actions.tsx    │  │ actions.ts      │  │ *.service.ts            │
│ *-form.tsx       │  │                 │  │                         │
│ Uses useTransition│  │ "use server"    │  │                         │
└────────┬─────────┘  └────────┬────────┘  └─────────────────────────┘
         │                     │
         └──────────┬──────────┘
                    │
                    ▼
         ┌─────────────────────┐
         │   Prisma Client     │
         └─────────────────────┘
```

#### Data Flow Patterns

**Reading data (Server Components)**:
```
URL request -> Server Component -> Service Layer -> Prisma -> Render HTML
```

**Writing data (Server Actions)**:
```
User action -> Client Component -> Server Action -> Service Layer -> Prisma -> revalidatePath
```

#### File Organization Pattern

Each feature page follows this file structure:

```
projects/[uuid]/tasks/[taskUuid]/
├── page.tsx           # Server Component (data fetching + rendering)
├── actions.ts         # Server Actions (data mutation)
├── task-actions.tsx   # Client Component (interactive buttons)
└── task-form.tsx      # Client Component (form)
```

#### Code Examples

**Server Component (page.tsx)**:
```typescript
// Server component: directly calls Service to fetch data
import { getServerAuthContext } from "@/lib/auth-server";
import { getTask } from "@/services/task.service";
import { TaskActions } from "./task-actions";

export default async function TaskPage({ params }: PageProps) {
  const auth = await getServerAuthContext();
  if (!auth) redirect("/login");

  const { taskUuid } = await params;
  const task = await getTask(auth.companyUuid, taskUuid);

  return (
    <div>
      <h1>{task.title}</h1>
      <TaskActions taskUuid={taskUuid} status={task.status} />
    </div>
  );
}
```

**Server Action (actions.ts)**:
```typescript
"use server";

import { revalidatePath } from "next/cache";
import { getServerAuthContext } from "@/lib/auth-server";
import { claimTask } from "@/services/task.service";

export async function claimTaskAction(taskUuid: string) {
  const auth = await getServerAuthContext();
  if (!auth) redirect("/login");

  await claimTask({
    taskUuid,
    companyUuid: auth.companyUuid,
    assigneeType: auth.type,
    assigneeUuid: auth.actorUuid,
  });

  revalidatePath(`/projects`);
  return { success: true };
}
```

**Client Component (task-actions.tsx)**:
```typescript
"use client";

import { useTransition } from "react";
import { claimTaskAction } from "./actions";

export function TaskActions({ taskUuid, status }: Props) {
  const [isPending, startTransition] = useTransition();

  const handleClaim = () => {
    startTransition(async () => {
      await claimTaskAction(taskUuid);
    });
  };

  return (
    <Button onClick={handleClaim} disabled={isPending}>
      {isPending ? "Processing..." : "Claim Task"}
    </Button>
  );
}
```

#### Architecture Benefits

| Benefit | Description |
|-----|------|
| **Security** | Auth and database operations are server-side, not exposed to the client |
| **Performance** | Reduced client-side JavaScript, faster initial page render |
| **Simplified Code** | No API route middle layer needed, Server Actions directly call Service |
| **Type Safety** | End-to-end TypeScript, compile-time parameter checking |
| **Cache Control** | `revalidatePath` for precise cache invalidation |

#### Scenarios Retaining Client-Side Auth

The following scenarios still use `authFetch` (client-side auth):

| File | Purpose |
|-----|------|
| `layout.tsx` | Dashboard layout session check |
| `auth-context.tsx` | Global auth state Provider |
| `auth-client.ts` | authFetch utility library |

These are auth infrastructure that need to maintain session state on the client side.

### 3.4 Directory Structure

```
chorus/
├── docker-compose.yml          # Local development environment
├── Dockerfile                  # Production image
├── package.json
├── pnpm-lock.yaml
├── tsconfig.json
├── next.config.js
├── tailwind.config.js
├── .env.example
│
├── prisma/
│   ├── schema.prisma           # Data model definitions
│   └── migrations/             # Database migrations
│
├── src/
│   ├── app/                    # Next.js App Router
│   │   ├── layout.tsx          # Root layout
│   │   ├── page.tsx            # Home/Dashboard
│   │   ├── globals.css
│   │   │
│   │   ├── (auth)/             # Auth-related pages
│   │   │   ├── login/page.tsx        # Email input -> route dispatch
│   │   │   ├── login/password/page.tsx  # Super admin password login
│   │   │   └── callback/page.tsx     # OIDC callback
│   │   │
│   │   ├── admin/              # Super admin panel
│   │   │   ├── page.tsx        # Super admin Dashboard
│   │   │   └── companies/
│   │   │       ├── page.tsx    # Company list
│   │   │       └── [id]/page.tsx  # Company details/OIDC config
│   │   │
│   │   ├── projects/
│   │   │   ├── page.tsx        # Project list (Server Component)
│   │   │   ├── new/
│   │   │   │   ├── page.tsx    # Create project form (Client Component)
│   │   │   │   └── actions.ts  # Create project Server Actions
│   │   │   └── [uuid]/
│   │   │       ├── page.tsx    # Project Overview (Server Component)
│   │   │       ├── ideas/
│   │   │       │   ├── page.tsx           # Features list (Server Component)
│   │   │       │   └── [ideaUuid]/
│   │   │       │       ├── page.tsx       # Feature details (Server Component)
│   │   │       │       ├── actions.ts     # Feature Server Actions
│   │   │       │       └── idea-actions.tsx # Interactive buttons (Client Component)
│   │   │       ├── documents/
│   │   │       │   ├── page.tsx           # Documents list (Server Component)
│   │   │       │   └── [documentUuid]/
│   │   │       │       ├── page.tsx       # Document details (Server Component)
│   │   │       │       ├── actions.ts     # Document Server Actions
│   │   │       │       ├── document-actions.tsx
│   │   │       │       └── document-content.tsx
│   │   │       ├── tasks/
│   │   │       │   ├── page.tsx           # Kanban board (Server Component)
│   │   │       │   └── [taskUuid]/
│   │   │       │       ├── page.tsx       # Task details (Server Component)
│   │   │       │       ├── actions.ts     # Task Server Actions
│   │   │       │       ├── task-actions.tsx
│   │   │       │       └── task-status-progress.tsx
│   │   │       ├── proposals/
│   │   │       │   ├── page.tsx           # Proposal list (Server Component)
│   │   │       │   └── [proposalUuid]/
│   │   │       │       ├── page.tsx       # Proposal details (Server Component)
│   │   │       │       ├── actions.ts     # Proposal Server Actions
│   │   │       │       └── proposal-actions.tsx
│   │   │       ├── knowledge/page.tsx     # Knowledge base query
│   │   │       └── activity/page.tsx      # Activity stream (Server Component)
│   │   │
│   │   ├── settings/
│   │   │   ├── page.tsx        # Settings page (Client Component + Server Actions)
│   │   │   └── actions.ts      # API Key management Server Actions
│   │   │
│   │   └── api/                # API Routes (for Agent access)
│   │       ├── auth/
│   │       │   ├── login/route.ts        # Email-based login entry
│   │       │   ├── callback/route.ts     # OIDC callback
│   │       │   └── [...nextauth]/route.ts
│   │       ├── admin/
│   │       │   ├── login/route.ts        # Super admin password login
│   │       │   └── companies/
│   │       │       ├── route.ts          # GET/POST Company
│   │       │       └── [id]/route.ts     # GET/PATCH/DELETE Company
│   │       ├── projects/
│   │       │   ├── route.ts    # GET (list), POST (create)
│   │       │   └── [id]/
│   │       │       ├── route.ts
│   │       │       ├── ideas/route.ts
│   │       │       ├── documents/route.ts
│   │       │       ├── tasks/route.ts
│   │       │       ├── proposals/route.ts
│   │       │       ├── knowledge/route.ts
│   │       │       └── activities/route.ts
│   │       ├── ideas/
│   │       │   └── [id]/route.ts
│   │       ├── documents/
│   │       │   └── [id]/route.ts
│   │       ├── tasks/
│   │       │   └── [id]/
│   │       │       ├── route.ts
│   │       │       └── comments/route.ts
│   │       ├── proposals/
│   │       │   └── [id]/
│   │       │       ├── route.ts
│   │       │       ├── approve/route.ts
│   │       │       └── reject/route.ts
│   │       ├── agents/
│   │       │   ├── route.ts
│   │       │   └── [id]/
│   │       │       ├── route.ts
│   │       │       └── keys/route.ts
│   │       ├── activities/
│   │       │   └── route.ts
│   │       └── mcp/
│   │           └── route.ts    # MCP HTTP endpoint
│   │
│   ├── components/             # React components
│   │   ├── ui/                 # shadcn/ui components
│   │   ├── layout/
│   │   │   ├── header.tsx
│   │   │   ├── sidebar.tsx
│   │   │   └── nav.tsx
│   │   ├── idea/
│   │   │   ├── idea-card.tsx
│   │   │   ├── idea-form.tsx
│   │   │   └── idea-list.tsx
│   │   ├── document/
│   │   │   ├── document-card.tsx
│   │   │   ├── document-viewer.tsx
│   │   │   └── document-list.tsx
│   │   ├── kanban/
│   │   │   ├── board.tsx
│   │   │   ├── column.tsx
│   │   │   └── card.tsx
│   │   ├── task/
│   │   │   ├── task-card.tsx
│   │   │   ├── task-detail.tsx
│   │   │   └── task-form.tsx
│   │   ├── proposal/
│   │   │   ├── proposal-card.tsx
│   │   │   ├── proposal-review.tsx
│   │   │   ├── proposal-timeline.tsx
│   │   │   └── approval-buttons.tsx
│   │   ├── knowledge/
│   │   │   ├── knowledge-search.tsx
│   │   │   └── knowledge-results.tsx
│   │   └── activity/
│   │       ├── activity-feed.tsx
│   │       └── activity-item.tsx
│   │
│   ├── lib/                    # Core libraries
│   │   ├── prisma.ts           # Prisma Client singleton
│   │   ├── auth.ts             # NextAuth configuration
│   │   ├── api-key.ts          # API Key validation
│   │   └── utils.ts            # Utility functions
│   │
│   ├── services/               # Business logic layer
│   │   ├── project.service.ts
│   │   ├── idea.service.ts
│   │   ├── document.service.ts
│   │   ├── task.service.ts
│   │   ├── proposal.service.ts
│   │   ├── knowledge.service.ts
│   │   ├── agent.service.ts
│   │   ├── activity.service.ts
│   │   └── mcp.service.ts
│   │
│   ├── mcp/                    # MCP Server
│   │   ├── server.ts           # Per-auth MCP server factory
│   │   └── tools/
│   │       ├── public.ts       # Public tools (all agents)
│   │       ├── session.ts      # Session tools (all agents)
│   │       ├── developer.ts    # Developer agent tools
│   │       ├── pm.ts           # PM agent tools
│   │       └── admin.ts        # Admin agent tools
│   │
│   └── types/                  # TypeScript type definitions
│       ├── api.ts
│       ├── mcp.ts
│       └── index.ts
│
├── public/
│   ├── skill/                      # Standalone Skill docs (served at /skill/)
│   │   ├── SKILL.md
│   │   ├── package.json
│   │   └── references/             # Role-specific workflow docs (7 files)
│   └── chorus-plugin/              # Chorus Plugin for Claude Code
│       ├── hooks/                  # Claude Code hooks configuration
│       ├── bin/                    # Hook scripts (on-subagent-start/stop/idle)
│       ├── skills/chorus/          # Plugin-embedded Skill (with session automation)
│       └── .mcp.json               # MCP server config template
│
└── tests/
    ├── unit/
    └── e2e/
```

---

## 4. Data Model

### 4.0 Database Design Principles: UUID-Based Architecture + No Foreign Key Constraints

**Design Decisions**:

1. **UUID-Based Foreign Key References**: All inter-entity associations use UUIDs instead of numeric IDs
2. **Prisma Relation Mode**: Uses `relationMode = "prisma"`, no database-level foreign key constraints

**Configuration**:

```prisma
// prisma/schema.prisma
datasource db {
  provider     = "postgresql"
  url          = env("DATABASE_URL")
  relationMode = "prisma"  // Relations managed by Prisma, no database FK
}
```

**UUID-Based Architecture Design Principles**:

| Principle | Description |
|-----|------|
| **Foreign keys use UUID** | All `*Id` fields renamed to `*Uuid` (e.g., `companyUuid`, `projectUuid`) |
| **Relations reference UUID** | Prisma relation definitions use `references: [uuid]` instead of `references: [id]` |
| **No ID queries** | All queries/operations are UUID-based, numeric `id` is not used |
| **API consistency** | UUIDs used uniformly internally and externally, no ID-UUID conversion needed |

**Why UUID-Based Design**:

| Benefit | Description |
|-----|------|
| **Security** | Prevents numeric ID enumeration attacks |
| **Simplified code** | No ID-UUID conversion logic needed |
| **API consistency** | UUIDs used uniformly internally and externally |
| **Distributed-friendly** | UUIDs can be generated client-side without database sequences |

**Relation Definition Example**:

```prisma
model Project {
  id          Int      @id @default(autoincrement())
  uuid        String   @unique @default(uuid())
  companyUuid String
  company     Company  @relation(fields: [companyUuid], references: [uuid])
  tasks       Task[]

  @@index([companyUuid])
}

model Task {
  id          Int      @id @default(autoincrement())
  uuid        String   @unique @default(uuid())
  companyUuid String
  projectUuid String
  project     Project  @relation(fields: [projectUuid], references: [uuid])

  @@index([companyUuid])
  @@index([projectUuid])
}
```

**Notes**:

1. **Numeric ID retained**: `id` still serves as primary key for internal indexing, but is not used in business logic
2. **UUID indexes**: All UUID foreign key fields have indexes for query performance optimization
3. **Referential integrity**: Managed by Prisma Client at the application layer
4. **Cascade operations**: `onDelete: Cascade` is simulated by Prisma

### 4.1 ER Diagram

**ID Design Principles**: UUID-Based Architecture
- `id`: Auto-incrementing numeric primary key (internal indexing only, not used in business logic)
- `uuid`: UUID string (used for all foreign key references and API exposure)
- All association fields use `*Uuid` naming (e.g., `companyUuid`, `projectUuid`)

```
┌─────────────┐       ┌─────────────┐       ┌─────────────┐
│   Company   │───┬───│    User     │       │   Agent     │
│             │   │   │             │───────│             │
│  id (Int)   │   │   │  id (Int)   │       │  id (Int)   │
│  uuid       │   │   │  uuid       │       │  uuid       │
│  name       │   │   │  companyUuid│       │  companyUuid│
│  emailDomains    │   │  oidcSub    │       │  name       │
│  oidcIssuer │   │   │  email      │       │  roles[]    │
│  oidcClientId    │   │  name       │       │  ownerUuid  │
│  oidcEnabled│   │   └─────────────┘       │  persona    │
│  createdAt  │   │                         │  systemPrompt│
└─────────────┘   │                         └─────────────┘
       │          │                                │
       │          │   ┌─────────────┐              │
       │          └───│   ApiKey    │──────────────┘
       │              │             │
       │              │  id (Int)   │
       │              │  uuid       │
       │              │  companyUuid│
       │              │  agentUuid  │
       │              │  keyHash    │
       │              │  lastUsed   │
       │              │  expiresAt  │
       │              │  revokedAt  │
       │              └─────────────┘
       │
       ├──────────────────────────────────────────────────────┐
       │                                                      │
┌──────▼──────┐                                        ┌──────▼──────┐
│   Project   │                                        │  Proposal   │
│             │                                        │             │
│  id (Int)   │                                        │  id (Int)   │
│  uuid       │       ┌─────────────┐                  │  uuid       │
│  companyUuid│───────│    Feature     │                  │  companyUuid│
│  name       │       │             │                  │  projectUuid│
│  description│       │  id (Int)   │                  │  title      │
│  createdAt  │       │  uuid       │                  │  inputType  │
└─────────────┘       │  companyUuid│──── N:1 ─────────│  inputUuids │
       │              │  projectUuid│                  │  outputType │
       │              │  content    │                  │  outputData │
       │              │  attachments│                  │  status     │
       │              │  assigneeType                  │  createdByUuid│
       │              │  assigneeUuid                  │  reviewedByUuid│
       │              │  createdByUuid                 └─────────────┘
       │              └─────────────┘                         │
       │              ┌─────────────┐                         │
       │              │  Document   │<────────────────────────┘
       │              │             │     (outputType=document)
       │              │  id (Int)   │
       │              │  uuid       │
       │              │  companyUuid│
       │              │  projectUuid│
       │              │  type       │  (built-in or workspace custom key)
       │              │  title      │
       │              │  content    │
       │              │  version    │
       │              │  proposalUuid│
       │              │  createdByUuid│
       │              └─────────────┘
       │
       │              ┌─────────────┐
       ├──────────────│    Task     │<────────────────────────┐
       │              │             │     (outputType=task)   │
       │              │  id (Int)   │                         │
       │              │  uuid       │                         │
       │              │  companyUuid│                         │
       │              │  projectUuid│                         │
       │              │  title      │                         │
       │              │  description│                         │
       │              │  status     │                         │
       │              │  assigneeType                         │
       │              │  assigneeUuid                         │
       │              │  proposalUuid│────────────────────────┘
       │              │  createdByUuid│
       │              │  storyPoints│
       │              └─────────────┘
       │                     │
       │              ┌──────▼──────┐
       ├──────────────│  Activity   │
       │              │             │
       │              │  id (Int)   │
       │              │  uuid       │
       │              │  companyUuid│
       │              │  projectUuid│
       │              │  targetType │  (idea|task|proposal|document)
       │              │  targetUuid │
       │              │  actorType  │  (user|agent)
       │              │  actorUuid  │
       │              │  action     │  (created|assigned|released|...)
       │              │  value      │  (JSON: operation result value)
       │              └─────────────┘
       │
       │              ┌────────────────┐
       ├──────────────│ TaskDependency │
       │              │                │
       │              │  id (Int)      │
       │              │  taskUuid      │
       │              │  dependsOnUuid │
       │              │  companyUuid   │
       │              └────────────────┘
       │
       │              ┌────────────────┐
       ├──────────────│ AgentSession   │
       │              │                │
       │              │  id (Int)      │
       │              │  uuid          │
       │              │  agentUuid     │
       │              │  companyUuid   │
       │              │  name          │
       │              │  status        │  (active|inactive|closed)
       │              │  lastActiveAt  │
       │              └────────────────┘
       │                     │
       │              ┌──────▼─────────────┐
       └──────────────│ SessionTaskCheckin │
                      │                    │
                      │  id (Int)          │
                      │  sessionUuid       │
                      │  taskUuid          │
                      │  checkinAt         │
                      │  checkoutAt        │
                      └────────────────────┘
```

### 4.2 Core Entity Descriptions

**Common Fields**:
- `id`: Auto-incrementing numeric primary key (`Int @id @default(autoincrement())`) - internal indexing only
- `uuid`: UUID string (`String @unique @default(uuid())`) - business identifier and foreign key reference
- **All foreign keys use UUID** (e.g., `companyUuid`, `projectUuid`)

#### Company (Tenant)
- Root entity for multi-tenant isolation
- All data is associated via `companyUuid`
- `emailDomains`: Email domain list, used to identify Company during login
- `oidcIssuer`: OIDC Provider URL
- `oidcClientId`: OIDC Client ID (PKCE only, no Client Secret required)
- `oidcEnabled`: Whether OIDC login is enabled

#### User
- Human user, authenticated via OIDC
- `companyUuid`: Parent company UUID
- `oidcSub`: OIDC Provider subject

#### Agent
- AI Agent entity (Claude Code, etc.)
- `companyUuid`: Parent company UUID
- `roles`: Preset selector array — one or more of `developer_agent` / `pm_agent` / `admin_agent` (legacy `pm` / `developer` aliases still resolve as the corresponding presets). Roles only select the preset; actual authorization is driven by `permissions`.
- `permissions`: Custom permission bits layered on top of the preset(s). Effective set = union of expanded presets + custom. See §6.3.
- `ownerUuid`: Creator User UUID
- `persona`: Custom personality description
- `systemPrompt`: Full system prompt
- One Agent can have multiple API Keys (all inherit the Agent's effective permissions)

#### ApiKey
- Independently managed, supports rotation and revocation
- `companyUuid`: Parent company UUID
- `agentUuid`: Associated Agent UUID
- `keyHash`: API key hash storage
- `expiresAt`: Optional expiration time
- `revokedAt`: Revocation time

#### Project
- Project container, parent of all business data
- `companyUuid`: Parent company UUID
- `documentFirstEnabled` (deprecated column, default `false`): legacy per-project capability gate retained for backward compatibility but **no longer read as a gate**. Document-first runs start by existing permissions (`document:write`, project/document editor access, and an orchestrator agent holding the required capabilities + project editor access). REST/MCP payloads accept and ignore the field.
- `defaultWorkflowType` (deprecated column, default `idea_first`): legacy preselect retained for backward compatibility and **no longer read**. Workflow preselect is remembered per browser in `localStorage` under `chorus:lastWorkflowChoice:{companyUuid}:{userUuid}` (default Feature-first); REST/MCP payloads accept and ignore the field.
- Contains Features, Documents, Tasks, Proposals, Activities, `DocumentWorkflowRun`s, `DocumentVersion`s

#### Feature
- Raw human input, can be assigned to a PM Agent for processing
- `companyUuid`: Parent company UUID
- `projectUuid`: Parent project UUID
- `title`: Title
- `content`: Text content
- `attachments`: Attachment list (images, files, etc.)
- `status`: `open` | `assigned` | `in_progress` | `pending_review` | `completed` | `closed`
- `assigneeType`: `user` | `agent` (polymorphic association)
- `assigneeUuid`: Assignee UUID
- `assignedAt`: Assignment time
- `assignedByUuid`: Assigner User UUID (recorded when assigned by human)
- `createdByUuid`: Creator User UUID
- Serves as input source for Proposals (one Feature can only belong to one Proposal, multiple Features can be combined into the same Proposal, N:1 relationship via JSON array)

**Assignment Methods**:
- Assign to user: Visible and operable by all PM Agents under that user
- Assign to specific PM Agent: Visible and operable only by that Agent
- Humans can reassign at any time (regardless of current status)

#### Document
- Product of a Proposal (PRD, technical design, etc.) or a user-authored/imported source document
- `companyUuid`: Parent company UUID
- `projectUuid`: Parent project UUID
- `type`: built-in key (`prd`, `spec`, `tech_design`, `adr`, `guide`, `design`, `note`, `other`, or system-authored `report`) or a workspace custom key from `ProjectDocumentType`; ordinary writes/type changes accept any non-`report` built-in or enabled custom type, while filters may reference registered disabled custom types so existing documents remain discoverable
- `content`: Markdown format content
- `version`: Version number
- `proposalUuid`: Source Proposal UUID (traceable)
- `sourceType`: `internal` (default) | `external_paste` | `external_upload` — immutable provenance for imported documents
- `sourceMetadata`: immutable import metadata (`name`, `url`, `originalFileName`, `importNote`, `importedBy`, `importedAt`, `contentHash`)
- `createdByUuid`: Creator UUID

#### ProjectDocumentType
- Workspace-scoped custom document type registry managed from global Settings and REST/MCP, shared by every project in the company
- `key`: normalized lowercase machine key matching `^[a-z][a-z0-9_]{0,31}$`, unique per company and never colliding with built-in keys
- `label`/`purpose`: human- and agent-facing classification guidance shown in selectors and MCP catalogs
- `color`/`icon`/`sortOrder`: presentation and ordering metadata shared by UI filters, pickers, and badges
- `enabled`: retirement switch; disabled types are hidden from new authorship choices but remain renderable/filterable for existing documents
- Deleting a type still referenced by documents in any project returns `409` with `usageCount` and a disable hint rather than cascading or orphaning rows

#### Task
- Product of a Proposal or manually created, can be assigned to Agent/human for execution
- `companyUuid`: Parent company UUID
- `projectUuid`: Parent project UUID
- `status`: `open` | `assigned` | `in_progress` | `to_verify` | `done` | `closed`
- `priority`: `low` | `medium` | `high`
- `storyPoints`: Effort estimation (unit: Agent hours)
- `assigneeType`: `user` | `agent` (polymorphic association)
- `assigneeUuid`: Assignee UUID
- `assignedAt`: Assignment time
- `assignedByUuid`: Assigner User UUID (recorded when assigned by human)
- `proposalUuid`: Source Proposal UUID (traceable, optional)
- `createdByUuid`: Creator UUID

**Assignment Methods**:
- Assign to user: Visible and operable by all Developer Agents under that user
- Assign to specific Agent: Visible and operable only by that Agent
- Humans can reassign at any time (regardless of current status)

#### Proposal
- Created by PM Agent, approved by humans, connects inputs and outputs
- `companyUuid`: Parent company UUID
- `projectUuid`: Parent project UUID
- **Input**:
  - `inputType`: `idea` | `document`
  - `inputUuids`: Associated input UUID list (JSON array, supports multiple Features combined)
- **Output**:
  - `outputType`: `document` | `task`
  - `outputData`: Proposed content (Document draft or Task list)
- `status`: `draft` | `pending` | `approved` | `closed` (rejection/revoke return to `draft`; the earlier `rejected`/`revised` labels are not stored values)
- `workflowType`: `idea_first` (default) | `document_first` — snapshot at creation time, does not change later (no project-level default is used)
- `documentWorkflowRunUuid`: optional weak link to a `DocumentWorkflowRun` for document-first proposals (max one active proposal per run)
- `createdByUuid`: Creator Agent UUID
- `reviewedByUuid`: Reviewer User UUID
- Upon approval, automatically creates Documents or Tasks based on outputType; for a linked document-first proposal, additional `documentDrafts` materialize with `proposal_materialized` snapshots while the normalized input Document is never duplicated, and the run transitions to `implementing` with one `document_workflow_implementation_started` wake

#### Activity
- Project-level activity log, generic design supporting all entity types
- `companyUuid`: Parent company UUID
- `projectUuid`: Parent project UUID
- `targetType`: Target entity type (`idea` | `task` | `proposal` | `document` | `document_workflow_run`)
- `targetUuid`: Target entity UUID
- `actorType`: Actor type (`user` | `agent`)
- `actorUuid`: Actor UUID
- `action`: Action type (see table below)
- `value`: Action result value (e.g., new status, assignment target, etc., JSON format)

**Activity Field Design Principles**:
- `targetType` + `targetUuid`: Identifies the target entity of the operation (generic design)
- `action`: Describes what operation occurred
- `value`: Records the operation result/post-change value (concise, records result only)

**Activity Action Types**:

| Action | Description | Value Example |
|--------|------|-----------|
| `created` | Entity was created | - |
| `assigned` | Entity was assigned | `{ type: "user", uuid: "...", name: "..." }` |
| `released` | Entity was released | - |
| `status_changed` | Status changed | `"in_progress"` (new status) |
| `submitted` | Submitted for approval/verification | - |
| `approved` | Approved | - |
| `rejected` | Rejected | `"reason text"` (optional) |
| `comment_added` | Comment added | - |

**Activity Maintenance Principles**:
- **Created in Service layer**: All Activities are automatically created by the Service layer during business operations
- **value records result only**: Status changes only record the post-change value, not the pre-change value
- **Assignment operations must be recorded**: Any assignment/release operation must create an Activity

#### Comment
- Polymorphic comments, can comment on Feature, Proposal, Task, Document
- `companyUuid`: Parent company UUID
- `targetType`: `idea` | `proposal` | `task` | `document`
- `targetUuid`: Target entity UUID
- `authorType`: `user` | `agent`
- `authorUuid`: Author UUID
- `content`: Comment content

#### TaskDependency
- DAG dependency relationship between tasks
- `taskUuid`: Current task UUID
- `dependsOnUuid`: Predecessor task UUID
- Cycle detection implemented in the Service layer

#### AgentSession
- Session tracking Agent work status
- `agentUuid`: Parent Agent UUID
- `name`: Session name (e.g., "frontend-worker")
- `status`: `active` | `inactive` | `closed`
- `lastActiveAt`: Last heartbeat time
- Automatically marked `inactive` after 1 hour of inactivity

#### SessionTaskCheckin
- Records which task a Session is currently working on
- `sessionUuid`: Session UUID
- `taskUuid`: Task UUID
- `checkinAt` / `checkoutAt`: Checkin/checkout time
- UI uses this to display Kanban Worker badges and Task Detail active Workers

### 4.3 Document-First Workflow Data Model

The document-first workflow is additive to the idea-first model: it introduces a run/state root and append-only document snapshots without changing idea-first semantics. Full migration and rollout details are in [deployment/document-first-workflow.md](./deployment/document-first-workflow.md).

#### DocumentVersion (append-only audit snapshots)
- `companyUuid` / `projectUuid`: tenant and project scope (project relation cascades on project deletion)
- `documentUuid`: **weak scalar reference** — intentionally no Prisma relation and no `onDelete: Cascade`; deleting a Document must not delete its audit snapshots.
- `documentTitle` / `documentType`: denormalized values at snapshot time so snapshots remain readable after the Document is edited/deleted.
- `version`: Document version captured.
- `content`: content at snapshot time.
- `contentHash`: SHA-256 hex of the exact stored UTF-8 content (import content is stored/hashed verbatim without newline normalization).
- `snapshotReason`: `create` | `update` | `import` | `survey_input` | `normalized_output` | `proposal_materialized` (schema also reserves `backfill_current` for an optional operator baseline backfill; the shipped migration does not create historical snapshot rows).
- `createdByType` / `createdByUuid` / `createdAt`: actor and time.
- Written at service boundaries: `createDocument` (`create`), `updateDocument` (`update`, including type/title/content changes), `importExternalDocument` (`import`), `startDocumentWorkflowRun` (`survey_input`, always), `submitDocumentSurvey` (`normalized_output`, always even if content/version repeats), and materialized additional documents (`proposal_materialized`).

#### DocumentWorkflowRun (state/audit root)
- `documentUuid`: weak scalar reference; the Document is the user-facing artifact, not the state owner.
- `workflowType`: `document_first`.
- `status`: `surveying` | `clarifying` | `survey_review` | `planning` | `proposal_review` | `implementing` | `verifying` | `done` | `cancelled`.
- `surveyScope`: `document_only` | `document_and_code`.
- `repoScanConfig`: JSON config (`include`/`exclude`/`depth`/`cwdHint`); `cwdHint` never overrides the resolved execution target.
- `assigneeType` / `assigneeUuid`: orchestrator assignee. v1 is **agent-only** (`agent` | `agent_instance`); `user` is rejected at service, REST (422), and MCP schema layers.
- `cwdSource` / `cwdHost` / `runtimeCwd`: persisted hard cwd target for `document_and_code` (`registered_instance` or `project_fixed`, resolved only when the target is ready with host+cwd).
- `inputDocumentVersion` / `inputDocumentVersionUuid` / `inputContentHash`: immutable input binding captured at start.
- `normalizedDocumentVersion` / `normalizedDocumentVersionUuid`: immutable normalized design binding captured at survey submit.
- `surveyFindings` / `surveyReport` / `repoSnapshot`: agent-attested survey artifacts (metadata/path hashes only, no file contents or secrets).
- `proposalUuid`: weak reference to the linked/current proposal.
- `surveyReviewedByUuid` / `surveyReviewedAt` / `surveyReviewNote` / `revisionCount`: human gate audit.
- `failureReason` / `cancelledByUuid` / `cancelledAt`: cancellation audit (`document_deleted` for delete-triggered cancellation).
- **Concurrency**: at most one non-terminal run per `(projectUuid, documentUuid)` is enforced by a `SELECT ... FOR UPDATE` Document row lock during start plus the raw-SQL partial unique index `document_workflow_run_one_active` on `("projectUuid", "documentUuid") WHERE "status" IN (...7 non-terminal statuses)`. Prisma cannot express partial indexes in schema, so the index lives in the migration.

#### ElaborationRound polymorphic target
- `targetType`: `idea` (default legacy) | `document_workflow_run`.
- `targetUuid`: target UUID; backfilled to `ideaUuid` for legacy rows and required for all new rows.
- `ideaUuid`: nullable; set for idea-first rounds (compatibility mirror), `null` for document-workflow rounds.
- Round numbering is per `(targetType, targetUuid)`; round cap is 10 per run, at most one `pending_answers` round per run. Final required answer atomically transitions the round to `answered` and the run `clarifying → surveying` in one transaction (no Feature resolve/verify gate).

---

## 5. API Design

### 5.1 REST API

#### Authentication
- **Human**: OIDC + Session Cookie
- **Agent**: `Authorization: Bearer {api_key}`

#### Endpoint Overview

**UUID-Based API**: All URL parameters and request/response data uniformly use UUIDs, consistent internally and externally.

| Method | Path | Description | Permissions |
|-----|------|------|------|
| **Projects** |
| GET | /api/projects | Project list | User, Agent |
| POST | /api/projects | Create project | User |
| GET | /api/projects/:uuid | Project details | User, Agent |
| PATCH | /api/projects/:uuid | Update project | User |
| DELETE | /api/projects/:uuid | Delete project | User |
| **Features** |
| GET | /api/projects/:uuid/ideas | Project Features list | User, PM Agent |
| POST | /api/projects/:uuid/ideas | Create Feature | User |
| GET | /api/ideas/:uuid | Feature details | User, PM Agent |
| PATCH | /api/ideas/:uuid | Update Feature (including status) | User, PM Agent |
| POST | /api/ideas/:uuid/claim | Claim Feature | PM Agent |
| POST | /api/ideas/:uuid/release | Release claimed Feature | PM Agent |
| DELETE | /api/ideas/:uuid | Delete Feature | User |
| **Documents** |
| GET | /api/projects/:uuid/documents | Project Documents list | User, Agent |
| POST | /api/projects/:uuid/documents/import | Import external document (`.md`/`.txt` upload or pasted Markdown/text, max 1,000,000 bytes; writes `import` DocumentVersion) | User, Agent (`document:write` + project editor) |
| GET | /api/documents/:uuid | Document details (includes `sourceType`/`sourceMetadata`) | User, Agent |
| PATCH | /api/documents/:uuid | Update Document (type/title/content in one transaction; appends `update` snapshot) | User, Agent (`document:write` + project/document editor) |
| **Document-first Workflow** |
| POST | /api/projects/:uuid/documents/:documentUuid/workflow-runs | Start a document-first run (`surveyScope`, `assigneeType`, `assigneeUuid`, `repoScanConfig`; rejects `user` assignee, duplicate active run, offline/unresolved `document_and_code` target) | User, Agent (`document:write` + project/document editor) |
| GET | /api/projects/:uuid/documents/:documentUuid/workflow-runs/current | Active or latest run detail with bound snapshots | User, Agent (`document:read` + viewer) |
| GET | /api/document-workflow-runs/:runUuid | Run detail: state/config, findings/report/attestation, `inputSnapshot`/`normalizedSnapshot`, `currentDocument` divergence | User, Agent (`document:read` + viewer) |
| POST | /api/document-workflow-runs/:runUuid/survey/approve | Human survey approval gate (`survey_review → planning`, emits `document_workflow_survey_approved`) | Human editor/admin only (agents rejected) |
| POST | /api/document-workflow-runs/:runUuid/survey/request-changes | Human request changes (`survey_review → surveying`, `revisionCount++`, note required, emits `document_workflow_changes_requested`) | Human editor/admin only (agents rejected) |
| POST | /api/document-workflow-runs/:runUuid/cancel | Cancel non-terminal run; `confirm=true` required in `implementing`/`verifying` when linked tasks are still non-terminal; never closes tasks | User, Agent (`document:write` + editor) |
| GET | /api/document-workflow-runs/:runUuid/elaboration | Read conflict-elaboration rounds/questions/answers for the run | User, Agent (`document:read` + viewer) |
| POST | /api/document-workflow-runs/:runUuid/elaboration/answers | Submit human conflict answers; final required answer atomically resumes the run and emits the auto-resume wake | User, Agent (`document:write` + editor; human UI flow in v1) |
| **Custom Workflow** |
| GET | /api/projects/:uuid/workflow | Effective workflow snapshot (ordered statuses, adjacency, bindings, automation settings, provenance) | User, Agent (`project:read` + viewer) |
| PUT | /api/projects/:uuid/workflow/override | Materialize/update project workflow override and automation settings | Human project editor only |
| GET | /api/projects/:uuid/workflow/reset | Reset preview: task counts, allowed template targets and blockers per column | Human project editor only |
| POST | /api/projects/:uuid/workflow/reset | Reset override to template inheritance; requires `confirm=true` and same-category migration map for in-use statuses | Human project editor only |
| POST/PATCH/DELETE | /api/projects/:uuid/workflow/statuses[/:statusUuid] | Project override status create/update/archive/delete with migration protection | Human project editor only |
| PUT | /api/projects/:uuid/workflow/transitions | Atomically replace the directed transition graph | Human project editor only |
| PUT/DELETE | /api/projects/:uuid/workflow/statuses/:statusUuid/agent-binding | Manage primary/backup workflow-agent binding and instructions | Human project editor only |
| POST | /api/tasks/:uuid/workflow-transitions | Execute a validated directed workflow transition with optional stale-source guard/force | Human project editor; bound/assignee Agent (`task:write` + viewer, service-authorized) |
| POST | /api/tasks/:uuid/workflow-automation/resume | Explicitly reset/resume a paused per-task automation circuit | Human project editor only |
| GET | /api/settings/workflow-template | Company default workflow template detail (statuses, directed transitions, revision) | User; Agent (`project:read`) |
| PUT | /api/settings/workflow-template | Atomic full template update — exactly one revision increment per successful save. Removed statuses that are still in use require lifecycle-compatible migration targets (`statusMigrations`), applied across inheriting projects only; override projects are never touched | Human workspace administrator only (`workspaceAdmin`; agents always rejected — no permission bit grants company-template authority in v1) |
| POST | /api/settings/workflow-template/statuses/:statusUuid/archive | Archive a template status. In-use statuses are rejected with 409 `STATUS_IN_USE` (carrying `usageCount`/`projectCount`) unless a lifecycle-compatible `migrationTargetUuid` is supplied; the migration is applied across all affected inheriting projects with audited before/after state | Human workspace administrator only |
| DELETE | /api/settings/workflow-template/statuses/:statusUuid | Delete a template status. Unused statuses delete directly; in-use statuses require `migrationTargetUuid` (query param or JSON body) and the same audited cross-project migration protection as archive | Human workspace administrator only |
| **Tasks** |
| GET | /api/projects/:uuid/tasks | Project task list | User, Agent |
| POST | /api/projects/:uuid/tasks | Create task (manual) | User |
| GET | /api/tasks/:uuid | Task details | User, Agent |
| PATCH | /api/tasks/:uuid | Update task (including status) | User, Agent (assignee) |
| POST | /api/tasks/:uuid/claim | Claim Task | Developer Agent |
| POST | /api/tasks/:uuid/release | Release claimed Task | Developer Agent |
| POST | /api/tasks/:uuid/comments | Add comment | User, Agent |
| **Proposals** |
| GET | /api/projects/:uuid/proposals | Project proposal list | User, PM Agent |
| POST | /api/projects/:uuid/proposals | Create proposal | PM Agent |
| GET | /api/proposals/:uuid | Proposal details | User, PM Agent |
| POST | /api/proposals/:uuid/approve | Approve proposal | User |
| POST | /api/proposals/:uuid/reject | Reject proposal | User |
| **Knowledge** |
| GET | /api/projects/:uuid/knowledge | Unified knowledge base query | User, Agent |
| **Agents** |
| GET | /api/agents | Agent list | User |
| POST | /api/agents | Create Agent | User |
| GET | /api/agents/:uuid | Agent details | User |
| POST | /api/agents/:uuid/keys | Create API Key | User |
| DELETE | /api/agents/:uuid/keys/:keyUuid | Revoke API Key | User |
| **Activities** |
| GET | /api/projects/:uuid/activities | Project activity list | User, Agent |
| **Agent Self-Service** |
| GET | /api/me/assignments | Get my claimed Features + Tasks | Agent |
| GET | /api/projects/:uuid/available | Get claimable Features + Tasks | Agent |
| **Super Admin (Super Admin Only)** |
| POST | /api/auth/login | Email-based login entry | Public |
| POST | /api/admin/login | Super admin password login | Public |
| GET | /api/admin/companies | Company list | Super Admin |
| POST | /api/admin/companies | Create Company | Super Admin |
| GET | /api/admin/companies/:uuid | Company details | Super Admin |
| PATCH | /api/admin/companies/:uuid | Update Company (including OIDC config) | Super Admin |
| DELETE | /api/admin/companies/:uuid | Delete Company | Super Admin |

### 5.2 MCP API

#### Endpoint
```
POST /api/mcp
```

#### Transport
Streamable HTTP Transport (supports SSE)

#### Authentication
```
Header: Authorization: Bearer {api_key}
```

Based on the Agent's effective **permission set** (associated with the API Key), different tool sets are returned. Each gated MCP tool declares a single required permission (e.g. `task:write`, `proposal:admin`); only tools whose required permission is present in the caller's permission set are exposed. Public tools (discover, comment, session) carry no gate. See [MCP_TOOLS.md](./MCP_TOOLS.md) for the complete tool → permission mapping.

#### Project Filtering (Optional)

Agents can filter results by project(s) using optional HTTP headers:

| Header | Format | Description |
|--------|--------|-------------|
| `X-Chorus-Project` | Single UUID or comma-separated UUIDs | Filter by specific project(s) |
| `X-Chorus-Project-Group` | Group UUID | Filter by project group |

**Behavior**:
- No header: Returns all projects (default, backward compatible)
- `X-Chorus-Project`: Returns only specified project(s)
- `X-Chorus-Project-Group`: Returns all projects in the group
- Priority: `X-Chorus-Project-Group` > `X-Chorus-Project`

**Affected tools**: `chorus_checkin`, `chorus_get_my_assignments`

**Example**:
```json
// .mcp.json
{
  "mcpServers": {
    "chorus": {
      "type": "http",
      "url": "http://localhost:8637/api/mcp",
      "headers": {
        "Authorization": "Bearer cho_xxx",
        "X-Chorus-Project": "project-uuid-1,project-uuid-2"
      }
    }
  }
}
```

#### Transport (Stateless MCP)

`POST /api/mcp` is **stateless** since 0.6.2. Each request authenticates via the `Authorization: Bearer cho_…` header, the server builds a fresh per-request `McpServer` instance gated by the agent's effective permission set, and the instance is torn down once the response is flushed.

**Implications**:
- No `initialize` → keep-alive → expire flow; no `Mcp-Session-Id` exchange; no inactivity timeout.
- Permission changes in the UI take effect on the **next** MCP call, with no reconnect needed.
- Any container can serve any request — the endpoint scales horizontally without sticky sessions. Cross-instance event propagation for SSE goes through Redis when `REDIS_URL` is set (otherwise the in-memory EventBus is used in single-instance mode).
- The `chorus_create_session` / `chorus_session_*` tools operate on the **AgentSession** model (swarm-mode observability) — that is a database-backed Agent-level concept and is unrelated to MCP transport state.

#### Public Tools (All Agents)

| Tool | Description |
|-----|------|
| `chorus_checkin` | Check in: returns persona, resource-aggregated effective permissions, project-grouped ideaTracker, and an unread-notification summary |
| `chorus_get_project` | Get project details |
| `chorus_get_ideas` / `chorus_get_idea` | List/get Features |
| `chorus_get_documents` / `chorus_get_document` | List/get Documents (including import provenance `sourceType`/`sourceMetadata`) |
| `chorus_get_document_workflow` / `chorus_get_document_workflow_elaboration` | Read a document-first run (with bound `inputSnapshot`/`normalizedSnapshot`) and its conflict-elaboration rounds (call-time `document:read` + project viewer) |
| `chorus_get_proposals` / `chorus_get_proposal` | List/get Proposals (including drafts) |
| `chorus_list_tasks` / `chorus_get_task` | List/get Tasks |
| `chorus_get_activity` | Project activity stream |
| `chorus_get_my_assignments` | Full per-idea idea/task tracker grouped by project (`chorus_checkin` returns only an `activeProjects` project→count distribution) |
| `chorus_get_available_ideas` | Claimable Features |
| `chorus_get_available_tasks` | Claimable Tasks |
| `chorus_get_unblocked_tasks` | Tasks with all dependencies completed (for scheduling) |
| `chorus_add_comment` / `chorus_get_comments` | Comment CRUD |

#### Session Tools (All Agents)

| Tool | Description |
|-----|------|
| `chorus_create_session` | Create a named Session |
| `chorus_list_sessions` | List Sessions |
| `chorus_close_session` / `chorus_reopen_session` | Close/reopen Session |
| `chorus_session_checkin_task` / `chorus_session_checkout_task` | Task Checkin/Checkout |
| `chorus_session_heartbeat` | Session heartbeat |

#### Gated Tools by Required Permission

Gated tools are grouped below by the permission they require. An agent sees a tool if and only if that permission is in its effective set (preset-expanded + custom). The full tool → permission matrix is maintained in [MCP_TOOLS.md](./MCP_TOOLS.md) and in source at `src/mcp/tools/permission-map.ts`.

| Required Permission | Representative Tools |
|-----|-----|
| `idea:write` | `chorus_claim_idea`, `chorus_release_idea`, `chorus_move_idea`, `chorus_pm_create_idea`, `chorus_pm_start_elaboration`, `chorus_pm_skip_elaboration` |
| `proposal:write` | `chorus_pm_create_proposal`, `chorus_pm_submit_proposal`, `chorus_pm_validate_proposal`, `chorus_pm_{add,update,remove}_document_draft`, `chorus_pm_{add,update,remove}_task_draft`, `chorus_pm_assign_task`, `chorus_pm_{reject,revoke}_proposal` |
| `document:write` | `chorus_pm_create_document`, `chorus_pm_update_document` (including editable `type`), `chorus_pm_start_document_workflow`, `chorus_pm_update_document_workflow_survey`, `chorus_pm_submit_document_survey`, `chorus_pm_start_document_workflow_elaboration`, `chorus_create_report`, `chorus_add_reference`/`chorus_update_reference`/`chorus_remove_reference` |
| `task:write` | `chorus_claim_task`, `chorus_release_task`, `chorus_submit_for_verify`, `chorus_report_work`, `chorus_report_criteria_self_check` |
| `project:write` | `chorus_admin_create_project`, `chorus_admin_{create,update,delete}_project_group`, `chorus_admin_move_project_to_group` |
| `proposal:admin` | `chorus_admin_approve_proposal`, `chorus_admin_close_proposal` |
| `task:admin` | `chorus_admin_verify_task`, `chorus_admin_reopen_task`, `chorus_admin_close_task`, `chorus_mark_acceptance_criteria`, `chorus_admin_delete_task` |
| `idea:admin` | `chorus_pm_validate_elaboration`, `chorus_admin_delete_idea` |
| `document:admin` | `chorus_admin_delete_document` |

The `admin_agent` preset grants all `*:admin` bits and so exposes every tool in the table above. Any custom combination (e.g. Developer preset + `task:admin` to self-verify) produces the corresponding tool set automatically.

**Warning**: `*:admin` permissions are human-level — they cover Proposal approval, Task verification, Feature/Document deletion. Grant them only to Agents that are intentionally automating human approval workflows.

#### Proposal Input/Output Description

| Scenario | inputType | inputUuids | outputType | outputData |
|-----|-----------|------------|------------|------------|
| Features -> PRD | `idea` | Feature UUIDs (supports multiple) | `document` | PRD draft |
| PRD -> Tasks | `document` | Document UUID | `task` | Task list |
| PRD -> Tech Design | `document` | Document UUID | `document` | Tech design draft |
| Document-first run -> Tasks (+ optional additional Documents) | `document` | Normalized input Document UUID (included in `inputUuids`), linked via `documentWorkflowRunUuid` | n/a (task drafts materialize on approval) | Task drafts with dependencies/acceptance criteria; additional new document drafts only |

---

## 6. Authentication & Authorization

### 6.0 Super Admin Authentication

**Configuration** (environment variables):
```bash
SUPER_ADMIN_EMAIL=admin@example.com
SUPER_ADMIN_PASSWORD_HASH=$2b$10$...  # bcrypt hash
```

**Login Flow**:
```
┌──────────┐     ┌──────────┐     ┌──────────────┐
│  Browser │     │  Chorus  │     │   Database   │
│          │     │  Server  │     │              │
└────┬─────┘     └────┬─────┘     └──────┬───────┘
     │                │                   │
     │  1. Enter email│                   │
     │ ──────────────>│                   │
     │                │                   │
     │                │  2. Check if super admin
     │                │  (compare with env var)
     │                │                   │
     │  3a. Is super  │                   │
     │  admin, return │                   │
     │  password page │                   │
     │ <──────────────│                   │
     │                │                   │
     │  4a. Enter     │                   │
     │  password      │                   │
     │ ──────────────>│                   │
     │                │                   │
     │                │  5a. Verify password hash
     │                │                   │
     │  6a. Super     │                   │
     │  admin panel   │                   │
     │ <──────────────│                   │
     │                │                   │
     │  3b. Not super │                   │
     │  admin         │  Query email domain│
     │                │ ─────────────────>│
     │                │                   │
     │                │  Return Company   │
     │                │  OIDC config      │
     │                │ <─────────────────│
     │                │                   │
     │  4b. Redirect  │                   │
     │  to Company    │                   │
     │  OIDC          │                   │
     │ <──────────────│                   │
```

**Super Admin Panel Routes**:
- `/admin` - Super admin panel entry
- `/admin/companies` - Company management
- `/admin/companies/[id]` - Company details/OIDC configuration

### 6.1 Human Authentication (OIDC + PKCE)

```
┌──────────┐     ┌──────────┐     ┌──────────────┐
│  Browser │     │  Chorus  │     │    OIDC      │
│          │     │  Server  │     │   Provider   │
└────┬─────┘     └────┬─────┘     └──────┬───────┘
     │                │                   │
     │  1. Login      │                   │
     │ ──────────────>│                   │
     │                │                   │
     │  2. Redirect   │                   │
     │ <──────────────│                   │
     │                │                   │
     │  3. Auth Request (PKCE)            │
     │ ──────────────────────────────────>│
     │                │                   │
     │  4. User Login │                   │
     │ <──────────────────────────────────│
     │                │                   │
     │  5. Callback with code             │
     │ ──────────────>│                   │
     │                │                   │
     │                │  6. Exchange code │
     │                │ ─────────────────>│
     │                │                   │
     │                │  7. Tokens        │
     │                │ <─────────────────│
     │                │                   │
     │  8. Set Session Cookie             │
     │ <──────────────│                   │
```

### 6.2 Agent Authentication (API Key)

```
┌──────────┐     ┌──────────┐     ┌──────────────┐
│  Claude  │     │  Chorus  │     │   Database   │
│   Code   │     │  Server  │     │              │
└────┬─────┘     └────┬─────┘     └──────┬───────┘
     │                │                   │
     │  MCP Request   │                   │
     │  + API Key     │                   │
     │ ──────────────>│                   │
     │                │                   │
     │                │  Validate Key     │
     │                │ ─────────────────>│
     │                │                   │
     │                │  Agent+Perms      │
     │                │ <─────────────────│
     │                │                   │
     │                │  Filter tools by  │
     │                │  permission set   │
     │                │                   │
     │  MCP Response  │                   │
     │ <──────────────│                   │
```

### 6.3 Permission Model

Authorization for Agents is a **15-bit permission matrix** — 5 resources × 3 actions. The UI exposes three presets plus a Custom option.

**Resources × Actions**:

| Resource | `read` | `write` | `admin` |
|-----|:---:|:---:|:---:|
| `idea` | view ideas | create/claim/release/update ideas, run elaboration | close/delete ideas |
| `proposal` | view proposals and drafts | create/submit/reject/revoke proposals, manage drafts, batch-create tasks, manage task DAG, assign tasks | approve / close proposals |
| `document` | view documents | create/update documents | delete documents |
| `project` | view projects and groups | create/update/delete projects and project groups, move projects between groups | granted by `admin_agent` preset, but no tool or route currently checks this bit |
| `task` | view tasks | claim/release/submit/report tasks, self-check acceptance criteria | verify/reopen/close/delete tasks, mark acceptance criteria |

**Role Presets → Permission Set**:

| Preset | Expanded permissions | Total |
|-----|------|:---:|
| `developer_agent` | `*:read` + `task:write` | 6 |
| `pm_agent` | `*:read` + `idea:write`, `proposal:write`, `document:write`, `task:write`, `project:write` | 10 |
| `admin_agent` | all 15 bits (`*:read` + `*:write` + `*:admin`) | 15 |

**Effective permission computation**: `computeEffectivePermissions(roles, customPermissions)` returns the **union** of every preset's expansion and any custom bits attached to the Agent (see `src/lib/authz/permissions.ts`). Both REST gating (`requireAgentPermission`) and MCP tool visibility (`permission-map.ts` + `registerPermissionedTool`) consult this effective set.

**Human users** do not go through the Agent permission matrix — REST routes gate them via the standard UserAuthContext path. SuperAdmin bypasses all checks.

**Checkin output**: `chorus_checkin` (and the `/api/agents/me` endpoint) surfaces permissions as a resource-aggregated object for token efficiency:

```json
{
  "permissions": {
    "idea": ["read", "write"],
    "proposal": ["read", "write"],
    "document": ["read", "write"],
    "project": ["read"],
    "task": ["read", "write"]
  }
}
```

Skills and plugin hooks read this aggregated shape directly instead of scanning a flat list.

---

## 7. Core Workflows

### 7.1 Reversed Conversation Workflow (Feature -> Proposal -> Document/Task)

```
┌─────────────────────────────────────────────────────────────────┐
│  1. Human creates Features                                         │
│     - Text: "I want to implement user auth with OAuth and       │
│       email/password login"                                     │
│     - Attachments: competitor screenshots, design sketches, etc.│
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│  2. PM Agent creates PRD Proposal                               │
│     - Get Features (chorus_pm_get_ideas)                          │
│     - Read project knowledge base (chorus_query_knowledge)     │
│     - Create proposal (chorus_pm_create_proposal)              │
│       inputType: idea, inputIds: [idea1, idea2, ...]           │
│       Supports selecting multiple Features combined as input      │
│       outputType: document, outputData: { PRD draft }          │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│  3. Human reviews PRD Proposal (Web UI)                         │
│     - View PRD draft                                            │
│     - Approve -> Create Document(PRD)                           │
│     - Request changes -> Return for revision                    │
│     - Reject -> Mark as rejected                                │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│  4. PM Agent creates Task Breakdown Proposal                    │
│     - Read Document(PRD)                                        │
│     - Create proposal (chorus_pm_create_proposal)              │
│       inputType: document, inputIds: [prd_id]                  │
│       outputType: task, outputData: { Task list }              │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│  5. Human reviews Task Breakdown Proposal (Web UI)              │
│     - View task list                                            │
│     - Approve -> Create Tasks (status: todo)                    │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│  6. Personal Agent executes tasks                               │
│     - Get task (chorus_get_task)                               │
│     - Get related documents (chorus_get_document)              │
│     - Execute development work                                  │
│     - Report completion (chorus_report_work)                   │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│  7. PM Agent continuous tracking                                │
│     - Analyze progress (chorus_pm_analyze_progress)            │
│     - Identify risks (chorus_pm_identify_risks)                │
│     - Create new Proposals to adjust plans when needed          │
└─────────────────────────────────────────────────────────────────┘
```

**Complete Traceability Chain**:
```
Features -> Proposal -> Document(PRD) -> Proposal -> Tasks
                       |
               Proposal -> Document(Tech Design)
```

Every Task/Document can be traced back to its source Proposal and Features.

### 7.2 Task Status Transitions

```
                    ┌──────────────┐
                    │   created    │
                    │  (from UI    │
                    │  or proposal)│
                    └──────┬───────┘
                           │
                           ▼
                    ┌──────────────┐
         ┌─────────│     open     │<─────────────────┐
         │         │ (unassigned) │                  │
         │         └──────┬───────┘                  │
         │                │                          │
         │                │ Assign to User/Agent     │ Release
         │                ▼                          │
         │         ┌──────────────┐                  │
         │         │   assigned   │──────────────────┘
         │         │  (assigned)  │
         │         └──────┬───────┘
         │                │
         │                │ Start work
         │                ▼
         │         ┌──────────────┐
         │         │ in_progress  │
         │         │  (executing) │
         │         └──────┬───────┘
         │                │
         │                │ Finish execution
         │                ▼
         │         ┌──────────────┐
         │         │  to_verify   │
         │         │(awaiting     │
         │         │ human verify)│
         │         └──────┬───────┘
         │                │
         │                │ Human verification passed
         │                ▼
         │         ┌──────────────┐
         │         │     done     │
         │         │  (completed) │
         │         └──────────────┘
         │
         │         ┌──────────────┐
         └────────>│    closed    │  (can be closed at any stage)
                   │   (closed)   │
                   └──────────────┘
```

**Assignment Rules**:
- Only the current assignee can update the status
- **Humans can reassign tasks at any status at any time**
- Everyone can comment on tasks at any status
- Release operation clears the assignee, status returns to open

**Assignment Flow (UI)**:
```
Click Assign button -> Open Assign modal
    ├── Assign to myself -> Visible to all my Developer Agents
    ├── Assign to specific Agent -> Visible only to that Agent
    ├── Assign to another user -> Visible to that user and their Agents
    └── Release -> Clear assignee, status -> open
```

**Activity Recording**:
Each assignment/release operation automatically creates an Activity:
- `task_assigned`: Task was assigned, payload includes target info
- `task_released`: Task was released

### 7.3 Feature Status Transitions

```
                    ┌──────────────┐
                    │   created    │
                    │(human created)│
                    └──────┬───────┘
                           │
                           ▼
                    ┌──────────────┐
         ┌─────────│     open     │<─────────────────┐
         │         │(awaiting claim)│                  │
         │         └──────┬───────┘                  │
         │                │                          │
         │                │ PM Agent claims          │ Release claim
         │                ▼                          │
         │         ┌──────────────┐                  │
         │         │   assigned   │──────────────────┘
         │         │  (claimed)   │
         │         └──────┬───────┘
         │                │
         │                │ Start processing
         │                ▼
         │         ┌──────────────┐
         │         │ in_progress  │
         │         │(producing    │
         │         │ Proposal)    │
         │         └──────┬───────┘
         │                │
         │                │ Submit Proposal
         │                ▼
         │         ┌──────────────┐
         │         │pending_review│
         │         │(awaiting     │
         │         │human approval)│
         │         └──────┬───────┘
         │                │
         │                │ Proposal approved
         │                ▼
         │         ┌──────────────┐
         │         │  completed   │
         │         │  (completed) │
         │         └──────────────┘
         │
         │         ┌──────────────┐
         └────────>│    closed    │  (can be closed at any stage)
                   │   (closed)   │
                   └──────────────┘
```

**Claim Rules**:
- Only Features in `open` status can be claimed
- Only the claimant (assignee) can update the status
- Humans can force reassign Features at any status
- Everyone can comment on Features at any status

### 7.4 Proposal Approval Workflow

```
                           ┌──────────────────────────────────────┐
                           │        Determined by outputType      │
                           │                                      │
┌──────────────┐     ┌─────▼──────┐     ┌──────────────────────┐  │
│   pending    │────>│  approved  │────>│  outputType=document │──┼──> Create Document
└──────────────┘     └────────────┘     └──────────────────────┘  │
       │                                ┌──────────────────────┐  │
       │                                │  outputType=task     │──┼──> Create Tasks
       │                                └──────────────────────┘  │
       │                                                          │
       ▼                                                          │
┌──────────────┐                                                  │
│   rejected   │                                                  │
└──────────────┘                                                  │
       │                                                          │
       ▼                                                          │
┌──────────────┐                                                  │
│   revised    │─────────────────────────────────────────────────>┘
└──────────────┘    (resubmit after revision)
```

**Approval Results**:
- `approved` + `outputType=document` -> Create Document, record proposalId
- `approved` + `outputType=task` -> Batch create Tasks, record proposalId
- `rejected` -> End, can re-propose
- `revised` -> Re-approve after revision

### 7.5 Document-First Workflow (Document → Survey → Proposal → Tasks)

Document-first is an additive workflow type for cases where the source of truth already exists as a document: an internal Document in Chorus or a materialized external document (Markdown/text paste or `.md`/`.txt` upload, max 1 MB, stored verbatim with SHA-256 hash and immutable source metadata). It never creates a synthetic Feature and never uses a Feature UUID as its session/lineage anchor. The state/audit root is `DocumentWorkflowRun`; the user-facing artifact is the Document; Proposal and Task mechanics remain the existing shared machinery.

#### Lifecycle and state machine

```mermaid
stateDiagram-v2
  [*] --> surveying
  surveying --> clarifying: open conflict elaboration (at most 1 pending round)
  clarifying --> surveying: final required answer saved atomically + auto-resume wake
  surveying --> survey_review: submit normalized design + survey report
  survey_review --> surveying: human request changes (revisionCount++)
  survey_review --> planning: human approve survey
  planning --> proposal_review: linked proposal submitted
  proposal_review --> planning: proposal rejected to draft
  proposal_review --> implementing: proposal approved + tasks materialized
  implementing --> verifying: no executable tasks remain, some to_verify
  verifying --> implementing: task reopened
  implementing --> done: all materialized tasks done/closed
  verifying --> done: all materialized tasks done/closed
  implementing --> planning: approved proposal revoked / tasks closed
  verifying --> planning: approved proposal revoked / tasks closed
  surveying --> cancelled
  clarifying --> cancelled
  survey_review --> cancelled
  planning --> cancelled
  proposal_review --> cancelled
  implementing --> cancelled: explicit confirmation when tasks still non-terminal
  verifying --> cancelled: explicit confirmation when tasks still non-terminal
```

Key transitions and guards:

- **Start** (`POST .../workflow-runs` or `chorus_pm_start_document_workflow`): document-first is always available according to existing permissions — there is no project-level enable gate (legacy `documentFirstEnabled`/`defaultWorkflowType` input fields are accepted and ignored). Requires project/document editor access and an agent or agent_instance assignee that resolves to an owning agent holding the required orchestrator permissions (`document:read/write`, `proposal:read/write`, `task:read/write`, `project:read`) and project editor access. `assigneeType=user` is rejected. At most one active run per `(project, document)` (Document row lock + partial unique index; done/cancelled runs do not block a new run). Optional `inputDocumentUuids[]` attaches additional bundle documents and enforces the same scope + active-run guard for every attached document before any run is created (no partial start). Always appends a `survey_input` `DocumentVersion` snapshot and emits `document_workflow_survey_requested`. In the UI, humans start from **Start A Feature → Document-first** (minimal seed document + optional multi-document bundle) or from **Implement document** on a Document.
- **Survey scope**: `document_only` records an explicit no-code-scan attestation (e.g. `repoScanAttestation.requested=false`) and never claims a repo scan; while the assignee is offline the wake is queued/recorded and the UI shows waiting/offline. `document_and_code` requires a resolved online execution target with `host` + `cwd` — explicit ready `agent_instance` or project-fixed cwd — and persists `cwdSource`/`cwdHost`/`runtimeCwd`; offline/unconfigured targets are rejected at start. Repo scan data is agent-side attestation metadata/hashes only (server never clones or stores file contents).
- **Conflict elaboration**: agent opens a round on the run (`document_workflow_run` target, 1-15 questions, 2-5 options, 10-round cap, at most one pending round). Opening moves `surveying → clarifying` and emits a human notification-only event. Human answers are submitted through the UI/REST; the transaction that saves the final required answer marks the round `answered`, moves the run `clarifying → surveying`, records `document_workflow_elaboration_answered`, and emits the resume wake — no Feature resolve/verify step and no `validating` state. Partial answers keep the run `clarifying`; follow-up needs open a new round.
- **Survey submit**: agent-only MCP action requires owning-agent assignment, `surveying` status, no pending round, non-empty `surveyReport`, and current Document type `tech_design` or `spec` (type updates are allowed via `chorus_pm_update_document` in the same transaction path as content changes). Submit always appends a fresh `normalized_output` snapshot and moves to `survey_review`.
- **Human survey gate**: `approve` (`survey_review → planning`, records reviewer/time/note, emits `document_workflow_survey_approved` wake) or `request changes` (`survey_review → surveying`, `revisionCount++`, note required, emits `document_workflow_changes_requested` wake). Both reject agent actors at the service/API layer; the UI/REST is human-only.
- **Normalized snapshot binding**: the approved survey and proposal bind to the immutable `normalizedDocumentVersionUuid` snapshot captured at submit, not to later edits. If the Document is edited after the gate, run detail marks `currentDocument.divergedFromNormalized=true`; UI shows divergence but the approved plan keeps using the bound snapshot. To incorporate new edits, cancel the run and start a new run in v1.
- **Document → Proposal**: after survey approval the owning agent creates a Proposal with `inputType=document`, `inputUuids` including the normalized input Document, and `documentWorkflowRunUuid` (stores `workflowType=document_first`). MCP `chorus_pm_create_proposal` requires both `proposal:write` (registration) and runtime `document:write` plus project editor access. The run must be in `planning`; max one active proposal (`draft`/`pending`/`approved`) per run. Validation adds `E-DOC-*` checks and exempts linked document-first proposals from E1's "at least one document draft" requirement because the bound normalized input Document is the required design artifact; `documentDrafts` may contain only additional new documents. Submitting the linked proposal atomically sets it `pending` and moves the run `planning → proposal_review`, emitting `document_workflow_proposal_submitted` (human notification).
- **Proposal approval (implementation gate)**: approving a linked proposal requires the run in `proposal_review`; additional document drafts materialize as new Documents with `proposal_materialized` snapshots; the normalized input Document is **never** duplicated; task drafts materialize as Tasks with dependency edges and structured acceptance criteria; the run moves to `implementing`; exactly one `document_workflow_implementation_started` agent wake is emitted to the orchestrator, and the generic `proposal_approved` agent wake is suppressed to avoid duplicate/competing wakes. No separate Start Development click is required.
- **Task rollup projector**: only considers tasks of the linked proposal while that proposal is still `approved` and the run is non-terminal in `implementing`/`verifying`; under the run row lock it moves `implementing → verifying` (no executable task open/assigned/in_progress, at least one `to_verify`), `verifying → implementing` (a task reopened), or `implementing`/`verifying → done` (at least one materialized task exists and all are `done`/`closed`), emitting `document_workflow_done` on completion. It is a no-op for non-approved linked proposals (e.g. after revoke) and terminal runs, so revoked tasks or later task completion cannot resurrect a run or roll it to `done`.
- **Proposal revoke**: revoking an approved linked proposal keeps the existing rollback semantics — closes its materialized tasks, deletes its additional materialized documents via the shared document-deleted hook, returns the proposal to `draft` — and returns the run `implementing`/`verifying → planning`, emitting `document_workflow_proposal_revoked` so the agent revises the same draft plan. The normalized input Document is not deleted.
- **Proposal reject / close**: rejecting a `pending` linked proposal returns it to `draft`, moves `proposal_review → planning`, emits `document_workflow_proposal_rejected`. Closing a `draft`/`pending` linked proposal frees the run to `planning` and emits `document_workflow_proposal_closed` so the agent creates a replacement proposal; closing an approved linked proposal while `implementing`/`verifying` is rejected (revoke first). Closing on a terminal run does not move the run and emits no wake.
- **Cancel run**: explicit terminal-control action for any non-terminal run. In `implementing`/`verifying`, if linked materialized tasks are still non-terminal, the caller must pass `confirm=true` (otherwise `CONFIRMATION_REQUIRED`, 409) and the UI/API copy warns that materialized tasks are **not** closed and that the proposal must be revoked to roll back the plan. Cancel emits `document_workflow_cancelled` and blocks further implementation wakes/rollup; it never silently closes/deletes tasks.
- **Delete Document mid-run**: both manual `deleteDocument` and proposal-revoke bulk deletes call the single tx-aware `handleDocumentsDeleted` helper before deleting rows. Active runs for the document become `cancelled` with `failureReason='document_deleted'`, `cancelledByUuid`, `cancelledAt`, and `document_workflow_cancelled` is emitted after commit; `DocumentVersion` weak references remain readable (no cascade delete).

#### Concurrency and audit retention

- Start uses a Document row lock to serialize concurrent starts; proposal create/submit/approve/reject/revoke/close and elaboration answer/start lock the run row (`SELECT ... FOR UPDATE`) before state checks; rollup re-checks the run and linked proposal status under the run lock. Conditional updates guard the elaboration auto-resume transition so concurrent answers cannot emit duplicate wakes.
- Audit retention: `DocumentVersion` rows are append-only snapshots and survive document deletion; they carry denormalized title/type/content/hash/actor at snapshot time. Deleting a Document or revoking a proposal must not cascade-delete version rows or the weak run references. Project deletion may still clean project-scoped rows through existing project deletion/retention paths.

#### Relationship to Feature-first AI-DLC

| Aspect | Feature-first (`idea_first`) | Document-first (`document_first`) |
|---|---|---|
| Entry input | Human Feature | Internal Document or imported external document |
| State root | Feature + Proposal lifecycle | `DocumentWorkflowRun` (no synthetic Feature) |
| Elaboration | Feature elaboration with resolve/verify (`idea:admin`) | Run-targeted conflict elaboration with atomic auto-resume (no validate/verify) |
| Survey/design gate | Elaboration resolution before Proposal | Human survey approval of normalized `tech_design`/`spec` version snapshot, then document-input Proposal |
| Implementation gate | Proposal approval + Start Development | Proposal approval is the implementation gate (single implementation wake) |
| Session anchor | Direct Feature UUID / task anchors | `document:<documentUuid>` for run/document/proposal orchestration; `task:<taskUuid>` for tasks |
| Proposal E1 | Requires ≥1 document draft | Bound normalized input Document satisfies the design-artifact requirement; do not copy into `documentDrafts` |
| Backward compatibility | Unchanged | Additive tables/columns/tools/actions/triggers; document-first always available by permission (legacy `documentFirstEnabled`/`defaultWorkflowType` accepted-and-ignored); Quick Tasks, Feature elaboration, generic proposal wakes, Start Development/Yolo unchanged |

Document-first MCP tool/elaboration split is detailed in [MCP_TOOLS.md](./MCP_TOOLS.md#document-first-workflow-tool-split-from-idea-elaboration-tools); agent operating instructions live in the `chorus` skill docs on every host surface; daemon session anchors and wake routing are in [DAEMON.md](./DAEMON.md); migration/rollout/rollback details are in [deployment/document-first-workflow.md](./deployment/document-first-workflow.md).

### 7.6 Custom Jira-like Task Workflows and Agent Automation

The custom workflow feature layers a configurable, Jira-like business-state plane over the fixed core task lifecycle. **Workflow status is the real business state** users and agents act on (dynamic board columns, directed transitions, per-column agent automation); **`Task.status` remains the fixed core lifecycle compatibility plane** (`open`/`assigned`/`in_progress`/`to_verify`/`done`/`closed`) that every legacy REST/MCP flow, dependency gate, acceptance gate, and verification rule continues to use unchanged. Each workflow status declares a `lifecycleCategory` (`todo`/`in_progress`/`verification`/`done`/`closed`) plus an optional `enterCoreStatus` override, and the transition engine keeps the two planes synchronized in one transaction.

**Data model** (migration `20261221090000_workflow_foundation`, all additive, `relationMode="prisma"` so no DB foreign keys):

- `WorkflowTemplate` — company-scoped named template; exactly one `isDefault` per company (partial unique index); monotonically increasing `revision`.
- `WorkflowStatus` — scoped by `(scopeType, scopeUuid)` where scope is either `template:<templateUuid>` or `project:<projectUuid>`; carries immutable lowercase `key`, label/color/icon, `sortOrder`, `lifecycleCategory`, `enterCoreStatus`, `isInitial`/`isTerminal`, `archivedAt`. Unique `(scopeType, scopeUuid, key)`.
- `WorkflowTransition` — directed edge `(fromStatusUuid → toStatusUuid)` in the same scope with `key` and per-edge `automationPolicy` (`inherit`/`agent_allowed`/`manual_only`/`final_completion_allowed`).
- `ProjectWorkflowConfig` — one row per project: `mode` (`inherit`/`override`), `templateUuid`, `templateRevisionAtOverride`, `automationMode` (`manual_gates`/`agent_handoff`/`full_auto`, default `manual_gates`), `automationMaxConsecutive` (default 8, clamped 1-20, never disable-able).
- `WorkflowStatusAgentBinding` — per `(projectUuid, statusUuid)` trigger-only column binding: primary/backup agent or agent-instance pins plus free-text `instructions`.
- `WorkflowAutomationCircuit` — exactly one row per task tracking `consecutiveAutomatedCount`/`pausedAt`.
- `Task.workflowStatusUuid` — weak scalar pointer into the effective workflow (nullable; lazily repaired).

**Seed and backfill.** The migration seeds one default template per existing company with deterministic md5-derived UUIDs, four statuses matching the original four-column board (`todo` initial, `in_progress`, `to_verify`, `done` terminal — there is intentionally no separate Closed column; closed tasks group in Done), four transitions (`start`, `submit`, `verify`, `reopen`), an `inherit`-mode config per existing project, and backfills every task's `workflowStatusUuid` from its core status (`open`/`assigned`→todo, `in_progress`→in_progress, `to_verify`→to_verify, `done`/`closed`→done) without ever modifying `Task.status`. Companies/projects created later are materialized lazily and idempotently by `ensureCompanyDefaultTemplate`/`ensureProjectWorkflowConfig` on first read or write.

**Effective workflow: inherit vs copy-on-first-override.** An inherit-mode project reads the live company template directly — template edits propagate to it automatically on the next read, and `WorkflowTemplate.revision` increments exactly once per successful template save. The first project-local edit (status create/update/archive/delete, transition replacement, or explicit override materialization) triggers copy-on-first-edit: template statuses and transitions are copied into project scope under their immutable keys, existing agent bindings are remapped onto the copied rows, task `workflowStatusUuid` pointers are remapped, and `templateRevisionAtOverride` records the fork point. From then on the override is fully isolated — template edits, deletions, and migrations never touch override projects, and template operations explicitly exclude override-project data from usage counting and migration.

**Status deletion/archive migration protection.** Deleting or archiving a template status that tasks still use is rejected with 409 `STATUS_IN_USE` (structured `usageCount`/`projectCount`) unless the caller supplies a migration target. The target must be lifecycle-compatible — same `lifecycleCategory` and same `enterCoreStatus` — because migration moves tasks between workflow statuses without touching `Task.status`. When supplied, the migration is applied across all affected inheriting projects in the same transaction with audited before/after activity rows; dangling bindings in inheriting projects are cleaned up even for unused removals. Override projects are never mutated. The same protection applies inside project overrides and to full-template saves that drop a status (`statusMigrations` map).

**Project reset semantics.** Resetting an override back to inheritance is an explicit destructive action: the REST route requires `confirm=true` plus a `migrationMap` from every in-use project-scoped status to an active template status in the **same lifecycle category**; a task pointing at a status with no map entry aborts the reset (`missing_status_migration`). The transaction remaps all project tasks onto template statuses, deletes every project-scoped status/transition/binding row, and returns the config to `mode=inherit` — the project's custom graph is unrecoverable afterwards.

**Directed graph validation.** Every write path (template save, project transitions replacement, copy-on-override, reset target) validates the graph: no duplicate edges, no self-loops, no dangling status references, at least one initial and at least one terminal status; status keys are immutable lowercase identifiers (`/^[a-z][a-z0-9_]{0,31}$/`).

**UI surfaces.** The workspace Settings page exposes the company template editor (`workflow-template-settings.tsx`); the Project Settings modal has a workflow tab (`project-workflow-tab.tsx`) for override editing, automation mode/budget, agent bindings, and reset; the Tasks board is a dynamic Kanban whose columns are the effective workflow statuses; the task detail surface shows workflow state, transition history, binding/instructions, and automation-circuit observability.

**Transition engine and core synchronization.** `workflow-transition.service.ts` is the single transactional write authority: it locks the project row then the task row (`SELECT ... FOR UPDATE`), lazily repairs null/dangling `workflowStatusUuid` onto the category-appropriate status, enforces the stale-source guard (`expectedWorkflowStatusUuid` mismatch → audited `stale_source` rejection), resolves the target edge — fan-out statuses require an explicit `targetStatusUuid`/`transitionUuid` so automation never picks a business path implicitly — authorizes the actor, reuses the legacy dependency gate for `in_progress` entries (force remains user/super-admin-only) and the legacy acceptance-criteria gate for `done` entries, writes the workflow pointer first and then runs the shared core-lifecycle side effects with reverse projection disabled so both planes commit atomically, and emits activity/audit events only after commit. Conversely, legacy core-status writes (REST `PATCH /api/tasks/:uuid`, MCP status tools, verify/reopen flows) reverse-project into the workflow plane inside their own transaction: if the current workflow status already belongs to the resulting lifecycle category it is left untouched; otherwise the pointer moves to the category's initial/default status, preferring targets reachable through the configured graph and auditing `workflow_compatibility_projection` when no configured path exists. Legacy four-column behavior is therefore fully preserved for clients that never adopt workflow APIs.

**Authorization boundary.** Workflow *configuration* is human UI/REST-only in v1: company-template mutation requires a human `workspaceAdmin` (agents are always rejected — no permission bit represents company-template authority), and project override/binding/reset/resume mutation requires a human project editor. MCP exposes only read/transition tools: `chorus_get_task_workflow` (`task:read` + project viewer) and `chorus_workflow_transition_task` (`task:write`), the latter authorizing either the current status's bound primary/backup logical agent or the task assignee — without ever changing task assignment. See [MCP_TOOLS.md](./MCP_TOOLS.md#chorus_workflow_transition_task).

**Trigger-only agent binding and the wake pipeline.** A column binding never reassigns the task and grants no standing authority; it only (a) receives the `workflow_status_entered` wake when a task enters the bound status and (b) authorizes the bound agent for graph-valid transitions out of that status. The notification listener dedupes entries by `entryEventKey`, skips paused automation, filters recipients by project access, and resolves instance pins to their owning logical agent (an agent entering its own bound column is woken — no self-exclusion). The primary is always notified when eligible; the backup is additionally notified only when the primary is offline (and is not the identical target), or alone when no eligible primary exists. An instance-pinned target is a hard pin — an offline pin stays notify-only and is never re-routed to another host; the backup overflow is the designed recovery. Routing never inherits Task/Feature assignee pins — only the binding's own instance pin applies.

**Automation modes and the final completion gate.** Project `automationMode` and per-edge `automationPolicy` compose: `manual_only` edges are never agent-executable; `agent_allowed` edges are always agent-executable; `inherit` edges are agent-executable in `agent_handoff`/`full_auto` but not `manual_gates`. Protected final transitions (terminal status, done/closed category, or done/closed core target) remain human-gated in `manual_gates` and `agent_handoff`; only `full_auto` allows automated final completion on `inherit`/`final_completion_allowed` edges — and even then **every required acceptance criterion must be dev-passed with non-empty evidence** (audited as `workflow_final_completion_auto` with a criteria snapshot; otherwise rejected as `acceptance_criteria_not_ready`).

**Automation circuit.** Each automated (bound workflow-agent) transition increments the task's `consecutiveAutomatedCount`; reaching the budget pauses automation for that task (`workflow_automation_paused` audit, further automated moves rejected as `automation_paused`, wake delivery suppressed). A manual human move resets the count; otherwise only the explicit editor action `POST /api/tasks/:uuid/workflow-automation/resume` clears the pause (`workflow_automation_resumed`) — agents can never self-resume. The budget is clamped to 1-20 and cannot be disabled.

Migration, rollout, rollback, and operational troubleshooting for this feature are in [deployment/custom-workflow-rollout.md](./deployment/custom-workflow-rollout.md).

---

## 8. Deployment Architecture

### 8.1 Local Development

```yaml
# docker-compose.yml
version: '3.8'

services:
  chorus:
    build:
      context: .
      dockerfile: Dockerfile
    ports:
      - "8637:8637"
    environment:
      - DATABASE_URL=postgres://chorus:chorus@db:5432/chorus
      - NEXTAUTH_URL=http://localhost:8637
      # Leave empty: the image auto-generates a random JWT secret on first start
      # and persists it to /app/data/.secret (single replica only). Set it
      # explicitly (openssl rand -base64 32) for production / multi-replica.
      - NEXTAUTH_SECRET=${NEXTAUTH_SECRET:-}
      - OIDC_ISSUER=${OIDC_ISSUER}
      - OIDC_CLIENT_ID=${OIDC_CLIENT_ID}
      - OIDC_CLIENT_SECRET=${OIDC_CLIENT_SECRET}
    depends_on:
      db:
        condition: service_healthy
    volumes:
      - ./src:/app/src
      - ./prisma:/app/prisma
      - chorus-app-data:/app/data   # persists the auto-generated JWT secret

  db:
    image: postgres:17-alpine
    environment:
      - POSTGRES_USER=chorus
      - POSTGRES_PASSWORD=chorus
      - POSTGRES_DB=chorus
    ports:
      - "5432:5432"
    volumes:
      - postgres_data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U chorus"]
      interval: 5s
      timeout: 5s
      retries: 5

volumes:
  postgres_data:
  chorus-app-data:
```

**JWT signing secret (`NEXTAUTH_SECRET`)**: signs both `user_session` and `admin_session` JWTs. The shipped compose files carry **no** default value (GitHub #559 — the previous public fallback allowed anyone to forge sessions). When the variable is empty or equals a known public placeholder, `docker-entrypoint.sh` (via `docker/ensure-secret.sh`) reuses or generates a random secret in `/app/data/.secret` (mode `0600`, never logged) before migrations run; `/app/data` must therefore be a persistent volume, and auto-generation covers a single replica only — multi-replica deployments must inject the same explicit value everywhere (the CDK stack does this from Secrets Manager). `src/instrumentation.ts` additionally logs an `error`-level `security` warning at startup if a placeholder is still in effect. Rotating the secret invalidates every session. See [DOCKER.md → JWT secret security](DOCKER.md#jwt-secret-security).

### 8.2 Production Deployment (AWS CDK)

```
┌─────────────────────────────────────────────────────────────────┐
│                    ALB (Application Load Balancer)               │
│                    HTTPS + ACM Certificate                       │
└─────────────────────────────────────────────────────────────────┘
                              │
              ┌───────────────┼───────────────┐
              ▼               ▼               ▼
       ┌──────────┐    ┌──────────┐    ┌──────────┐
       │  ECS     │    │  ECS     │    │  ECS     │
       │  Fargate │    │  Fargate │    │  Fargate │
       │  Task    │    │  Task    │    │  Task    │
       └──────────┘    └──────────┘    └──────────┘
              │               │               │
              └───────┬───────┴───────┬───────┘
                      │               │
            ┌─────────▼─────┐  ┌──────▼──────────────┐
            │  Aurora        │  │  ElastiCache         │
            │  Serverless v2 │  │  Serverless Redis 7  │
            │  (PostgreSQL)  │  │  (Pub/Sub + RBAC)    │
            └───────────────┘  └──────────────────────┘
```

**CDK Infrastructure** (`packages/chorus-cdk/`):

| Construct | File | Resources |
|-----------|------|-----------|
| Network | `network.ts` | VPC (2 AZs), public/private subnets, NAT Gateway, Security Groups |
| Database | `database.ts` | Aurora Serverless v2, Secrets Manager (DB creds + app config) |
| Cache | `cache.ts` | ElastiCache Serverless Redis 7, RBAC user + password in Secrets Manager |
| Service | `service.ts` | ECS Fargate cluster, ALB, Task Definition, ECR image build |

**Redis Authentication**: RBAC with password user (`chorus`), default user disabled. Password auto-generated and stored in Secrets Manager, injected into ECS container as `REDIS_PASSWORD` secret.

---

## 9. Security Considerations

### 9.1 API Key Security

- API Keys are stored as SHA-256 hashes
- Plaintext is only returned at creation time and cannot be recovered afterward
- Supports expiration time and manual revocation
- Records last usage time

### 9.2 Data Isolation

- All queries include `companyUuid` filtering (UUID-based multi-tenant isolation)
- Service layer enforces tenant ownership checks

### 9.3 Input Validation

- Uses Zod for request body validation
- Prevents SQL injection (Prisma parameterized queries)
- Prevents XSS (React automatic escaping)

### 9.4 Rate Limiting

- API request throttling
- Prevents brute-force API Key attacks

---

## 10. Extensibility Considerations

### 10.1 Future Features

| Feature | Description | Status |
|-----|------|------|
| Task DAG | Dependency modeling + cycle detection + visualization | Implemented |
| Session Observability | Agent Session + Checkin + Kanban integration | Implemented |
| Chorus Plugin | Claude Code plugin, automating Session lifecycle | Implemented |
| Task Auto-Scheduling Query | `chorus_get_unblocked_tasks` MCP tool | Implemented |
| Notification System | In-app notifications + SSE push + Redis Pub/Sub | **Implemented** |
| Global Search | Unified search across 6 entity types, Cmd+K UI, MCP tool | **Implemented** |
| Execution Metrics | Agent Hours, velocity statistics | To be developed (P1) |
| Git Integration | Associate commits and PRs | To be developed |
| Semantic Search | pgvector knowledge base search | To be developed |

### 10.2 Technical Reserves

- **pgvector**: PostgreSQL natively supports it, can be added seamlessly later
- **Redis**: ElastiCache Serverless for Pub/Sub event delivery; can be extended for caching or queues later

---

## Appendix

### A. Environment Variables

```bash
# Database
DATABASE_URL=postgres://chorus:chorus@localhost:5432/chorus

# NextAuth
NEXTAUTH_URL=http://localhost:8637
# JWT signing secret (user + super-admin sessions). Generate: openssl rand -base64 32
# In Docker, leave unset to auto-generate + persist to /app/data/.secret (single replica).
# Known placeholders (e.g. your-secret-key-change-in-production) are detected and rejected/warned (#559).
NEXTAUTH_SECRET=<openssl rand -base64 32>

# Super Admin (system startup config, manages Companies and global settings)
SUPER_ADMIN_EMAIL=admin@example.com
SUPER_ADMIN_PASSWORD_HASH=$2b$10$...  # bcrypt hash

# Redis (optional — falls back to in-memory EventBus when unset)
# Local dev: redis://default:chorus-redis@localhost:6379
# CDK: assembled from REDIS_HOST + REDIS_PORT + REDIS_USERNAME + REDIS_PASSWORD
REDIS_URL=redis://default:chorus-redis@localhost:6379

# Note: OIDC configuration has been moved to the database (Company table),
# each Company is independently configured
# PKCE only, no Client Secret required
```

### B. Reference Documentation

- [Next.js Documentation](https://nextjs.org/docs)
- [Prisma Documentation](https://www.prisma.io/docs)
- [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)
- [NextAuth.js Documentation](https://next-auth.js.org/)
- [shadcn/ui](https://ui.shadcn.com/)
