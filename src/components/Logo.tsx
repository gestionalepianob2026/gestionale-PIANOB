/* eslint-disable @next/next/no-img-element -- asset statici piccoli, già ottimizzati */

// Proporzioni dei file in /public (logo ritagliato, sfondo trasparente).
const FULL_RATIO = 175 / 295; // larghezza / altezza di logo.png (scritta + chiave)
const MARK_RATIO = 175 / 270; // larghezza / altezza di logo-mark.png (solo chiave)

/**
 * Logo PIANO B.
 * - `full`: logo completo (scritta sopra + chiave), per login / schermate vuote.
 * - `inline` (default): chiave + scritta a fianco, per la barra in alto.
 * `size` = altezza in px dell'immagine.
 */
export function Logo({ size = 24, variant = "inline" }: { size?: number; variant?: "full" | "inline" }) {
  if (variant === "full") {
    return (
      <img
        src="/logo.png"
        alt="PIANO B"
        height={size}
        width={Math.round(size * FULL_RATIO)}
        style={{ height: size, width: "auto" }}
        draggable={false}
      />
    );
  }

  return (
    <span className="flex items-center gap-[9px]">
      <img
        src="/logo-mark.png"
        alt=""
        height={size}
        width={Math.round(size * MARK_RATIO)}
        style={{ height: size, width: "auto" }}
        draggable={false}
      />
      <span className="text-[17px] font-semibold leading-none tracking-[0.12em] text-ink">PIANO.B</span>
    </span>
  );
}
