"use client";

import { useState } from "react";
import { IconDownload, IconSpinner } from "@/components/icons";
import { appInstallata, consegnaFile } from "@/lib/scarica";

/**
 * Collegamento a un file CSV da scaricare. Nel browser è un normale link; nell'app
 * sull'iPhone prepara il file e apre il menu Condividi.
 * `compatto`: sul telefono mostra solo l'icona.
 */
export function ScaricaLink({
  href,
  className,
  title,
  icona = false,
  compatto = false,
  children,
}: {
  href: string;
  className: string;
  title?: string;
  icona?: boolean;
  compatto?: boolean;
  children: string;
}) {
  const [fase, setFase] = useState<"" | "carico" | "errore">("");
  const [pronto, setPronto] = useState<File | null>(null);

  async function onClick(e: React.MouseEvent) {
    if (!appInstallata()) return; // scaricamento normale
    e.preventDefault();
    if (fase === "carico") return;
    let file = pronto;
    if (!file) {
      setFase("carico");
      try {
        const res = await fetch(href);
        if (!res.ok || res.redirected) throw new Error();
        const nome = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? "pianob.csv";
        file = new File([await res.blob()], nome, { type: "text/csv" });
      } catch {
        setFase("errore");
        return;
      }
      setFase("");
    }
    setPronto((await consegnaFile(file)) ? null : file);
  }

  const testo = fase === "errore" ? "Riprova" : pronto ? "Apri file" : children;
  const soloIcona = compatto && !pronto && fase !== "errore";
  return (
    <a
      href={href}
      download
      title={title}
      aria-label={testo}
      onClick={onClick}
      className={`${className} ${soloIcona ? "max-md:w-11 max-md:!px-0" : ""}`}
    >
      {fase === "carico" ? (
        <IconSpinner width={16} height={16} />
      ) : (
        icona && <IconDownload width={16} height={16} />
      )}
      <span className={soloIcona ? "max-md:hidden" : ""}>{testo}</span>
    </a>
  );
}
