-- E2E seed for Pixel Workspace integration verification (isolated PGlite DB, port 5435)
-- Idempotent: clear prior seed rows first
DELETE FROM "SessionTaskCheckin";
DELETE FROM "AgentSession";
DELETE FROM "Task";
DELETE FROM "Project";
DELETE FROM "Agent";
DELETE FROM "User";
DELETE FROM "Company";
-- Company: localAuthEnabled=false, oidcEnabled=false (defaults)
INSERT INTO "Company" (uuid, name, "updatedAt")
VALUES ('c0000000-0000-0000-0000-000000000001', 'E2E Pixel Co', now());

-- User: authType 'oidc', active → legacy JWT path (no authType/sessionVersion claims)
INSERT INTO "User" (uuid, "companyUuid", "oidcSub", email, name, "createdAt")
VALUES ('e0000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000001',
        'e2e-sub-1', 'e2e@example.com', 'E2E Tester', now());

-- Agents
INSERT INTO "Agent" (uuid, "companyUuid", name, "createdAt") VALUES
 ('a0000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000001', 'Pixel-Agent-Alpha', now()),
 ('a0000000-0000-0000-0000-000000000002', 'c0000000-0000-0000-0000-000000000001', 'Pixel-Agent-Beta',  now()),
 ('a0000000-0000-0000-0000-000000000003', 'c0000000-0000-0000-0000-000000000001', 'Pixel-Agent-Gamma', now());

-- Project A: workers present (session-based + sessionless). Project B: empty
-- (must be omitted from the grid). Project C: second populated project with a
-- sessionless worker (review blocker B1-e2e: the global grid must show ≥2
-- populated tiles so multi-project rendering is actually exercised).
INSERT INTO "Project" (uuid, "companyUuid", name, description, "updatedAt") VALUES
 ('b0000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000001', 'E2E Alpha Project', 'Workers present', now()),
 ('b0000000-0000-0000-0000-000000000002', 'c0000000-0000-0000-0000-000000000001', 'E2E Empty Project', 'No workers — must be omitted', now()),
 ('b0000000-0000-0000-0000-000000000003', 'c0000000-0000-0000-0000-000000000001', 'E2E Gamma Project', 'Second populated project', now());

-- Tasks in Project A
INSERT INTO "Task" (uuid, "companyUuid", "projectUuid", title, status, "assigneeType", "assigneeUuid", "createdByUuid", "createdAt", "updatedAt") VALUES
 -- task checked in by an active session (session-based worker)
 ('d0000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000000001', 'Session worker task', 'in_progress', 'agent', 'a0000000-0000-0000-0000-000000000001',  'e0000000-0000-0000-0000-000000000001', now(), now()),
 -- sessionless in-progress task (agent assignee, no session checkin) → sessionless worker
 ('d0000000-0000-0000-0000-000000000002', 'c0000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000000001', 'Sessionless worker task', 'in_progress', 'agent', 'a0000000-0000-0000-0000-000000000002',  'e0000000-0000-0000-0000-000000000001', now(), now()),
 -- task for poll start/stop test (open now; flip to in_progress during e2e)
 ('d0000000-0000-0000-0000-000000000003', 'c0000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000000001', 'Poll toggle task', 'open', NULL, NULL,  'e0000000-0000-0000-0000-000000000001', now(), now());

-- Tasks in Project C: sessionless Gamma worker so the global grid renders a
-- second populated tile (Project B stays empty and must be omitted).
INSERT INTO "Task" (uuid, "companyUuid", "projectUuid", title, status, "assigneeType", "assigneeUuid", "createdByUuid", "createdAt", "updatedAt") VALUES
 ('d0000000-0000-0000-0000-000000000004', 'c0000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000000003', 'Gamma project task', 'in_progress', 'agent', 'a0000000-0000-0000-0000-000000000003', 'e0000000-0000-0000-0000-000000000001', now(), now());

-- Active session for Agent Alpha, fresh lastActiveAt
INSERT INTO "AgentSession" (uuid, "companyUuid", "agentUuid", name, status, "lastActiveAt", "createdAt", "updatedAt")
VALUES ('f0000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000001',
        'a0000000-0000-0000-0000-000000000001', 'e2e-session-alpha', 'active', now(), now(), now());

-- Checkin: session → task 1, not checked out
INSERT INTO "SessionTaskCheckin" ("sessionUuid", "taskUuid", "checkinAt")
VALUES ('f0000000-0000-0000-0000-000000000001', 'd0000000-0000-0000-0000-000000000001', now());