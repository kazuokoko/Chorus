import { requireProjectPageAccess } from "../access-guard";
import { ProjectWorkspaceView } from "./project-workspace-view";

interface PageProps {
  params: Promise<{ uuid: string }>;
}

/**
 * Pixel Workspace full page (server component).
 *
 * Sits under the existing project access layout — `requireProjectPageAccess`
 * enforces the same auth + project-membership gating as every other
 * /projects/[uuid]/** page. Renders the client view that polls active workers
 * and drives the pixel canvas.
 */
export default async function ProjectWorkspacePage({ params }: PageProps) {
  const { uuid: projectUuid } = await params;
  const { project } = await requireProjectPageAccess(projectUuid);

  return (
    <ProjectWorkspaceView projectUuid={projectUuid} projectName={project.name} />
  );
}