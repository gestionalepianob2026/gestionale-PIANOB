"use client";

import Form from "next/form";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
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
  IconSearch,
  IconBell,
  IconHome,
  IconUser,
  IconClose,
  IconChevron,
} from "@/components/icons";
import { ui } from "@/components/ui";
import { ProfileModal } from "@/components/ProfileModal";
import type { SessionUser } from "@/lib/auth";

type Voce = {
  href: string;
  label: string;
  icon: (p: React.SVGProps<SVGSVGElement>) => React.ReactElement;
  exact?: boolean;
  badge?: boolean;
};

const VOCI: Voce[] = [
  { href: "/", label: "Dashboard", icon: IconDashboard, exact: true },
  { href: "/inventario", label: "Inventario", icon: IconBox },
  { href: "/giacenza", label: "Consumi", icon: IconClipboard },
  { href: "/statistiche", label: "Controllo gestione", icon: IconChart },
  { href: "/aggiungi", label: "Aggiungi", icon: IconPlus },
  { href: "/scansiona", label: "Scansiona bolla", icon: IconScan },
];

// Larghezza del contenuto pagina per pagina, come nel progetto grafico.
const LARGHEZZE: Record<string, string> = {
  "/": "max-w-[1080px]",
  "/inventario": "max-w-[1600px]",
  "/giacenza": "max-w-[1360px]",
  "/statistiche": "max-w-[1360px]",
  "/aggiungi": "max-w-[1080px]",
  "/scansiona": "max-w-[980px]",
  "/impostazioni": "max-w-[1100px]",
};

const MOBILE: Voce[] = [
  { href: "/", label: "Home", icon: IconHome, exact: true },
  { href: "/inventario", label: "Inventario", icon: IconBox, badge: true },
  { href: "/giacenza", label: "Consumi", icon: IconClipboard },
  { href: "/statistiche", label: "Gestione", icon: IconChart },
];

const AZIONI_RAPIDE = [
  { href: "/scansiona", label: "Scansiona bolla", sotto: "Foto, PDF o Excel", icon: IconScan },
  { href: "/giacenza", label: "Registra consumi", sotto: "Scarica i prodotti usati", icon: IconClipboard },
  { href: "/aggiungi", label: "Aggiungi articolo", sotto: "Inserimento manuale", icon: IconPlus },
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

function fmtBadge(n: number) {
  return n > 99 ? "99+" : String(n);
}

const voceFoglio =
  "flex min-h-[54px] w-full items-center gap-3.5 border-t border-line2 px-5 text-left text-[16px] font-medium active:bg-fondo";

export function AppShell({
  user,
  sottoScorta = 0,
  children,
}: {
  user: SessionUser;
  sottoScorta?: number;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [loggingOut, setLoggingOut] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [foglio, setFoglio] = useState<null | "azioni" | "altro">(null);
  const [me, setMe] = useState<SessionUser>(user);
  const [cercaAperta, setCercaAperta] = useState(false);
  const [menuProfilo, setMenuProfilo] = useState(false);
  const cercaRef = useRef<HTMLInputElement>(null);

  const isActive = (href: string, exact?: boolean) =>
    exact ? pathname === href : pathname === href || pathname.startsWith(href + "/");

  // chiude fogli, ricerca e menu quando si cambia pagina
  const [ultimaPagina, setUltimaPagina] = useState(pathname);
  if (ultimaPagina !== pathname) {
    setUltimaPagina(pathname);
    setFoglio(null);
    setCercaAperta(false);
    setMenuProfilo(false);
  }

  // "/" apre la ricerca, Esc chiude ricerca e menu
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setCercaAperta(false);
        setMenuProfilo(false);
        return;
      }
      const t = e.target as HTMLElement | null;
      if (e.key !== "/" || !t || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName) || t.isContentEditable) return;
      e.preventDefault();
      setCercaAperta(true);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Nell'app installata non c'è il tasto "ricarica": tornandoci dopo qualche
  // minuto si rileggono i dati (non con una scheda aperta, per non disturbarla).
  useEffect(() => {
    let via = 0;
    function onVisibile() {
      if (document.visibilityState === "hidden") via = Date.now();
      else if (via && Date.now() - via > 2 * 60_000 && !document.querySelector("[role=dialog]")) router.refresh();
    }
    document.addEventListener("visibilitychange", onVisibile);
    return () => document.removeEventListener("visibilitychange", onVisibile);
  }, [router]);

  // con un foglio aperto la pagina sotto resta ferma
  useEffect(() => {
    if (!foglio) return;
    const prima = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prima;
    };
  }, [foglio]);

  async function logout() {
    setLoggingOut(true);
    await fetch("/api/auth/logout", { method: "POST" });
    router.replace("/login");
    router.refresh();
  }

  const icCls = "relative grid size-11 shrink-0 lg:size-9 place-items-center rounded-full text-slate transition hover:bg-black/5 hover:text-ink";
  const avatarCls =
    "grid shrink-0 place-items-center rounded-full bg-gradient-to-b from-[#a1a1a6] to-[#6e6e73] font-semibold text-white";
  const larghezza = LARGHEZZE["/" + (pathname.split("/")[1] ?? "")] ?? "max-w-[1080px]";

  const tab = (item: Voce) => {
    const active = isActive(item.href, item.exact);
    const Icon = item.icon;
    return (
      <Link
        key={item.href}
        href={item.href}
        aria-current={active ? "page" : undefined}
        onClick={(e) => {
          // come nelle app: toccando la voce già aperta si torna in cima
          if (pathname !== item.href) return;
          e.preventDefault();
          window.scrollTo({ top: 0, behavior: "smooth" });
        }}
        className={`relative flex flex-col items-center justify-center gap-[3px] text-[11px] transition active:opacity-60 ${
          active ? "font-semibold text-accent" : "font-medium text-muted"
        }`}
      >
        <Icon width={23} height={23} strokeWidth={active ? 2.2 : 1.8} />
        {item.label}
        {item.badge && sottoScorta > 0 && (
          <span className="absolute left-1/2 top-1 ml-1.5 rounded-full bg-danger-dot px-1 text-[10px] font-bold leading-[15px] text-white">
            {fmtBadge(sottoScorta)}
          </span>
        )}
      </Link>
    );
  };

  return (
    <div className="min-h-dvh bg-fondo text-ink">
      {/* ───────── Barra in alto ───────── */}
      <header className="sticky top-0 z-30 border-b border-black/8 bg-[rgba(251,251,253,.8)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] pt-[env(safe-area-inset-top)] backdrop-blur-xl backdrop-saturate-[1.8]">
        <div className="mx-auto flex min-h-[56px] max-w-[1600px] items-center justify-between gap-4 px-4 sm:px-6 lg:min-h-[60px]">
          <Link href="/" aria-label="PIANO.B, vai alla Dashboard">
            <Logo size={24} />
          </Link>

          <nav aria-label="Magazzino" className="hidden gap-0.5 rounded-full bg-velo p-[3px] lg:flex">
            {VOCI.map((item) => {
              const active = isActive(item.href, item.exact);
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={`flex min-h-9 items-center gap-[7px] whitespace-nowrap rounded-full px-3 text-[14px] transition xl:px-3.5 ${
                    active ? "bg-white font-semibold text-ink shadow-seg" : "font-medium text-slate hover:text-ink"
                  }`}
                >
                  <Icon width={16} height={16} className="hidden shrink-0 text-accent xl:block" />
                  {item.label}
                </Link>
              );
            })}
          </nav>

          <div className="flex items-center gap-1 lg:gap-1.5">
            <button type="button" aria-label="Cerca" title="Cerca (tasto /)" onClick={() => setCercaAperta((v) => !v)} className={icCls}>
              <IconSearch width={18} height={18} />
            </button>
            <Link
              href="/inventario?low=1"
              aria-label={`Sotto scorta: ${sottoScorta} articoli`}
              title={`Sotto scorta: ${sottoScorta} articoli`}
              className={icCls}
            >
              <IconBell width={18} height={18} />
              {sottoScorta > 0 && <span className="absolute right-3 top-3 size-[7px] lg:right-2 lg:top-2 rounded-full bg-danger-dot ring-2 ring-[#fbfbfd]" />}
            </Link>
            {me.role === "ADMIN" && (
              <Link
                href="/impostazioni"
                aria-label="Impostazioni"
                title="Impostazioni"
                className={`${icCls} !hidden lg:!grid ${isActive("/impostazioni") ? "bg-black/8 !text-ink" : ""}`}
              >
                <IconSettings width={18} height={18} />
              </Link>
            )}
            <button
              type="button"
              aria-label="Profilo e altro"
              onClick={() => setFoglio("altro")}
              className="-mr-1.5 grid size-11 place-items-center lg:hidden"
            >
              <span className={`${avatarCls} size-8 text-[13px]`}>{initials(me.name).slice(0, 1)}</span>
            </button>
            <div className="relative ml-1 hidden lg:block">
              <button
                type="button"
                aria-label="Il mio profilo"
                aria-expanded={menuProfilo}
                title={`${me.name} · ${me.role === "ADMIN" ? "Admin" : "Crew"}`}
                onClick={() => setMenuProfilo((v) => !v)}
                className={`${avatarCls} size-[34px] text-[13px]`}
              >
                {initials(me.name).slice(0, 1)}
              </button>
              {menuProfilo && (
                <>
                  <div className="fixed inset-0" onClick={() => setMenuProfilo(false)} />
                  <div className="absolute right-0 top-[44px] w-64 overflow-hidden rounded-[14px] bg-white shadow-[0_0_0_.5px_rgba(0,0,0,.08),0_12px_40px_rgba(0,0,0,.16)]">
                    <div className="px-4 py-3">
                      <p className="truncate text-[15px] font-semibold">{me.name}</p>
                      <p className="text-[13px] text-muted">{me.role === "ADMIN" ? "Amministratore" : "Crew"}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setMenuProfilo(false);
                        setProfileOpen(true);
                      }}
                      className="flex w-full items-center gap-2.5 border-t border-line2 px-4 py-3 text-left text-[14px] transition hover:bg-fondo"
                    >
                      <IconUser width={17} height={17} className="text-accent" /> Modifica profilo
                    </button>
                    <button
                      type="button"
                      onClick={logout}
                      disabled={loggingOut}
                      className="flex w-full items-center gap-2.5 border-t border-line2 px-4 py-3 text-left text-[14px] text-danger transition hover:bg-fondo"
                    >
                      <IconLogout width={17} height={17} /> Esci
                    </button>
                    <p className="border-t border-line2 px-4 py-2 text-[11px] text-muted2">
                      powered by <span className="font-semibold">GAM Solution</span>
                    </p>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>

        {cercaAperta && (
          <Form
            action="/inventario"
            onSubmit={() => setCercaAperta(false)}
            className="mx-auto flex max-w-[680px] items-center gap-2 px-4 pb-3 sm:px-6"
          >
            <label className="relative flex-1">
              <span className="sr-only">Cerca in magazzino</span>
              <IconSearch width={16} height={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted2" />
              <input
                ref={cercaRef}
                autoFocus
                name="q"
                type="search"
                enterKeyHint="search"
                autoComplete="off"
                placeholder="Cerca prodotti, fornitori, zone…"
                className={ui.cerca}
              />
            </label>
            <button type="button" onClick={() => setCercaAperta(false)} className="min-h-11 px-2 text-[15px] text-accent">
              Annulla
            </button>
          </Form>
        )}
      </header>

      {/* ───────── Contenuto ───────── */}
      <main className={`mx-auto pb-[calc(var(--barra)+32px)] pl-[max(16px,env(safe-area-inset-left))] pr-[max(16px,env(safe-area-inset-right))] pt-5 sm:px-6 lg:pb-14 lg:pt-9 ${larghezza}`}>{children}</main>

      {/* ───────── Barra in basso (telefono) ───────── */}
      <nav
        aria-label="Navigazione"
        className="fixed inset-x-0 bottom-0 z-30 grid h-[var(--barra)] grid-cols-5 border-t border-black/8 bg-[rgba(251,251,253,.92)] pb-[var(--sotto)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] backdrop-blur-xl lg:hidden"
      >
        {MOBILE.slice(0, 2).map(tab)}
        <button type="button" onClick={() => setFoglio("azioni")} aria-label="Nuova operazione" className="grid place-items-center">
          <span className="grid size-11 place-items-center rounded-full bg-accent text-white transition active:scale-90">
            <IconPlus width={22} height={22} strokeWidth={2.2} />
          </span>
        </button>
        {MOBILE.slice(2).map(tab)}
      </nav>

      {/* ───────── Fogli dal basso (nuova operazione / profilo e altro) ───────── */}
      {foglio && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={foglio === "azioni" ? "Nuova operazione" : "Profilo e altro"}
          className="fixed inset-0 z-50 flex items-end lg:hidden"
        >
          <div className="anim-velo absolute inset-0 bg-black/30" onClick={() => setFoglio(null)} />
          <div className="anim-sale relative max-h-[85dvh] w-full overflow-y-auto overscroll-contain rounded-t-[22px] bg-white pb-[max(12px,env(safe-area-inset-bottom))]">
            <div className="flex items-center gap-3 px-5 pb-3 pt-4">
              {foglio === "azioni" ? (
                <h2 className="flex-1 text-[20px] font-semibold tracking-[-0.01em]">Nuova operazione</h2>
              ) : (
                <>
                  <span className={`${avatarCls} size-11 text-[16px]`}>{initials(me.name).slice(0, 1)}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[17px] font-semibold">{me.name}</span>
                    <span className="block text-[14px] text-muted">{me.role === "ADMIN" ? "Amministratore" : "Crew"}</span>
                  </span>
                </>
              )}
              <button
                type="button"
                aria-label="Chiudi"
                onClick={() => setFoglio(null)}
                className="-mr-1.5 grid size-11 shrink-0 place-items-center"
              >
                <span className="grid size-8 place-items-center rounded-full bg-velo text-slate">
                  <IconClose width={16} height={16} />
                </span>
              </button>
            </div>
            {foglio === "azioni" ? (
              AZIONI_RAPIDE.map((a) => (
                <Link
                  key={a.href}
                  href={a.href}
                  onClick={() => setFoglio(null)}
                  className="flex items-center gap-3.5 border-t border-line2 px-5 py-3.5 active:bg-fondo"
                >
                  <span className="grid size-11 place-items-center rounded-xl bg-accent-soft text-accent">
                    <a.icon width={20} height={20} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[16px] font-semibold">{a.label}</span>
                    <span className="block text-[14px] text-muted">{a.sotto}</span>
                  </span>
                  <IconChevron width={16} height={16} className="text-muted2" />
                </Link>
              ))
            ) : (
              <>
                {me.role === "ADMIN" && (
                  <Link href="/impostazioni" onClick={() => setFoglio(null)} className={voceFoglio}>
                    <IconSettings width={20} height={20} className="text-accent" />
                    Impostazioni
                  </Link>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setFoglio(null);
                    setProfileOpen(true);
                  }}
                  className={voceFoglio}
                >
                  <IconUser width={20} height={20} className="text-accent" />
                  Modifica profilo
                </button>
                <button type="button" onClick={logout} disabled={loggingOut} className={`${voceFoglio} !text-danger`}>
                  <IconLogout width={20} height={20} />
                  Esci
                </button>
                <p className="border-t border-line2 px-5 pt-3 text-center text-[12px] text-muted2">
                  powered by <span className="font-semibold">GAM Solution</span>
                </p>
              </>
            )}
          </div>
        </div>
      )}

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
