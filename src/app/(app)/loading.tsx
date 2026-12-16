import { ui } from "@/components/ui";

/** Sagoma mostrata subito al tocco di una voce, mentre la pagina si carica. */
export default function Loading() {
  return (
    <div role="status" aria-label="Caricamento" className="flex animate-pulse flex-col gap-5">
      <div className="h-9 w-48 rounded-xl bg-velo" />
      <div className="h-12 w-full rounded-2xl bg-velo" />
      <div className={ui.card}>
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className="flex items-center justify-between gap-6 border-b border-line2 px-5 py-4 last:border-0">
            <div className="flex flex-1 flex-col gap-2">
              <div className="h-4 w-3/5 rounded-md bg-velo" />
              <div className="h-3 w-2/5 rounded-md bg-velo" />
            </div>
            <div className="h-4 w-12 rounded-md bg-velo" />
          </div>
        ))}
      </div>
    </div>
  );
}
