"use client";

/**
 * Auth-mode card: independent local/OIDC toggles plus OIDC connection config.
 * Thẻ chế độ xác thực: công tắc local/OIDC độc lập kèm cấu hình kết nối OIDC.
 * Each toggle commits its own PATCH ({localAuthEnabled} or {oidcEnabled}) so
 * the two modes stay independent; OIDC issuer/client ID are saved together
 * through PATCH {oidcIssuer, oidcClientId}. Enabling OIDC without issuer and
 * client ID is rejected by the server with 400, surfaced inline.
 * Mỗi công tắc tự PATCH riêng ({localAuthEnabled} hoặc {oidcEnabled}) để hai
 * chế độ độc lập; issuer/client ID của OIDC được lưu chung qua PATCH
 * {oidcIssuer, oidcClientId}. Bật OIDC khi thiếu issuer/clientId sẽ bị server
 * trả 400, hiển thị ngay trong thẻ.
 */
import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { apiGet, apiPatch, AdminApiError } from "./api";
import type { CompanyAuthModeSnapshot } from "./types";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

/** Props for AuthModeCard. / Thuộc tính của AuthModeCard. */
export interface AuthModeCardProps {
  /** Company UUID from the route. / UUID công ty từ route. */
  companyUuid: string;
}

/**
 * Load and edit the company auth-mode configuration.
 * Tải và chỉnh sửa cấu hình chế độ xác thực của công ty.
 */
export function AuthModeCard({ companyUuid }: AuthModeCardProps) {
  const t = useTranslations("admin.accountManagement");
  const [snapshot, setSnapshot] = useState<CompanyAuthModeSnapshot | null>(null);
  const [issuer, setIssuer] = useState("");
  const [clientId, setClientId] = useState("");
  const [emailDomains, setEmailDomains] = useState("");
  const [loading, setLoading] = useState(true);
  const [savingField, setSavingField] = useState<string | null>(null);
  const [savingConfig, setSavingConfig] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Fetch the current auth-mode snapshot on mount.
  // Tải snapshot chế độ xác thực hiện tại khi mount.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    apiGet<CompanyAuthModeSnapshot>(`/api/admin/companies/${encodeURIComponent(companyUuid)}/auth-mode`)
      .then((data) => {
        if (cancelled) return;
        setSnapshot(data);
        setIssuer(data.oidcIssuer ?? "");
        setClientId(data.oidcClientId ?? "");
        setEmailDomains(data.emailDomains.join(", "));
        setError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof AdminApiError ? err.message : t("errors.network"));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [companyUuid, t]);

  /**
   * PATCH a single auth-mode field and refresh the snapshot.
   * PATCH riêng một trường chế độ xác thực và làm mới snapshot.
   */
  const patchField = useCallback(
    async (field: "localAuthEnabled" | "oidcEnabled", value: boolean) => {
      if (!snapshot) return;
      setSavingField(field);
      setError(null);
      setSuccess(null);
      try {
        const updated = await apiPatch<CompanyAuthModeSnapshot>(
          `/api/admin/companies/${encodeURIComponent(companyUuid)}/auth-mode`,
          { [field]: value },
        );
        setSnapshot(updated);
        setSuccess(t("authMode.saved"));
      } catch (err) {
        setError(err instanceof AdminApiError ? err.message : t("errors.network"));
      } finally {
        setSavingField(null);
      }
    },
    [companyUuid, snapshot, t],
  );

  /** Save the OIDC issuer/client ID pair (empty values clear the fields). / Lưu cặp issuer/clientId OIDC (giá trị rỗng sẽ xóa trường). */
  const saveConfig = useCallback(async () => {
    setSavingConfig(true);
    setError(null);
    setSuccess(null);
    try {
      const updated = await apiPatch<CompanyAuthModeSnapshot>(
        `/api/admin/companies/${encodeURIComponent(companyUuid)}/auth-mode`,
        { oidcIssuer: issuer.trim() || null, oidcClientId: clientId.trim() || null },
      );
      setSnapshot(updated);
      setIssuer(updated.oidcIssuer ?? "");
      setClientId(updated.oidcClientId ?? "");
      setSuccess(t("authMode.saved"));
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : t("errors.network"));
    } finally {
      setSavingConfig(false);
    }
  }, [clientId, companyUuid, issuer, t]);

  /**
   * Save the email-domain allowlist through the auth-mode writer (B1 fix).
   * Lưu danh sách tên miền email qua write duy nhất của auth-mode (B1 fix).
   * Empty input clears the list; the server validates/trims/lowercases each
   * entry. This replaces the removed profile-form domains field so domains
   * stay editable in every auth mode including mixed mode.
   */
  const saveEmailDomains = useCallback(async () => {
    const domains = emailDomains
      .split(",")
      .map((d) => d.trim())
      .filter((d) => d.length > 0);
    setSavingConfig(true);
    setError(null);
    setSuccess(null);
    try {
      const updated = await apiPatch<CompanyAuthModeSnapshot>(
        `/api/admin/companies/${encodeURIComponent(companyUuid)}/auth-mode`,
        { emailDomains: domains },
      );
      setSnapshot(updated);
      setEmailDomains(updated.emailDomains.join(", "));
      setSuccess(t("authMode.saved"));
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : t("errors.network"));
    } finally {
      setSavingConfig(false);
    }
  }, [companyUuid, emailDomains, t]);

  if (loading) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>{t("authMode.title")}</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">{t("common.loading")}</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("authMode.title")}</CardTitle>
        <CardDescription>{t("authMode.description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div className="space-y-1">
            <Label htmlFor="auth-local-switch">{t("authMode.localLabel")}</Label>
            <p className="text-sm text-muted-foreground">{t("authMode.localHint")}</p>
          </div>
          <Switch
            id="auth-local-switch"
            checked={snapshot?.localAuthEnabled ?? false}
            disabled={savingField !== null}
            onCheckedChange={(value) => void patchField("localAuthEnabled", value)}
          />
        </div>
        <div className="flex items-center justify-between gap-4">
          <div className="space-y-1">
            <Label htmlFor="auth-oidc-switch">{t("authMode.oidcLabel")}</Label>
            <p className="text-sm text-muted-foreground">{t("authMode.oidcHint")}</p>
          </div>
          <Switch
            id="auth-oidc-switch"
            checked={snapshot?.oidcEnabled ?? false}
            disabled={savingField !== null}
            onCheckedChange={(value) => void patchField("oidcEnabled", value)}
          />
        </div>
        {/* Email domains — single auth-mode writer for every mode (B1 fix). / Tên miền email — write duy nhất cho mọi chế độ xác thực (B1 fix). */}
        <div className="space-y-1">
          <Label htmlFor="auth-email-domains">{t("authMode.domainsLabel")}</Label>
          <Input
            id="auth-email-domains"
            value={emailDomains}
            onChange={(event) => setEmailDomains(event.target.value)}
            placeholder={t("authMode.domainsPlaceholder")}
          />
          <p className="text-xs text-muted-foreground">{t("authMode.domainsHint")}</p>
          <Button type="button" variant="outline" disabled={savingConfig} onClick={() => void saveEmailDomains()}>
            {savingConfig ? t("common.saving") : t("authMode.saveDomains")}
          </Button>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="auth-oidc-issuer">{t("authMode.issuerLabel")}</Label>
            <Input
              id="auth-oidc-issuer"
              value={issuer}
              onChange={(event) => setIssuer(event.target.value)}
              placeholder={t("authMode.issuerPlaceholder")}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="auth-oidc-client-id">{t("authMode.clientIdLabel")}</Label>
            <Input
              id="auth-oidc-client-id"
              value={clientId}
              onChange={(event) => setClientId(event.target.value)}
            />
          </div>
        </div>
        <Button type="button" variant="outline" disabled={savingConfig} onClick={() => void saveConfig()}>
          {savingConfig ? t("common.saving") : t("authMode.saveConfig")}
        </Button>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {success && <p role="status" className="text-sm text-emerald-600 dark:text-emerald-400">{success}</p>}
      </CardContent>
    </Card>
  );
}