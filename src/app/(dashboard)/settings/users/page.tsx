"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";

// Legacy workspace account-management surface. All mutations are retired
// server-side (standard 403) and account authority is Superadmin-only, so
// this page is intentionally a deprecated informational placeholder: it
// fetches no data and exposes no mutation controls.
export default function WorkspaceUsersPage() {
  const t = useTranslations("workspaceUsers");
  return (
    <div className="space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-semibold text-foreground">{t("title")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t("deprecatedDescription")}</p>
      </div>
      <Card>
        <CardContent className="space-y-4 pt-6">
          <p className="text-base font-medium text-foreground" role="status">{t("deprecatedTitle")}</p>
          <p className="text-sm text-muted-foreground">{t("deprecatedNotice")}</p>
          <Button asChild variant="outline"><Link href="/settings">{t("backToSettings")}</Link></Button>
        </CardContent>
      </Card>
    </div>
  );
}