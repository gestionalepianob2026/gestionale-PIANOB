"use client";

import { useCallback, useEffect, useState } from "react";
import { IconCheck, IconClipboard, IconPlus, IconSettings, IconSpinner, IconTrash, IconUser } from "@/components/icons";
import { Card, PageHeader, ui } from "@/components/ui";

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

const btn = `${ui.btnSecondario} gap-1.5`;
const btnScuro = `${ui.btnPrimario} gap-1.5 px-3.5 py-2 text-[13px]`;

function Avviso({ msg }: { msg: Msg }) {
  if (!msg) return null;
  return (
    <p
      className={`mt-3 rounded-xl border px-3.5 py-2.5 text-[13px] font-medium ${
        msg.ok ? "border-ok/20 bg-ok/10 text-ok" : "border-danger/20 bg-danger/10 text-danger"
      }`}
    >
      {msg.testo}
    </p>
  );
}

function Pallino({ stato }: { stato: "ok" | "warn" | "ko" }) {
  const c = stato === "ok" ? "bg-ok" : stato === "warn" ? "bg-warn" : "bg-danger";
  return <span className={`inline-block size-2.5 shrink-0 rounded-full ${c}`} />;
}

export function ImpostazioniClient({
  botConfigurato,
  codiceIniziale,
  gruppiIniziali,
  attivita,
  totaliRighe,
}: {
  botConfigurato: boolean;
  codiceIniziale: string;
  gruppiIniziali: Gruppo[];
  attivita: Attivita[];
  totaliRighe: Record<string, number>;
}) {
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
    <div className="mx-auto flex w-full max-w-[760px] flex-col gap-6">
      <PageHeader
        icona={<IconSettings width={20} height={20} />}
        titolo="Impostazioni"
        sottotitolo={<>Riservate all&apos;amministratore.</>}
      />

      {/* --- STATO DEL BOT ------------------------------------------------ */}
      <Card
        icona={<IconSettings width={15} height={15} />}
        titolo="Bot Telegram"
        sottotitolo="I ragazzi scrivono i consumi nel gruppo e il magazzino si scarica da solo."
        destra={
          <button onClick={() => void aggiornaStato()} disabled={caricoStato} className={btn}>
            {caricoStato ? <IconSpinner width={14} height={14} /> : null} Ricontrolla
          </button>
        }
        corpo="px-5 pb-5 pt-1"
      >

        {!botConfigurato && (
          <p className="mt-3 rounded-xl border border-warn/25 bg-warnbg px-3.5 py-2.5 text-[13px] font-medium text-[#92400e]">
            Sul server mancano le variabili TELEGRAM_BOT_TOKEN e/o TELEGRAM_WEBHOOK_SECRET (almeno 16
            caratteri): impostale su Render (Environment) e rifai il deploy.
          </p>
        )}

        {caricoStato && !stato ? (
          <p className="mt-4 flex items-center gap-2 text-[13px] text-muted2">
            <IconSpinner width={14} height={14} /> Controllo il bot su Telegram…
          </p>
        ) : stato && !stato.raggiungibile ? (
          <p className="mt-4 flex items-center gap-2 text-[13px] font-medium text-danger">
            <Pallino stato="ko" /> {stato.errore}
          </p>
        ) : stato?.bot ? (
          <ul className="mt-4 flex flex-col divide-y divide-line2 rounded-xl border border-line text-[13px]">
            <li className="flex items-start gap-2.5 px-3.5 py-2.5 [&>span:first-child]:mt-[5px]">
              <Pallino stato="ok" />
              <span>
                Bot <b>@{stato.bot.username}</b> ({stato.bot.nome}) raggiungibile.
              </span>
            </li>
            <li className="flex items-start gap-2.5 px-3.5 py-2.5 [&>span:first-child]:mt-[5px]">
              <Pallino stato={webhookGiusto ? (erroreRecente ? "warn" : "ok") : "ko"} />
              <span className="min-w-0">
                {webhookGiusto ? (
                  <>Collegato a questo sito: i messaggi arrivano al gestionale.</>
                ) : wh?.url ? (
                  <>
                    Collegato a un <b>altro indirizzo</b>: <span className="break-all text-muted2">{wh.url}</span>. I
                    messaggi non arrivano qui finché non premi «Collega a questo sito».
                  </>
                ) : (
                  <>Non collegato a nessun sito: il bot non riceve i messaggi.</>
                )}
                {wh && wh.inCoda > 0 && (
                  <span className="block text-muted2">{wh.inCoda} messaggi in coda da consegnare.</span>
                )}
                {erroreRecente && (
                  <span className="block text-[#92400e]">
                    Ultimo errore di consegna ({fmtDataOra(wh!.ultimoErroreIl!)}): {erroreRecente}
                  </span>
                )}
                {webhookGiusto && manca && (
                  <span className="block text-[#92400e]">
                    Collegamento vecchio: premi «Collega a questo sito» per ricevere anche le uscite dai gruppi.
                  </span>
                )}
              </span>
            </li>
            <li className="flex items-start gap-2.5 px-3.5 py-2.5 [&>span:first-child]:mt-[5px]">
              <Pallino stato={stato.bot.leggeTutto ? "ok" : "warn"} />
              <span>
                {stato.bot.leggeTutto ? (
                  <>Legge tutti i messaggi del gruppo.</>
                ) : (
                  <>
                    <b>Privacy attiva:</b> nei gruppi il bot vede solo i comandi, non i consumi. Su Telegram apri
                    @BotFather → <code>/setprivacy</code> → scegli il bot → <b>Disable</b>. Poi togli e rimetti
                    il bot nel gruppo (oppure rendilo amministratore).
                  </>
                )}
              </span>
            </li>
            {!stato.bot.puoEntrareNeiGruppi && (
              <li className="flex items-start gap-2.5 px-3.5 py-2.5 [&>span:first-child]:mt-[5px]">
                <Pallino stato="ko" />
                <span>
                  Il bot non può essere aggiunto ai gruppi: @BotFather → <code>/setjoingroups</code> → Enable.
                </span>
              </li>
            )}
          </ul>
        ) : null}

        {stato?.raggiungibile && (
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              onClick={() => void azioneBot("collega", {}, "Bot collegato a questo sito.")}
              disabled={!!occupato || !botConfigurato || !sitoHttps}
              className={btnScuro}
              title={sitoHttps ? undefined : "Funziona solo dal sito online (HTTPS)"}
            >
              {occupato === "collega" ? <IconSpinner width={14} height={14} /> : <IconCheck width={14} height={14} />}
              {webhookGiusto ? "Ricollega" : "Collega a questo sito"}
            </button>
            {wh?.url && (
              <button
                onClick={() => {
                  if (confirm("Scollegare il bot? Smetterà di ricevere i messaggi di tutti i gruppi finché non lo ricolleghi."))
                    void azioneBot("scollega", {}, "Bot scollegato: non riceve più messaggi.");
                }}
                disabled={!!occupato}
                className={btn}
              >
                {occupato === "scollega" ? <IconSpinner width={14} height={14} /> : null} Scollega
              </button>
            )}
          </div>
        )}
        {stato?.raggiungibile && !sitoHttps && (
          <p className="mt-2 text-[12px] text-muted2">
            Stai usando il gestionale in locale ({stato.webhookAtteso ?? "indirizzo sconosciuto"}): Telegram può
            collegarsi solo al sito online in HTTPS. Da qui puoi comunque gestire i gruppi.
          </p>
        )}
        <Avviso msg={msgBot} />
      </Card>

      {/* --- COLLEGA UN GRUPPO -------------------------------------------- */}
      <Card
        icona={<IconPlus width={15} height={15} />}
        titolo="Collega un gruppo"
        sottotitolo={
          <>
            Il modo più semplice: genera un link, aprilo dal telefono, scegli il gruppo. Il bot entra e si
            attiva da solo. Il link vale una sola volta e scade dopo 30 minuti.
          </>
        }
        corpo="px-5 pb-5 pt-1"
      >

        {stato?.invito ? (
          <div className="mt-4 rounded-xl border border-brand-dark/50 bg-brand/15 p-3.5">
            <p className="text-[11.5px] font-semibold tracking-wide text-slate">
              LINK ATTIVO · scade alle{" "}
              {new Date(stato.invito.scade).toLocaleTimeString("it-IT", {
                timeZone: "Europe/Rome",
                hour: "2-digit",
                minute: "2-digit",
              })}
              {stato.invito.sostituisci ? " · sposta il bot (gli altri gruppi verranno disattivati)" : ""}
            </p>
            <p className="mt-1.5 break-all rounded-lg border border-line bg-white px-3 py-2 font-mono text-[12.5px]">{stato.invito.link}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <a href={stato.invito.link} target="_blank" rel="noopener noreferrer" className={btnScuro}>
                Apri in Telegram
              </a>
              <button onClick={() => void copia(stato.invito!.link)} className={btn}>
                {copiato ? "Copiato ✓" : "Copia link"}
              </button>
              <button onClick={() => void azioneBot("annullaInvito")} disabled={!!occupato} className={btn}>
                Annulla link
              </button>
              <button
                onClick={() => {
                  void ricaricaGruppi();
                  void aggiornaStato();
                }}
                className={btn}
              >
                Ho collegato il gruppo
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-4 flex flex-col gap-3">
            {gruppi.length > 0 && (
              <label className="flex items-start gap-2.5 text-[13px]">
                <input
                  type="checkbox"
                  checked={sostituisci}
                  onChange={(e) => setSostituisci(e.target.checked)}
                  className="mt-0.5 size-4 accent-ink"
                />
                <span>
                  <b>Sposta il bot</b> nel nuovo gruppo: disattiva {gruppi.length === 1 ? "il gruppo attuale" : `i ${gruppi.length} gruppi attuali`}{" "}
                  (riceveranno un avviso).
                </span>
              </label>
            )}
            <div>
              <button
                onClick={() => void azioneBot("invito", { sostituisci })}
                disabled={!!occupato || !stato?.raggiungibile}
                className={btnScuro}
              >
                {occupato === "invito" ? <IconSpinner width={14} height={14} /> : null}
                Genera link di collegamento
              </button>
            </div>
          </div>
        )}

        <details className="mt-5 rounded-xl border border-line bg-line2/40 px-3.5 py-2.5 open:bg-white">
          <summary className="cursor-pointer text-[13px] font-semibold text-slate hover:text-ink">
            In alternativa: parola d&apos;ordine (/attiva)
          </summary>
          <p className="mt-2 text-[12.5px] text-muted2">
            Aggiungi il bot al gruppo a mano e scrivi lì <code>/attiva PAROLA</code>. Se il bot è
            amministratore cancella subito il messaggio con la parola.
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input
              type={mostra ? "text" : "password"}
              value={codice}
              onChange={(e) => setCodice(e.target.value.replace(/\s/g, ""))}
              maxLength={40}
              autoComplete="off"
              placeholder="es. bancone2026"
              className={`${ui.input} min-w-0 w-auto flex-1`}
            />
            <button type="button" onClick={() => setMostra((m) => !m)} className={btn}>
              {mostra ? "Nascondi" : "Mostra"}
            </button>
            <button onClick={salvaCodice} disabled={saving || codice === salvato || codice.length < 4} className={btnScuro}>
              {saving ? <IconSpinner width={14} height={14} /> : <IconCheck width={14} height={14} />}
              Salva
            </button>
          </div>
          <p className="mt-2 text-[12px] text-muted2">
            Da 4 a 40 caratteri, senza spazi. Cambiarla non disattiva i gruppi già collegati.
          </p>
          <Avviso msg={msgCodice} />
        </details>
      </Card>

      {/* --- GRUPPI COLLEGATI --------------------------------------------- */}
      <Card
        icona={<IconUser width={15} height={15} />}
        titolo="Gruppi collegati"
        destra={
          <span className="rounded-full bg-ink px-2.5 py-1 text-[12px] font-semibold text-brand">
            {gruppi.length} {gruppi.length === 1 ? "gruppo attivo" : "gruppi attivi"}
          </span>
        }
      >
        {gruppi.length === 0 ? (
          <p className="rounded-xl border border-dashed border-line bg-line2/40 px-4 py-5 text-center text-[13px] text-muted2">
            Nessun gruppo collegato: il bot non scarica nulla. Usa «Genera link di collegamento» qui sopra.
          </p>
        ) : (
          <ul className="flex flex-col gap-3">
            {gruppi.map((g) => (
              <li key={g.id} className="rounded-xl border border-line bg-line2/30 p-3.5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-[14px] font-semibold">{g.titolo ?? "Chat senza nome"}</p>
                    <p className="text-[11.5px] text-muted2">
                      collegato il {new Date(g.createdAt).toLocaleDateString("it-IT", { timeZone: "Europe/Rome" })} ·{" "}
                      {g.messaggi} {g.messaggi === 1 ? "messaggio" : "messaggi"} di consumi
                      {g.ultimoMessaggio ? ` · ultimo ${fmtDataOra(g.ultimoMessaggio)}` : ""} · ID {g.chatId}
                    </p>
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button onClick={() => void azioneGruppo(g, "prova")} disabled={!!occupato} className={btn}>
                    {occupato === `prova:${g.id}` ? <IconSpinner width={14} height={14} /> : null}
                    Messaggio di prova
                  </button>
                  <button onClick={() => void azioneGruppo(g, "aggiorna")} disabled={!!occupato} className={btn}>
                    {occupato === `aggiorna:${g.id}` ? <IconSpinner width={14} height={14} /> : null}
                    Verifica
                  </button>
                  <button
                    onClick={() => setConferma({ g, esci: false })}
                    disabled={!!occupato}
                    className={`${btn} hover:!text-danger`}
                  >
                    Disattiva
                  </button>
                  <button
                    onClick={() => setConferma({ g, esci: true })}
                    disabled={!!occupato}
                    className={`${btn} !border-danger/30 !text-danger hover:!bg-danger/5`}
                  >
                    {occupato === `del:${g.id}` ? <IconSpinner width={14} height={14} /> : <IconTrash width={14} height={14} />}
                    Elimina ed esci dal gruppo
                  </button>
                </div>
                {conferma?.g.id === g.id && (
                  <div className="mt-3 rounded-xl border border-danger/20 bg-danger/5 p-3 text-[13px]">
                    <p>
                      {conferma.esci
                        ? "Il gruppo viene scollegato e il bot esce dal gruppo Telegram. Lo storico degli scarichi resta nel gestionale."
                        : "Il bot resta nel gruppo ma non scarica più nulla finché non lo riattivi."}
                    </p>
                    <div className="mt-2 flex gap-2">
                      <button
                        onClick={() => void disattiva(g, conferma.esci)}
                        className="rounded-lg bg-danger px-3 py-1.5 text-[12.5px] font-semibold text-white transition hover:bg-danger/90"
                      >
                        Conferma
                      </button>
                      <button onClick={() => setConferma(null)} className="rounded-lg border border-line bg-white px-3 py-1.5 text-[12.5px] font-semibold text-slate transition hover:text-ink">
                        Annulla
                      </button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        <Avviso msg={msgGruppi} />
        <p className="mt-4 text-[12px] text-muted2">
          Se qualcuno toglie il bot da un gruppo, il gruppo si disattiva da solo. Anche nel gruppo si può scrivere{" "}
          <code>/disattiva</code>.
        </p>
      </Card>

      {/* --- ATTIVITÀ ----------------------------------------------------- */}
      <Card
        icona={<IconClipboard width={15} height={15} />}
        titolo="Ultima attività del bot"
        sottotitolo={
          <>
            Totale righe: {totaliRighe.APPLICATA ?? 0} scaricate · {totaliRighe.IN_ATTESA ?? 0} in attesa di scelta ·{" "}
            {totaliRighe.SALTATA ?? 0} saltate · {totaliRighe.ANNULLATA ?? 0} annullate
          </>
        }
        corpo="px-5 pb-4 pt-1"
      >
        {attivita.length === 0 ? (
          <p className="mt-3 rounded-xl border border-dashed border-line bg-line2/40 px-4 py-5 text-center text-[13px] text-muted2">Nessun messaggio di consumi ricevuto finora.</p>
        ) : (
          <ul className="mt-3 flex flex-col divide-y divide-line2">
            {attivita.map((a) => (
              <li key={a.id} className="py-2.5">
                <div className="flex flex-wrap items-center gap-x-2 text-[11.5px] text-muted2">
                  <span className="font-semibold text-muted">{a.mittente ?? "?"}</span>
                  <span>· {a.gruppo}</span>
                  <span>· {fmtDataOra(a.createdAt)}</span>
                  {a.annullato && <span className="font-semibold text-danger">· ANNULLATO</span>}
                </div>
                <p className="mt-0.5 line-clamp-2 whitespace-pre-line text-[13px]">{a.testo}</p>
                <p className="mt-0.5 text-[11.5px] text-muted2">
                  {a.scaricate} scaricate{a.inAttesa ? ` · ${a.inAttesa} in attesa` : ""}
                  {a.saltate ? ` · ${a.saltate} saltate` : ""}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
