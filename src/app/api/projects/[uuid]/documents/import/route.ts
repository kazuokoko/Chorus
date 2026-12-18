// POST /api/projects/[uuid]/documents/import — import an external document
// (paste text/Markdown or upload .md/.txt) into a project-local Document with
// source metadata + SHA-256 content hash + initial DocumentVersion snapshot.

import { NextRequest } from "next/server";
import { withErrorHandler } from "@/lib/api-handler";
import { success, errors } from "@/lib/api-response";
import { getAuthContext, checkAgentPermission } from "@/lib/auth";
import { requireProjectAccess } from "@/services/project-access.service";
import { EXTERNAL_IMPORT_MAX_BYTES, importExternalDocument } from "@/services/document.service";

const ALLOWED_UPLOAD_MIME_TYPES = new Set(["text/markdown", "text/plain", "text/x-markdown"]);

type RouteContext = { params: Promise<{ uuid: string }> };

export const POST = withErrorHandler<{ uuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    if (!auth) return errors.unauthorized();
    const denied = checkAgentPermission(auth, "document:write");
    if (denied) return denied;

    const { uuid: projectUuid } = await context.params;
    await requireProjectAccess(auth, projectUuid, "editor");

    const contentType = request.headers.get("content-type") ?? "";
    let title = "";
    let type: string | undefined;
    let content = "";
    let sourceType: "external_paste" | "external_upload" = "external_paste";
    let sourceMetadata: {
      name?: string | null;
      url?: string | null;
      originalFileName?: string | null;
      importNote?: string | null;
    } = {};

    if (contentType.includes("multipart/form-data")) {
      const form = await request.formData();
      title = String(form.get("title") ?? "").trim();
      const rawType = form.get("type");
      if (typeof rawType === "string" && rawType.trim()) type = rawType.trim();
      const name = form.get("sourceName");
      const url = form.get("sourceUrl");
      const note = form.get("importNote");
      sourceMetadata = {
        name: typeof name === "string" && name.trim() ? name.trim() : null,
        url: typeof url === "string" && url.trim() ? url.trim() : null,
        importNote: typeof note === "string" && note.trim() ? note.trim() : null,
      };
      const file = form.get("file");
      if (file && typeof file === "object" && "text" in file && typeof (file as Blob).text === "function") {
        const blob = file as File;
        const originalFileName = blob.name || "document.md";
        if (!/\.(md|txt)$/i.test(originalFileName)) {
          return errors.validationError({ file: "Only .md and .txt files are supported" });
        }
        const mimeType = (blob.type || "").split(";")[0].trim().toLowerCase();
        if (mimeType && !ALLOWED_UPLOAD_MIME_TYPES.has(mimeType)) {
          return errors.validationError({ file: "Only Markdown or plain text files are supported" });
        }
        if (blob.size > EXTERNAL_IMPORT_MAX_BYTES) {
          return errors.validationError({ file: "File exceeds the maximum import size" });
        }
        content = await blob.text();
        sourceType = "external_upload";
        sourceMetadata.originalFileName = originalFileName;
      } else {
        const rawContent = form.get("content");
        content = typeof rawContent === "string" ? rawContent : "";
        sourceType = "external_paste";
      }
    } else {
      const body = (await request.json().catch(() => null)) as {
        title?: string;
        type?: string;
        content?: string;
        sourceType?: string;
        sourceName?: string;
        sourceUrl?: string;
        sourceFileName?: string;
        importNote?: string;
      } | null;
      if (!body) return errors.badRequest("Invalid JSON body");
      title = body.title?.trim() ?? "";
      if (body.type?.trim()) type = body.type.trim();
      content = typeof body.content === "string" ? body.content : "";
      sourceType = body.sourceType === "external_upload" ? "external_upload" : "external_paste";
      sourceMetadata = {
        name: body.sourceName?.trim() || null,
        url: body.sourceUrl?.trim() || null,
        originalFileName: body.sourceFileName?.trim() || null,
        importNote: body.importNote?.trim() || null,
      };
    }

    if (!title) return errors.validationError({ title: "Title is required" });
    if (typeof content !== "string") return errors.validationError({ content: "Content is required" });

    const document = await importExternalDocument({
      companyUuid: auth.companyUuid,
      projectUuid,
      title,
      type,
      content,
      sourceType,
      sourceMetadata,
      importedBy: auth.actorUuid,
      importedByType: auth.type,
    });
    return success(document);
  }
);
