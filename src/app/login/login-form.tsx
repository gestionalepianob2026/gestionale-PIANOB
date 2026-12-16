"use client";

import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Logo } from "@/components/Logo";
import { IconSpinner } from "@/components/icons";
import { ui } from "@/components/ui";

export function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Accesso non riuscito");
        setLoading(false);
        return;
      }
      // Solo percorsi interni: niente "//sito-esterno" (open redirect).
      const richiesto = params.get("next") || "/";
      // (Il browser elimina tab e a capo dagli URL: "/\t/sito" diventerebbe
      // "//sito". Per questo si confronta l'origine dopo il parsing.)
      let next = "/";
      try {
        const u = new URL(richiesto, window.location.origin);
        if (richiesto.startsWith("/") && u.origin === window.location.origin)
          next = u.pathname + u.search + u.hash;
      } catch {
        /* resta "/" */
      }
      router.replace(next);
      router.refresh();
    } catch {
      setError("Errore di rete. Riprova.");
      setLoading(false);
    }
  }

  return (
    <main className="flex min-h-dvh items-center justify-center bg-fondo px-4 py-10">
      <div className={`${ui.card} w-full max-w-[400px]`}>
        <div className="flex flex-col items-center px-6 pt-9 text-center">
          <Logo variant="full" size={120} />
          <h1 className="mt-6 text-[28px] font-semibold tracking-[-0.025em] text-ink">
            Accedi al gestionale
          </h1>
        </div>

        <div className="px-6 pb-6 pt-6">
        <form onSubmit={onSubmit} className="flex flex-col gap-4">
          <label className="flex flex-col gap-1.5">
            <span className={ui.etichetta}>Email</span>
            <input
              type="email"
              inputMode="email"
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="username"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="nome@pianob.it"
              className={`${ui.input} min-h-12`}
            />
          </label>

          <label className="flex flex-col gap-1.5">
            <span className={ui.etichetta}>Password</span>
            <input
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className={`${ui.input} min-h-12`}
            />
          </label>

          {error && (
            <p className={ui.errore}>
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={loading}
            className={`${ui.btnPrimario} mt-1 !min-h-12 !text-[16px]`}
          >
            {loading && <IconSpinner width={18} height={18} />}
            {loading ? "Accesso…" : "Accedi"}
          </button>
        </form>

        <div className="mt-5 flex items-center justify-between border-t border-line2 pt-4 text-[14px] text-muted">
          <span>Crew &amp; admin</span>
          <button
            type="button"
            className="min-h-9 font-medium text-accent hover:underline"
            onClick={() =>
              setError(
                "Per reimpostare la password contatta l'amministratore del locale.",
              )
            }
          >
            Password dimenticata?
          </button>
        </div>
        </div>
        <p className="pb-5 text-center text-[11px] text-muted2">
          powered by <span className="font-semibold">GAM Solution</span>
        </p>
      </div>
    </main>
  );
}
