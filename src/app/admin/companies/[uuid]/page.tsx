"use client";

import { useEffect, useState, use } from "react";
import { useRouter } from "@/hooks/use-progress-router";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Building2,
  Users,
  Bot,
  FolderKanban,
  ArrowLeft,
  Trash2,
} from "lucide-react";
import { formatDateTime } from "@/lib/format-date";
import { InitialAdminInvitation } from "@/components/initial-admin-invitation";
import { AccountManagementPanel } from "@/components/admin/account-management/account-management";

interface CompanyDetail {
  uuid: string;
  name: string;
  emailDomains: string[];
  oidcIssuer: string | null;
  oidcClientId: string | null;
  oidcEnabled: boolean;
  localAuthEnabled: boolean;
  userCount: number;
  agentCount: number;
  projectCount: number;
  createdAt: string;
  updatedAt: string;
}

export default function CompanyDetailPage({
  params,
}: {
  params: Promise<{ uuid: string }>;
}) {
  const t = useTranslations();
  const { uuid } = use(params);
  const router = useRouter();
  const [company, setCompany] = useState<CompanyDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  // Form state — profile form is name-only (B1 fix). Authentication fields
  // (email domains, OIDC config) are edited exclusively through the
  // AuthModeCard in the account management panel, the single audited writer.
  const [name, setName] = useState("");

  useEffect(() => {
    fetchCompany();
  }, [uuid]);

  const fetchCompany = async () => {
    try {
      const response = await fetch(`/api/admin/companies/${uuid}`);
      const data = await response.json();

      if (data.success) {
        const c = data.data;
        setCompany(c);
        setName(c.name);
      } else {
        setError(data.error?.message || t("admin.companyNotFound"));
      }
    } catch {
      setError(t("admin.failedToLoad"));
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setSuccess("");
    setSaving(true);

    try {
      // Name-only payload (B1 fix): the profile endpoint rejects every
      // authentication field, so a stale save can never re-enable a disabled
      // login method. Auth mode / email domains are edited via the auth-mode
      // surface (AuthModeCard), the single audited writer.
      const response = await fetch(`/api/admin/companies/${uuid}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
        }),
      });

      const data = await response.json();

      if (!data.success) {
        setError(data.error?.message || t("admin.failedToUpdate"));
        return;
      }

      setSuccess(t("admin.companyUpdated"));
      fetchCompany();
    } catch {
      setError(t("admin.networkError"));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (
      !confirm(
        t("admin.deleteCompanyConfirmFull", { name: company?.name || "" })
      )
    ) {
      return;
    }

    try {
      const response = await fetch(`/api/admin/companies/${uuid}`, {
        method: "DELETE",
      });

      if (response.ok) {
        router.push("/admin/companies");
      } else {
        const data = await response.json();
        setError(data.error?.message || t("admin.failedToDelete"));
      }
    } catch {
      setError(t("admin.networkError"));
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-full items-center justify-center bg-background">
        <div className="text-muted-foreground">{t("common.loading")}</div>
      </div>
    );
  }

  if (!company) {
    return (
      <div className="min-h-full bg-background px-8 py-6">
        <div className="mb-6">
          <Link href="/admin/companies">
            <Button variant="ghost" size="sm">
              <ArrowLeft className="mr-2 h-4 w-4" />
              {t("admin.backToCompanies")}
            </Button>
          </Link>
        </div>
        <div className="rounded-lg bg-destructive/10 p-4 text-sm text-destructive">
          {error || t("admin.companyNotFound")}
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-full bg-background px-8 py-6">
      {/* Back Link */}
      <div className="mb-6">
        <Link href="/admin/companies">
          <Button variant="ghost" size="sm">
            <ArrowLeft className="mr-2 h-4 w-4" />
            {t("admin.backToCompanies")}
          </Button>
        </Link>
      </div>

      {/* Header */}
      <div className="mb-6 flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-foreground">
            {company.name}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("admin.createdOn", { date: formatDateTime(company.createdAt) })}
          </p>
        </div>
        <Button variant="destructive" onClick={handleDelete}>
          <Trash2 className="mr-2 h-4 w-4" />
          {t("admin.deleteCompany")}
        </Button>
      </div>

      {/* Stats Cards */}
      <div className="mb-6 grid gap-4 md:grid-cols-3">
        <Card>
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardTitle className="text-sm font-medium text-muted-foreground">
                {t("admin.tableUsers")}
              </CardTitle>
              <Users className="h-4 w-4 text-muted-foreground" />
            </div>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-semibold">{company.userCount}</div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardTitle className="text-sm font-medium text-muted-foreground">
                {t("admin.tableAgents")}
              </CardTitle>
              <Bot className="h-4 w-4 text-muted-foreground" />
            </div>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-semibold">{company.agentCount}</div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardTitle className="text-sm font-medium text-muted-foreground">
                {t("admin.projects")}
              </CardTitle>
              <FolderKanban className="h-4 w-4 text-muted-foreground" />
            </div>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-semibold">{company.projectCount}</div>
          </CardContent>
        </Card>
      </div>

      {company.localAuthEnabled && <InitialAdminInvitation key={uuid} companyUuid={uuid} />}

      {/* Unified account management (users / agents / API keys) */}
      {/* Quản lý tài khoản hợp nhất (người dùng / agent / API-key) */}
      <AccountManagementPanel companyUuid={uuid} />

      {/* Form */}
      <form onSubmit={handleSubmit} className="space-y-6">
        {/* Basic Information */}
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <Building2 className="h-4 w-4" />
              <CardTitle className="text-sm font-medium">
                {t("admin.basicInfo")}
              </CardTitle>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="name">{t("admin.companyName")}</Label>
              <Input
                id="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                disabled={saving}
              />
            </div>
          </CardContent>
        </Card>

        {/* Messages */}
        {error && (
          <div className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive">
            {error}
          </div>
        )}
        {success && (
          <div className="rounded-lg bg-green-50 p-3 text-sm text-green-600">
            {success}
          </div>
        )}

        {/* Action Bar */}
        <div className="flex items-center gap-3">
          <Button type="submit" disabled={saving}>
            {saving ? t("common.saving") : t("admin.saveChanges")}
          </Button>
          <Link href="/admin/companies">
            <Button type="button" variant="outline" disabled={saving}>
              {t("common.cancel")}
            </Button>
          </Link>
        </div>
      </form>
    </div>
  );
}
