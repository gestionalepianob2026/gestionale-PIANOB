/** L'app è aperta dall'icona sulla schermata Home (non in una scheda del browser)? */
export function appInstallata(): boolean {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

function scaricaNormale(file: File) {
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/**
 * Consegna un file all'utente. Nell'app installata su iPhone uno scaricamento
 * normale può aprire il file a tutto schermo senza tasto per tornare indietro:
 * lì si apre il menu Condividi (Salva su File, WhatsApp, Mail…).
 * Restituisce false se il telefono chiede un altro tocco per aprire il menu.
 */
export async function consegnaFile(file: File): Promise<boolean> {
  if (!appInstallata() || !navigator.canShare?.({ files: [file] })) {
    scaricaNormale(file);
    return true;
  }
  try {
    await navigator.share({ files: [file] });
    return true;
  } catch (e) {
    const nome = e instanceof Error ? e.name : "";
    if (nome === "AbortError") return true; // menu chiuso dall'utente
    if (nome === "NotAllowedError") return false;
    scaricaNormale(file);
    return true;
  }
}
