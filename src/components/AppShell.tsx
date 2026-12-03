"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { Logo } from "@/components/Logo";
import {
  IconDashboard,
  IconBox,
  IconPlus,
  IconScan,
  IconChart,
  IconClipboard,
  IconLogout,
  IconSettings,
} from "@/components/icons";
import { ProfileModal } from "@/components/ProfileModal";
import type { SessionUser } from "@/lib/auth";

const NAV = [
  { href: "/", label: "Dashboard", icon: IconDashboard, exact: true },
  { href: "/inventario", label: "Inventario", icon: IconBox },
  { href: "/giacenza", label: "Consumi", icon: IconClipboard },
  { href: "/statistiche", label: "Controllo gestione", icon: IconChart },
  { href: "/aggiungi", label: "Aggiungi", icon: IconPlus },
  { href: "/scansiona", label: "Scansiona bolla", icon: IconScan },
];

const MOBILE = [
  { href: "/", label: "Home", icon: IconDashboard, exact: true },
  { href: "/inventario", label: "Inventario", icon: IconBox },
  { href: "/giacenza", label: "Consumi", icon: IconClipboard },
  { href: "/scansiona", label: "Scansiona", icon: IconScan },
  { href: "/aggiungi", label: "Aggiungi", icon: IconPlus },
];

function initials(name: string) {
  return name
    .split(" ")
    .map((p) => p[0])
    .filter(Boolean)
    .slice(0, 2)
    .join("")
    .toUpperCase();
}

export function AppShell({
  user,
  children,
}: {
  user: SessionUser;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [loggingOut, setLoggingOut] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [me, setMe] = useState<SessionUser>(user);

  const isActive = (href: string, exact?: boolean) =>
    exact ? pathname === href : pathname === href || pathname.startsWith(href + "/");

  async function logout() {
    setLoggingOut(true);
    await fetch("/api/auth/logout", { method: "POST" });
    router.replace("/login");
    router.refresh();
  }

  return (
    <div className="min-h-screen bg-[#f5f6f8] text-ink">
      {/* Sidebar desktop */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 flex-col border-r border-line bg-white px-4 py-5 lg:flex">
        <div className="-mx-4 -mt-5 border-b border-line bg-gradient-to-r from-brand/40 via-brand/10 to-white px-6 pb-4 pt-5">
          <Logo size={46} />
        </div>

        <p className="mt-7 px-3 text-[11px] font-semibold tracking-wide text-muted2">
          MAGAZZINO
        </p>
        <nav className="mt-2 flex flex-col gap-1">
          {NAV.map((item) => {
            const active = isActive(item.href, item.exact);
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition ${
                  active
                    ? "bg-ink text-brand shadow-sm"
                    : "text-slate hover:bg-brand/20 hover:text-ink"
                }`}
              >
                <Icon width={19} height={19} />
                {item.label}
              </Link>
            );
          })}
        </nav>

        {me.role === "ADMIN" && (
          <>
            <p className="mt-6 px-3 text-[11px] font-semibold tracking-wide text-muted2">
              AMMINISTRAZIONE
            </p>
            <nav className="mt-2 flex flex-col gap-1">
              <Link
                href="/impostazioni"
                className={`flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition ${
                  isActive("/impostazioni") ? "bg-ink text-brand shadow-sm" : "text-slate hover:bg-brand/20 hover:text-ink"
                }`}
              >
                <IconSettings width={19} height={19} />
                Impostazioni
              </Link>
            </nav>
          </>
        )}

        <div className="mt-auto flex items-center gap-3 rounded-2xl border border-line bg-gradient-to-r from-brand/25 to-white p-3">
          <button
            onClick={() => setProfileOpen(true)}
            title="Modifica profilo"
            className="flex min-w-0 flex-1 items-center gap-3 rounded-lg text-left transition hover:opacity-80"
          >
            <div className="grid size-9 shrink-0 place-items-center rounded-xl bg-ink text-[13px] font-bold text-brand">
              {initials(me.name)}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] font-semibold">{me.name}</p>
              <p className="text-[11px] font-medium text-muted2">{me.role}</p>
            </div>
          </button>
          <button
            onClick={logout}
            disabled={loggingOut}
            title="Esci"
            className="grid size-8 shrink-0 place-items-center rounded-lg text-muted transition hover:bg-line2 hover:text-danger"
          >
            <IconLogout width={18} height={18} />
          </button>
        </div>
      </aside>

      {/* Header mobile */}
      <header className="sticky top-0 z-20 flex items-center justify-between border-b border-line bg-gradient-to-r from-brand/30 via-white/95 to-white/95 px-4 py-3 backdrop-blur lg:hidden">
        <Logo size={36} />
        <div className="flex items-center gap-2">
          {me.role === "ADMIN" && (
            <Link
              href="/impostazioni"
              title="Impostazioni"
              className="grid size-8 place-items-center rounded-full text-muted transition hover:bg-line2 hover:text-ink"
            >
              <IconSettings width={19} height={19} />
            </Link>
          )}
          <button
            onClick={() => setProfileOpen(true)}
            title="Modifica profilo"
            className="grid size-8 place-items-center rounded-lg bg-ink text-[12px] font-bold text-brand"
          >
            {initials(me.name)}
          </button>
        </div>
      </header>

      {/* Contenuto */}
      <main className="lg:pl-64">
        <div
          className={`mx-auto px-4 pb-28 pt-5 sm:px-6 lg:pb-12 lg:pt-8 ${
            pathname.startsWith("/inventario")
              ? "max-w-[1800px] lg:px-5"
              : "max-w-6xl lg:px-10"
          }`}
        >
          {children}
        </div>
      </main>

      {/* Bottom nav mobile */}
      <nav className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-6 border-t border-line bg-white/95 backdrop-blur lg:hidden">
        {MOBILE.map((item) => {
          const active = isActive(item.href, item.exact);
          const Icon = item.icon;
          return (
            <Link
              key={item.href}
              href={item.href}
              className={`flex flex-col items-center gap-1 py-2 text-[10px] font-medium ${
                active ? "text-ink" : "text-muted2"
              }`}
            >
              <span className={`grid h-7 w-10 place-items-center rounded-lg transition ${active ? "bg-ink text-brand" : ""}`}>
                <Icon width={19} height={19} />
              </span>
              {item.label}
            </Link>
          );
        })}
        <button
          onClick={logout}
          disabled={loggingOut}
          className="flex flex-col items-center gap-1 py-2 text-[10px] font-medium text-muted2"
        >
          <span className="grid h-7 w-10 place-items-center">
            <IconLogout width={19} height={19} />
          </span>
          Esci
        </button>
      </nav>

      {profileOpen && (
        <ProfileModal
          user={me}
          onClose={() => setProfileOpen(false)}
          onSaved={(u) => {
            setMe((prev) => ({ ...prev, name: u.name, role: u.role }));
            router.refresh();
          }}
        />
      )}
    </div>
  );
}
