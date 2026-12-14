"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { IconDownload, IconInvia, IconSpinner } from "@/components/icons";
import { Gruppo as Sezione, Interruttore, ui } from "@/components/ui";

type Gruppo = {
  id: string;
  chatId: string;
  titolo: string | null;
  createdAt: string;
  messaggi: number;
  ultimoMessaggio: string | null;
};
type Attivita = {
  id: string;
  gruppo: string;
  mittente: string | null;
  testo: string;
  annullato: boolean;
  createdAt: string;
  scaricate: number;
  inAttesa: number;
  saltate: number;
};
type StatoBot = {
  configurato: boolean;
  raggiungibile: boolean;
  errore?: string;
  bot?: { username: string; nome: string; leggeTutto: boolean; puoEntrareNeiGruppi: boolean };
  webhook?: {
    url: string | null;
    inCoda: number;
    ultimoErrore: string | null;
    ultimoErroreIl: string | null;
    erroreRecente: boolean;
    aggiornamenti: string[] | null;
  } | null;
  webhookAtteso: string | null;
  invito?: { link: string; scade: string; sostituisci: boolean } | null;
};
type Msg = { ok: boolean; testo: string } | null;

const fmtDataOra = (iso: string) =>
  new Date(iso).toLocaleString("it-IT", {
    timeZone: "Europe/Rome",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

const btn = ui.btnSecondario;
const btnP = `${ui.btnSecondario} ${ui.btnPiccolo}`;
const riga = `${ui.riga} min-h-[52px] px-4 py-2.5 text-[15px]`;
const sotto = "block text-[13px] leading-[1.45] text-muted";


function Avviso({ msg }: { msg: Msg }) {
  if (!msg) return null;
  return (
    <p
      role="status"
      className={msg.ok ? ui.successo : ui.errore}
    >
      {msg.testo}
    </p>
  );
}

function Pallino({ stato }: { stato: "ok" | "warn" | "ko" }) {
  const c = stato === "ok" ? "bg-ok-dot" : stato === "warn" ? "bg-warn-dot" : "bg-danger-dot";
  return <span className={`mt-[7px] inline-block size-2 shrink-0 rounded-full ${c}`} />;
}

type Pannello = "telegram" | "esportazioni";
const PANNELLI: { key: Pannello; label: string; colore: string; icona: React.ReactNode }[] = [
  { key: "telegram", label: "Bot Telegram", colore: "bg-[#2aabee]", icona: <IconInvia width={15} height={15} strokeWidth={2} /> },
  { key: "esportazioni", label: "Esportazioni", colore: "bg-[#8e8e93]", icona: <IconDownload width={15} height={15} strokeWidth={2} /> },
];

export function ImpostazioniClient({
  nome,
  botConfigurato,
  codiceIniziale,
  gruppiIniziali,
  attivita,
  totaliRighe,
}: {
  nome: string;
  botConfigurato: boolean;
  codiceIniziale: string;
  gruppiIniziali: Gruppo[];
  attivita: Attivita[];
  totaliRighe: Record<string, number>;
}) {
  const [pannello, setPannello] = useState<Pannello>("telegram");
  const [codice, setCodice] = useState(codiceIniziale);
  const [salvato, setSalvato] = useState(codiceIniziale);
  const [mostra, setMostra] = useState(false);
  const [gruppi, setGruppi] = useState(gruppiIniziali);
  const [saving, setSaving] = useState(false);
  const [msgCodice, setMsgCodice] = useState<Msg>(null);
  const [msgBot, setMsgBot] = useState<Msg>(null);
  const [msgGruppi, setMsgGruppi] = useState<Msg>(null);
  const [stato, setStato] = useState<StatoBot | null>(null);
  const [caricoStato, setCaricoStato] = useState(true);
  const [occupato, setOccupato] = useState<string | null>(null); // azione in corso
  const [sostituisci, setSostituisci] = useState(false);
  const [conferma, setConferma] = useState<{ g: Gruppo; esci: boolean } | null>(null);
  const [copiato, setCopiato] = useState(false);

  const leggiStato = useCallback(async (): Promise<void> => {
    try {
      const res = await fetch("/api/impostazioni/telegram/bot", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Errore");
      setStato(data);
    } catch (e) {
      setMsgBot({ ok: false, testo: e instanceof Error ? e.message : "Stato del bot non disponibile" });
    } finally {
      setCaricoStato(false);
    }
  }, []);
  const aggiornaStato = () => {
    setCaricoStato(true);
    return leggiStato();
  };

  useEffect(() => {
    // primo controllo all'apertura (gli aggiornamenti di stato arrivano dopo la fetch)
    const t = setTimeout(() => void leggiStato(), 0);
    return () => clearTimeout(t);
  }, [leggiStato]);

  async function ricaricaGruppi() {
    const res = await fetch("/api/impostazioni/telegram", { cache: "no-store" });
    if (!res.ok) return;
    const data = await res.json();
    setGruppi((vecchi) =>
      (data.gruppi as { id: string; chatId?: string; titolo: string | null; createdAt: string }[]).map((g) => {
        const v = vecchi.find((x) => x.id === g.id);
        return {
          id: g.id,
          chatId: g.chatId ?? v?.chatId ?? "",
          titolo: g.titolo,
          createdAt: g.createdAt,
          messaggi: v?.messaggi ?? 0,
          ultimoMessaggio: v?.ultimoMessaggio ?? null,
        };
      }),
    );
  }

  async function azioneBot(azione: string, extra: Record<string, unknown> = {}, ok?: string) {
    setOccupato(azione);
    setMsgBot(null);
    try {
      const res = await fetch("/api/impostazioni/telegram/bot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ azione, ...extra }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Errore");
      setStato(data);
      if (ok) setMsgBot({ ok: true, testo: ok });
    } catch (e) {
      setMsgBot({ ok: false, testo: e instanceof Error ? e.message : "Errore" });
    } finally {
      setOccupato(null);
    }
  }

  async function salvaCodice() {
    setSaving(true);
    setMsgCodice(null);
    try {
      const res = await fetch("/api/impostazioni/telegram", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ codice }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Errore");
      setSalvato(data.codice);
      setCodice(data.codice);
      setMsgCodice({ ok: true, testo: "Parola d'ordine salvata." });
    } catch (e) {
      setMsgCodice({ ok: false, testo: e instanceof Error ? e.message : "Errore nel salvataggio" });
    } finally {
      setSaving(false);
    }
  }

  async function disattiva(g: Gruppo, esci: boolean) {
    setConferma(null);
    setOccupato(`del:${g.id}`);
    setMsgGruppi(null);
    try {
      const res = await fetch(`/api/impostazioni/telegram/gruppi/${g.id}${esci ? "?esci=1" : ""}`, { method: "DELETE" });
      const data = await res.json();
      if (!res.ok && res.status !== 404) throw new Error(data.error ?? "Errore");
      setGruppi((gs) => gs.filter((x) => x.id !== g.id));
      const nome = g.titolo ?? "gruppo";
      setMsgGruppi({
        ok: true,
        testo: esci
          ? data.uscito
            ? `«${nome}» scollegato: il bot è uscito dal gruppo.`
            : `«${nome}» disattivato, ma il bot non è riuscito a uscire (${data.avvisoTelegram ?? "Telegram non raggiungibile"}): toglilo a mano dal gruppo.`
          : `«${nome}» disattivato: il bot resta nel gruppo ma non scarica più nulla.`,
      });
    } catch (e) {
      setMsgGruppi({ ok: false, testo: e instanceof Error ? e.message : "Non sono riuscito a disattivare il gruppo." });
    } finally {
      setOccupato(null);
    }
  }

  async function azioneGruppo(g: Gruppo, azione: "prova" | "aggiorna") {
    setOccupato(`${azione}:${g.id}`);
    setMsgGruppi(null);
    try {
      const res = await fetch(`/api/impostazioni/telegram/gruppi/${g.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ azione }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Errore");
      if (azione === "aggiorna") {
        setGruppi((gs) => gs.map((x) => (x.id === g.id ? { ...x, titolo: data.titolo } : x)));
        setMsgGruppi({
          ok: true,
          testo: `«${data.titolo ?? "gruppo"}»: il bot è nel gruppo${data.membri ? ` (${data.membri} membri)` : ""}.`,
        });
      } else setMsgGruppi({ ok: true, testo: `Messaggio di prova inviato a «${g.titolo ?? "gruppo"}». Controlla Telegram.` });
    } catch (e) {
      setMsgGruppi({ ok: false, testo: e instanceof Error ? e.message : "Errore" });
    } finally {
      setOccupato(null);
    }
  }

  async function copia(link: string) {
    try {
      await navigator.clipboard.writeText(link);
      setCopiato(true);
      setTimeout(() => setCopiato(false), 2000);
    } catch {
      /* il link resta visibile da copiare a mano */
    }
  }

  // --- diagnosi del collegamento ---
  const wh = stato?.webhook;
  const webhookGiusto = !!wh?.url && !!stato?.webhookAtteso && wh.url === stato.webhookAtteso;
  const sitoHttps = !!stato?.webhookAtteso?.startsWith("https://");
  const erroreRecente = wh?.erroreRecente ? wh.ultimoErrore : null;
  const manca = wh?.aggiornamenti && !wh.aggiornamenti.includes("my_chat_member");

  return (
    <div className="flex flex-col gap-6 lg:flex-row lg:items-start lg:gap-8">
      <nav aria-label="Sezioni impostazioni" className="flex shrink-0 flex-col gap-1 lg:w-[240px]">
        <div className="flex items-center gap-3 px-2.5 pb-3 pt-1 lg:pb-4">
          <span className="grid size-11 shrink-0 place-items-center rounded-full bg-gradient-to-b from-[#a1a1a6] to-[#6e6e73] text-[17px] font-semibold text-white">
            {nome.charAt(0).toUpperCase()}
          </span>
          <span className="min-w-0">
            <span className="block truncate text-[15px] font-semibold">{nome}</span>
            <span className="block text-[13px] text-muted">Amministratore</span>
          </span>
        </div>
        <div className="flex gap-1 lg:flex-col">
          {PANNELLI.map((x) => {
            const on = x.key === pannello;
            return (
              <button
                key={x.key}
                type="button"
                aria-current={on ? "page" : undefined}
                onClick={() => setPannello(x.key)}
                className={`flex min-h-11 items-center gap-2.5 rounded-lg px-2.5 text-left text-[14px] font-medium transition max-lg:flex-1 ${
                  on ? "bg-accent text-white" : "hover:bg-black/4"
                }`}
              >
                <span className={`grid size-[26px] shrink-0 place-items-center rounded-[7px] text-white ${x.colore}`}>{x.icona}</span>
                {x.label}
              </button>
            );
          })}
        </div>
      </nav>

      {pannello === "esportazioni" ? (
        <div className="flex min-w-0 flex-1 flex-col gap-7">
          <Titolo titolo="Esportazioni" testo="Scarica i dati del gestionale in file CSV, da aprire con Excel." />
          <Sezione titolo="File disponibili">
            <div className={riga}>
              <span>
                Inventario completo
                <span className={sotto}>Tutti gli articoli con prezzi, giacenze e valore</span>
              </span>
              {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- endpoint di download, non una pagina */}
              <a href="/api/products/export" className={btnP}>
                Scarica
              </a>
            </div>
            <div className={riga}>
              <span>
                Controllo gestione, ultimi 30 giorni
                <span className={sotto}>Consumi, acquisti, fornitori, riordino e movimenti</span>
              </span>
              <a href="/api/statistiche/export?p=30" download className={btnP}>
                Scarica
              </a>
            </div>
            <div className={riga}>
              <span>
                Controllo gestione, tutto lo storico
                <span className={sotto}>Gli stessi dati dall&apos;inizio a oggi</span>
              </span>
              <a href="/api/statistiche/export?p=tutto" download className={btnP}>
                Scarica
              </a>
            </div>
          </Sezione>
        </div>
      ) : (
        <div className="flex min-w-0 flex-1 flex-col gap-7">
          <Titolo titolo="Bot Telegram" testo="I ragazzi scrivono i consumi nel gruppo e il magazzino si scarica da solo." />

          {/* --- STATO DEL BOT --- */}
          <div className="flex flex-col gap-3">
            {!botConfigurato && (
              <p className={ui.avviso}>
                Sul server mancano le variabili TELEGRAM_BOT_TOKEN e/o TELEGRAM_WEBHOOK_SECRET (almeno 16 caratteri):
                impostale nelle variabili d&apos;ambiente del server e rifai il deploy.
              </p>
            )}
            <Sezione titolo="Stato">
              {caricoStato && !stato ? (
                <p className={`${riga} !justify-start !gap-2.5 text-muted`}>
                  <IconSpinner width={16} height={16} /> Controllo il bot su Telegram…
                </p>
              ) : stato && !stato.raggiungibile ? (
                <p className={`${riga} !items-start !justify-start !gap-2.5 text-danger`}>
                  <Pallino stato="ko" /> {stato.errore}
                </p>
              ) : stato?.bot ? (
                <>
                  <div className={riga}>
                    <span className="flex min-w-0 items-start gap-2.5">
                      <Pallino stato="ok" />
                      <span className="min-w-0 [overflow-wrap:anywhere]">@{stato.bot.username} raggiungibile</span>
                    </span>
                    <span className="shrink-0 text-[14px] text-muted">{stato.bot.nome}</span>
                  </div>
                  <div className={riga}>
                    <span className="flex min-w-0 items-start gap-2.5">
                      <Pallino stato={webhookGiusto ? (erroreRecente ? "warn" : "ok") : "ko"} />
                      <span className="min-w-0">
                        {webhookGiusto
                          ? "Collegato al gestionale"
                          : wh?.url
                            ? "Collegato a un altro indirizzo"
                            : "Non collegato: il bot non riceve i messaggi"}
                        {!webhookGiusto && wh?.url && (
                          <span className={sotto}>
                            <span className="break-all">{wh.url}</span>. I messaggi non arrivano qui finché non premi «Collega a
                            questo sito».
                          </span>
                        )}
                        {wh && wh.inCoda > 0 && <span className={sotto}>{wh.inCoda} messaggi in coda da consegnare.</span>}
                        {erroreRecente && (
                          <span className={`${sotto} !text-warn`}>
                            Ultimo errore di consegna ({fmtDataOra(wh!.ultimoErroreIl!)}): {erroreRecente}
                          </span>
                        )}
                        {webhookGiusto && manca && (
                          <span className={`${sotto} !text-warn`}>
                            Collegamento vecchio: premi «Ricollega» per ricevere anche le uscite dai gruppi.
                          </span>
                        )}
                      </span>
                    </span>
                    {webhookGiusto && !erroreRecente && <span className="shrink-0 text-[14px] text-muted">I messaggi arrivano</span>}
                  </div>
                  <div className={riga}>
                    <span className="flex min-w-0 items-start gap-2.5">
                      <Pallino stato={stato.bot.leggeTutto ? "ok" : "warn"} />
                      <span className="min-w-0">
                        {stato.bot.leggeTutto ? "Legge tutti i messaggi del gruppo" : "Vede solo i comandi, non i consumi"}
                        {!stato.bot.leggeTutto && (
                          <span className={sotto}>
                            Su Telegram apri @BotFather → <code>/setprivacy</code> → scegli il bot → <b>Disable</b>. Poi togli e
                            rimetti il bot nel gruppo (oppure rendilo amministratore).
                          </span>
                        )}
                      </span>
                    </span>
                  </div>
                  {!stato.bot.puoEntrareNeiGruppi && (
                    <div className={`${riga} !items-start !justify-start !gap-2.5`}>
                      <Pallino stato="ko" />
                      <span>
                        Non può essere aggiunto ai gruppi
                        <span className={sotto}>
                          @BotFather → <code>/setjoingroups</code> → Enable.
                        </span>
                      </span>
                    </div>
                  )}
                </>
              ) : (
                <p className={`${riga} text-muted`}>Stato del bot non disponibile.</p>
              )}
            </Sezione>
            <div className="flex flex-wrap gap-2.5 px-1">
              <button type="button" onClick={() => void aggiornaStato()} disabled={caricoStato} className={btn}>
                {caricoStato && <IconSpinner width={15} height={15} />} Ricontrolla
              </button>
              {stato?.raggiungibile && (
                <button
                  type="button"
                  onClick={() => void azioneBot("collega", {}, "Bot collegato a questo sito.")}
                  disabled={!!occupato || !botConfigurato || !sitoHttps}
                  className={webhookGiusto ? btn : ui.btnPrimario}
                  title={sitoHttps ? undefined : "Funziona solo dal sito online (HTTPS)"}
                >
                  {occupato === "collega" && <IconSpinner width={15} height={15} />}
                  {webhookGiusto ? "Ricollega" : "Collega a questo sito"}
                </button>
              )}
              {stato?.raggiungibile && wh?.url && (
                <button
                  type="button"
                  onClick={() => {
                    if (confirm("Scollegare il bot? Smetterà di ricevere i messaggi di tutti i gruppi finché non lo ricolleghi."))
                      void azioneBot("scollega", {}, "Bot scollegato: non riceve più messaggi.");
                  }}
                  disabled={!!occupato}
                  className={ui.btnPericolo}
                >
                  {occupato === "scollega" && <IconSpinner width={15} height={15} />} Scollega
                </button>
              )}
            </div>
            {stato?.raggiungibile && !sitoHttps && (
              <p className="px-4 text-[13px] leading-[1.45] text-muted">
                Stai usando il gestionale in locale ({stato.webhookAtteso ?? "indirizzo sconosciuto"}): Telegram può collegarsi solo
                al sito online in HTTPS. Da qui puoi comunque gestire i gruppi.
              </p>
            )}
            <Avviso msg={msgBot} />
          </div>

          {/* --- GRUPPI COLLEGATI --- */}
          <div className="flex flex-col gap-3">
            {gruppi.length === 0 ? (
              <Sezione titolo="Gruppo collegato">
                <p className={`${riga} text-muted`}>Nessun gruppo collegato: il bot non scarica nulla. Genera un link qui sotto.</p>
              </Sezione>
            ) : (
              gruppi.map((g, i) => (
                <Sezione
                  key={g.id}
                  titolo={gruppi.length === 1 ? "Gruppo collegato" : `Gruppo collegato ${i + 1} di ${gruppi.length}`}
                  nota={
                    i === gruppi.length - 1 ? (
                      <>
                        Se qualcuno toglie il bot dal gruppo, il gruppo si disattiva da solo. Nel gruppo si può anche scrivere{" "}
                        <code>/disattiva</code>.
                      </>
                    ) : undefined
                  }
                >
                  <div className={riga}>
                    <span className="min-w-0">
                      <span className="block truncate font-semibold">{g.titolo ?? "Chat senza nome"}</span>
                      <span className={sotto}>
                        Collegato il {new Date(g.createdAt).toLocaleDateString("it-IT", { timeZone: "Europe/Rome" })} · ID {g.chatId}
                      </span>
                    </span>
                    <span className="shrink-0 rounded-full bg-okbg px-2.5 py-1 text-[12px] font-semibold text-ok">Attivo</span>
                  </div>
                  <div className={riga}>
                    <span>Messaggi di consumo</span>
                    <span className="text-right tabular-nums text-muted">
                      {g.messaggi}
                      {g.ultimoMessaggio ? ` · ultimo ${fmtDataOra(g.ultimoMessaggio)}` : ""}
                    </span>
                  </div>
                  <div className={riga}>
                    <span>Messaggio di prova</span>
                    <button type="button" onClick={() => void azioneGruppo(g, "prova")} disabled={!!occupato} className={btnP}>
                      {occupato === `prova:${g.id}` && <IconSpinner width={14} height={14} />} Invia
                    </button>
                  </div>
                  <div className={riga}>
                    <span>Verifica collegamento</span>
                    <button type="button" onClick={() => void azioneGruppo(g, "aggiorna")} disabled={!!occupato} className={btnP}>
                      {occupato === `aggiorna:${g.id}` && <IconSpinner width={14} height={14} />} Verifica
                    </button>
                  </div>
                  <div className={riga}>
                    <span>
                      Disattiva il gruppo
                      <span className={sotto}>Il bot resta nel gruppo ma non scarica più nulla</span>
                    </span>
                    <button type="button" onClick={() => setConferma({ g, esci: false })} disabled={!!occupato} className={btnP}>
                      Disattiva
                    </button>
                  </div>
                  <div className={riga}>
                    <button
                      type="button"
                      onClick={() => setConferma({ g, esci: true })}
                      disabled={!!occupato}
                      className="flex min-h-9 items-center gap-2 text-danger hover:underline"
                    >
                      {occupato === `del:${g.id}` && <IconSpinner width={14} height={14} />}
                      Elimina ed esci dal gruppo
                    </button>
                  </div>
                  {conferma?.g.id === g.id && (
                    <div className="bg-danger/6 px-4 py-4 text-[15px] leading-normal">
                      <p>
                        {conferma.esci
                          ? "Il gruppo viene scollegato e il bot esce dal gruppo Telegram. Lo storico degli scarichi resta nel gestionale."
                          : "Il bot resta nel gruppo ma non scarica più nulla finché non lo riattivi."}
                      </p>
                      <div className="mt-3 flex gap-2.5">
                        <button
                          type="button"
                          onClick={() => void disattiva(g, conferma.esci)}
                          className={`${ui.btnPrimario} ${ui.btnPiccolo} !bg-danger hover:!bg-danger/90`}
                        >
                          {conferma.esci ? "Elimina ed esci" : "Disattiva"}
                        </button>
                        <button type="button" onClick={() => setConferma(null)} className={btnP}>
                          Annulla
                        </button>
                      </div>
                    </div>
                  )}
                </Sezione>
              ))
            )}
            <Avviso msg={msgGruppi} />
          </div>

          {/* --- COLLEGA UN GRUPPO --- */}
          <div className="flex flex-col gap-3">
            <Sezione titolo="Collega un nuovo gruppo">
              {stato?.invito ? (
                <div className="border-b border-line2 px-4 py-4">
                  <p className="text-[15px] font-medium">
                    Link attivo fino alle{" "}
                    {new Date(stato.invito.scade).toLocaleTimeString("it-IT", {
                      timeZone: "Europe/Rome",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </p>
                  <p className={sotto}>
                    Aprilo dal telefono e scegli il gruppo.
                    {stato.invito.sostituisci ? " Gli altri gruppi verranno disattivati." : ""}
                  </p>
                  <p className="mt-2.5 break-all rounded-xl bg-fondo px-3.5 py-2.5 font-mono text-[13px]">{stato.invito.link}</p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <a
                      href={stato.invito.link}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={`${ui.btnPrimario} ${ui.btnPiccolo}`}
                    >
                      Apri in Telegram
                    </a>
                    <button type="button" onClick={() => void copia(stato.invito!.link)} className={btnP}>
                      {copiato ? "Copiato" : "Copia link"}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void ricaricaGruppi();
                        void aggiornaStato();
                      }}
                      className={btnP}
                    >
                      Ho collegato il gruppo
                    </button>
                    <button
                      type="button"
                      onClick={() => void azioneBot("annullaInvito")}
                      disabled={!!occupato}
                      className={`${ui.btnPericolo} ${ui.btnPiccolo}`}
                    >
                      Annulla link
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  {gruppi.length > 0 && (
                    <div className={riga}>
                      <span>
                        Sposta il bot nel nuovo gruppo
                        <span className={sotto}>
                          Disattiva {gruppi.length === 1 ? "il gruppo attuale, che riceverà" : `i ${gruppi.length} gruppi attuali, che riceveranno`}{" "}
                          un avviso
                        </span>
                      </span>
                      <Interruttore attivo={sostituisci} onChange={setSostituisci} label="Sposta il bot nel nuovo gruppo" />
                    </div>
                  )}
                  <div className={riga}>
                    <span>
                      Link di collegamento
                      <span className={sotto}>Aprilo dal telefono e scegli il gruppo · vale una volta, scade in 30 minuti</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => void azioneBot("invito", { sostituisci })}
                      disabled={!!occupato || !stato?.raggiungibile}
                      className={`${ui.btnPrimario} ${ui.btnPiccolo}`}
                    >
                      {occupato === "invito" && <IconSpinner width={14} height={14} />}
                      Genera link
                    </button>
                  </div>
                </>
              )}
              <details>
                <summary className="flex min-h-[52px] items-center justify-between gap-4 px-4 py-2.5 text-[15px]">
                  In alternativa: parola d&apos;ordine
                  <span className="font-mono text-[14px] text-muted">/attiva</span>
                </summary>
                <div className="flex flex-col gap-3 px-4 pb-4">
                  <p className="text-[14px] leading-normal text-muted">
                    Aggiungi il bot al gruppo a mano e scrivi lì <code>/attiva PAROLA</code>. Se il bot è amministratore cancella
                    subito il messaggio con la parola.
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type={mostra ? "text" : "password"}
                      value={codice}
                      onChange={(e) => setCodice(e.target.value.replace(/\s/g, ""))}
                      maxLength={40}
                      autoComplete="off"
                      aria-label="Parola d'ordine"
                      placeholder="es. bancone2026"
                      className={`${ui.input} !w-auto min-w-0 flex-[1_1_180px]`}
                    />
                    <button type="button" onClick={() => setMostra((m) => !m)} className={btn}>
                      {mostra ? "Nascondi" : "Mostra"}
                    </button>
                    <button
                      type="button"
                      onClick={salvaCodice}
                      disabled={saving || codice === salvato || codice.length < 4}
                      className={ui.btnPrimario}
                    >
                      {saving && <IconSpinner width={15} height={15} />}
                      Salva
                    </button>
                  </div>
                  <p className="text-[13px] text-muted">
                    Da 4 a 40 caratteri, senza spazi. Cambiarla non disattiva i gruppi già collegati.
                  </p>
                  <Avviso msg={msgCodice} />
                </div>
              </details>
            </Sezione>
          </div>

          {/* --- ATTIVITÀ --- */}
          <Sezione titolo="Attività del bot">
            <div className="grid grid-cols-2 border-b border-line2 sm:grid-cols-4">
              <Totale n={totaliRighe.APPLICATA ?? 0} testo="scaricate" colore="text-ok" />
              <Totale n={totaliRighe.IN_ATTESA ?? 0} testo="in attesa" colore="text-warn" />
              <Totale n={totaliRighe.SALTATA ?? 0} testo="saltate" />
              <Totale n={totaliRighe.ANNULLATA ?? 0} testo="annullate" />
            </div>
            {attivita.length === 0 ? (
              <p className={`${riga} text-muted`}>Nessun messaggio di consumi ricevuto finora.</p>
            ) : (
              <>
                <ul className="max-h-[420px] overflow-y-auto">
                  {attivita.map((a) => (
                    <li key={a.id} className="border-b border-line2 px-4 py-3">
                      <p className="flex flex-wrap justify-between gap-x-3 text-[13px] text-muted">
                        <span>
                          <b className="text-[15px] font-semibold text-ink">{a.mittente ?? "Senza nome"}</b> · {a.gruppo}
                        </span>
                        <span>{fmtDataOra(a.createdAt)}</span>
                      </p>
                      <p className="mt-1 line-clamp-2 whitespace-pre-line text-[14px] leading-normal text-slate">{a.testo}</p>
                      <p className="mt-1 text-[13px] text-muted">
                        {a.annullato && <span className="font-medium text-danger">Annullato · </span>}
                        {a.scaricate} scaricate{a.inAttesa ? ` · ${a.inAttesa} in attesa` : ""}
                        {a.saltate ? ` · ${a.saltate} saltate` : ""}
                      </p>
                    </li>
                  ))}
                </ul>
                <div className={`${riga} border-t border-line2`}>
                  <span>Apri i messaggi nel dettaglio</span>
                  <Link href="/giacenza" className="flex min-h-9 items-center text-accent hover:underline">
                    Consumi ›
                  </Link>
                </div>
              </>
            )}
          </Sezione>
        </div>
      )}
    </div>
  );
}

function Titolo({ titolo, testo }: { titolo: string; testo: string }) {
  return (
    <header className="flex flex-col gap-1.5">
      <h1 className="text-[32px] font-semibold leading-tight tracking-[-0.02em]">{titolo}</h1>
      <p className="text-[15px] leading-normal text-muted">{testo}</p>
    </header>
  );
}

function Totale({ n, testo, colore = "text-ink" }: { n: number; testo: string; colore?: string }) {
  return (
    <div className="flex flex-col gap-0.5 p-4">
      <span className={`text-[24px] font-semibold leading-tight tabular-nums ${colore}`}>{n}</span>
      <span className="text-[13px] text-muted">{testo}</span>
    </div>
  );
}
