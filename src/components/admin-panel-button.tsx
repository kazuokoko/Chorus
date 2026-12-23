"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Shield } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useRouter } from "@/hooks/use-progress-router";
import { hasAdminSession } from "@/lib/admin-session";

/** Opens the super-admin panel, asking for its password when no admin session is active. */
export function AdminPanelButton({ email, mobile = false }: { email: string; mobile?: boolean }) {
  const t = useTranslations();
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  const open = async () => {
    setBusy(true);
    const active = await hasAdminSession().catch(() => false);
    router.push(active ? "/admin" : `/login/admin?email=${encodeURIComponent(email)}`);
    setBusy(false);
  };

  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={open}
      disabled={busy}
      className={`w-full justify-start gap-2.5 text-muted-foreground hover:text-foreground ${mobile ? "h-10 text-[15px]" : "text-[13px]"}`}
    >
      <Shield className={mobile ? "h-5 w-5" : "h-4 w-4"} />
      {t("admin.openPanel")}
    </Button>
  );
}
