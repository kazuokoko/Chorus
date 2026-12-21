"use client";

/**
 * Root of the Superadmin unified account-management panel.
 *_root của bảng quản lý tài khoản hợp nhất Superadmin.
 * Composes the authentication-mode card (independent local/OIDC toggles) and
 * the three tabs: Users, Agents and API keys. Each tab talks only to the
 * already-implemented Superadmin admin APIs.
 * Kết hợp thẻ chế độ xác thực (công tắc local/OIDC độc lập) và ba tab: Người
 * dùng, Agent và API-key. Mỗi tab chỉ giao tiếp với các API quản trị Superadmin
 * đã được triển khai.
 */
import { useTranslations } from "next-intl";
import { AuthModeCard } from "./auth-mode-card";
import { UsersTab } from "./users-tab";
import { AgentsTab } from "./agents-tab";
import { ApiKeysTab } from "./api-keys-tab";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

/** Props for AccountManagementPanel. / Thuộc tính của AccountManagementPanel. */
export interface AccountManagementPanelProps {
  /** Company UUID from the route. / UUID công ty từ route. */
  companyUuid: string;
}

/**
 * Render the account-management panel: auth mode card + tabbed sections.
 * Hiển thị bảng quản lý tài khoản: thẻ chế độ xác thực + các phần theo tab.
 * @param props - Panel props carrying the company UUID. / Thuộc tính mang UUID công ty.
 * @returns The panel element tree. / Cây phần tử của bảng.
 */
export function AccountManagementPanel({ companyUuid }: AccountManagementPanelProps) {
  const t = useTranslations("admin.accountManagement");

  return (
    <section className="space-y-6" data-testid="account-management-panel">
      <AuthModeCard companyUuid={companyUuid} />
      <Tabs defaultValue="users">
        <TabsList>
          <TabsTrigger value="users" data-testid="tab-users">
            {t("tabs.users")}
          </TabsTrigger>
          <TabsTrigger value="agents" data-testid="tab-agents">
            {t("tabs.agents")}
          </TabsTrigger>
          <TabsTrigger value="api-keys" data-testid="tab-api-keys">
            {t("tabs.apiKeys")}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="users">
          <UsersTab companyUuid={companyUuid} />
        </TabsContent>
        <TabsContent value="agents">
          <AgentsTab companyUuid={companyUuid} />
        </TabsContent>
        <TabsContent value="api-keys">
          <ApiKeysTab companyUuid={companyUuid} />
        </TabsContent>
      </Tabs>
    </section>
  );
}