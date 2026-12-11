import { useState } from "preact/hooks";
import { api, ApiError } from "../../api";
import { useAuth } from "../../auth-context";
import { useApp } from "../../context";
import { useLoad } from "../../hooks/use-load";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useI18n } from "@/i18n/provider";
import { pickText } from "@/lib/bilingual";
import { canCancelSlip, slipGroups, slipLineRows } from "@/lib/bons";
import type { SaleSettings, Slip } from "@/lib/caisse-types";
import { formatInstantTime } from "@/lib/format";
import type { PrintOutcome } from "@/lib/impression";
import { canSell } from "@/lib/roles";
import { pathFor } from "@/lib/routes";
import { slipSource } from "@/lib/ticket-pdf";
import { newRequestId } from "@/lib/ticket";
import type { Appointment } from "../../types";
import { BoutonsTicket } from "./boutons-ticket";

/** Adresse de la vente qui encaisse un bon : celle de son rendez-vous, sinon la vente de comptoir ouverte sur le bon (`bon-12`). */
function useChargeSlip() {
  const { navigate } = useApp();
  const { lang } = useI18n();
  return (slip: Slip) => navigate(pathFor("vente", lang, slip.appointment_id ?? `bon-${slip.id}`));
}

/** Annulation d'un bon en attente : motif obligatoire (3 à 200 caractères), gardé avec le bon et inscrit au journal. */
function AnnulerBon({ slip, onClose, onDone }: { slip: Slip; onClose: () => void; onDone: () => void }) {
  const { t } = useI18n();
  const [reason, setReason] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid = [...reason.trim()].length >= 3;
  const id = `bon-motif-${slip.id}`;

  const send = async () => {
    setSending(true);
    setError(null);
    try {
      await api("POST", `/api/cash/slips/${slip.id}/cancel`, { reason: reason.trim() });
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("erreur.reseau"));
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="space-y-3 border-t border-filet pt-3">
      <div className="space-y-1.5">
        <Label htmlFor={id}>{t("bons.motif")}</Label>
        <Textarea id={id} rows={2} maxLength={200} value={reason} placeholder={t("bons.motif_exemple")} aria-describedby={`${id}-aide`} onInput={(e: Event) => setReason((e.currentTarget as HTMLTextAreaElement).value)} />
        <p id={`${id}-aide`} className="text-sm text-muted-foreground">{t("bons.motif_aide")}</p>
      </div>
      {error && <p role="alert" className="rounded-sm border border-encre-rouge p-3 text-sm text-encre-rouge">{error}</p>}
      <div className="grid gap-2 sm:grid-cols-2">
        <Button variant="outline" className="min-h-12 border-encre-rouge text-encre-rouge" disabled={!valid || sending} onClick={send}>{sending ? t("commun.enregistrement") : t("bons.confirmer_annulation")}</Button>
        <Button variant="ghost" className="min-h-12" disabled={sending} onClick={onClose}>{t("bons.garder")}</Button>
      </div>
    </div>
  );
}

/**
 * Un bon de prestation : numéro du jour, heure et cliente, prestations avec leur praticienne (sans prix), son
 * sort (facture, ou motif de l'annulation), « Imprimer » et « Télécharger » ; en attente, « Encaisser » et,
 * pour qui le serveur l'accepte, « Annuler le bon ».
 */
export function CarteBon({ slip, cancellable, chargeable = true, outcome, onChanged }: { slip: Slip; cancellable: boolean; chargeable?: boolean; outcome?: PrintOutcome; onChanged?: () => void }) {
  const { t, lang } = useI18n();
  const charge = useChargeSlip();
  const [cancelling, setCancelling] = useState(false);
  return (
    <article className="space-y-3 rounded-sm border border-filet bg-card p-4">
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="font-serif text-xl leading-tight">{t("bons.numero", { numero: slip.seq })}</h3>
        <p className="min-w-0 text-sm text-muted-foreground">{t("bons.detail", { heure: formatInstantTime(slip.issued_at, lang), cliente: slip.client_name ?? "" })}</p>
      </header>
      <ul className="space-y-1 text-sm">
        {slipLineRows(slip).map((row) => (
          <li key={row.line.id} className={row.supplement ? "pl-4 text-muted-foreground" : undefined}>
            {row.supplement
              ? `+ ${pickText(lang, row.line.label_fr, row.line.label_en)}${row.line.quantity > 1 ? ` × ${row.line.quantity}` : ""}`
              : t("bons.ligne", { prestation: pickText(lang, row.line.label_fr, row.line.label_en), praticienne: row.line.staff_name })}
          </li>
        ))}
      </ul>
      {slip.status === "invoiced" && <p className="chiffres text-sm">{t("bons.facture", { numero: slip.invoice_number ?? "" })}</p>}
      {slip.status === "cancelled" && (
        <p className="break-words text-sm text-encre-rouge">
          {slip.cancelled_by_name ? t("bons.annule_par", { nom: slip.cancelled_by_name, motif: slip.cancel_reason }) : t("bons.annule_motif", { motif: slip.cancel_reason })}
        </p>
      )}
      <BoutonsTicket source={slipSource(slip)} direct={{ kind: "slip", id: slip.id }} outcome={outcome} />
      {slip.status === "open" && !cancelling && (chargeable || cancellable) && (
        <div className="grid gap-2 sm:grid-cols-2">
          {chargeable && <Button className="min-h-12" onClick={() => charge(slip)}>{t("bons.encaisser")}</Button>}
          {cancellable && <Button variant="outline" className="min-h-12" onClick={() => setCancelling(true)}>{t("bons.annuler")}</Button>}
        </div>
      )}
      {slip.status === "open" && cancelling && <AnnulerBon slip={slip} onClose={() => setCancelling(false)} onDone={() => { setCancelling(false); onChanged?.(); }} />}
    </article>
  );
}

/** Bons d'un jour dans la caisse du jour, face aux encaissements : en attente d'abord, puis encaissés, puis annulés. */
export function SectionBons({ slips, settings, onChanged }: { slips: Slip[]; settings: SaleSettings | null; onChanged: () => void }) {
  const { t } = useI18n();
  const { account } = useAuth();
  const cancellable = canCancelSlip(account.role, settings);
  const groups = slipGroups(slips);
  return (
    <section aria-labelledby="caisse-bons" className="space-y-3">
      <h2 id="caisse-bons" className="etiquette text-encre-grise">{t("bons.titre")}</h2>
      {slips.length === 0 && <p className="text-sm text-muted-foreground">{t("bons.aucun")}</p>}
      {groups.map((g) => (
        <div key={g.status} className="space-y-2">
          <h3 className="text-sm text-muted-foreground">{t(g.status === "open" ? "bons.en_attente" : g.status === "invoiced" ? "bons.encaisses" : "bons.annules")} · {g.slips.length}</h3>
          {g.slips.map((slip) => <CarteBon key={slip.id} slip={slip} cancellable={cancellable} onChanged={onChanged} />)}
        </div>
      ))}
    </section>
  );
}

/**
 * Bon d'un rendez-vous, dans sa fiche (gérante et réception, option active) : « Émettre le bon » tant qu'il
 * n'en a pas en attente, sinon le bon en attente avec « Imprimer » et « Télécharger ». Rien pour un
 * rendez-vous annulé ou déjà payé.
 */
export function BonRdv({ apt }: { apt: Appointment }) {
  const { t } = useI18n();
  const { account } = useAuth();
  const seller = canSell(account.role);
  const settings = useLoad(() => (seller ? api<SaleSettings>("GET", "/api/sales/settings") : Promise.resolve(null)), ["settings"]);
  const active = seller && settings.data?.slips === true && apt.status !== "cancelled" && !apt.paid;
  const pending = useLoad(() => (seller ? api<{ slips: Slip[] }>("GET", `/api/cash/slips?appointment_id=${apt.id}`).then((r) => r.slips[0] ?? null) : Promise.resolve(null)), ["invoices"]);
  // Identifiant d'envoi gardé tant que l'émission n'a pas abouti (double appui, réponse perdue), renouvelé après un bon émis :
  // sans cela, un second bon demandé après l'annulation du premier rejouerait le bon annulé.
  const [requestId, setRequestId] = useState(() => newRequestId());
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<PrintOutcome | undefined>(undefined);

  const emit = async () => {
    setSending(true);
    setError(null);
    try {
      const done = await api<{ slip: Slip } & PrintOutcome>("POST", "/api/cash/slips", { request_id: requestId, appointment_id: apt.id, ...(settings.data?.printer ? { print: true } : {}) });
      setOutcome({ printed: done.printed, print_error: done.print_error });
      setRequestId(newRequestId());
      await pending.reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("erreur.reseau"));
    } finally {
      setSending(false);
    }
  };

  if (!seller) return null;
  const slip = pending.data ?? null;
  if (slip) {
    return (
      <section aria-label={t("bons.rdv_en_attente", { numero: slip.seq })} className="space-y-2">
        <p className="etiquette text-encre-grise">{t("bons.rdv_en_attente", { numero: slip.seq })}</p>
        <CarteBon key={`${slip.id}-${outcome ? "emis" : "lu"}`} slip={slip} chargeable={false} cancellable={canCancelSlip(account.role, settings.data)} outcome={outcome} onChanged={() => void pending.reload()} />
      </section>
    );
  }
  if (!active) return null;
  return (
    <div className="space-y-2">
      <Button size="lg" variant="outline" className="w-full" disabled={sending} onClick={emit}>{sending ? t("bons.emission") : t("bons.emettre")}</Button>
      {error && <p role="alert" className="rounded-sm border border-encre-rouge p-3 text-sm text-encre-rouge">{error}</p>}
    </div>
  );
}

/** Après l'émission d'un bon au comptoir : son numéro, à qui le remettre, « Imprimer » et « Télécharger », puis « Nouveau ticket ». */
export function BonEmis({ slip, outcome, onNew, onHome }: { slip: Slip; outcome?: PrintOutcome; onNew: () => void; onHome: () => void }) {
  const { t } = useI18n();
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto p-4 sm:p-6">
      <section aria-labelledby="bon-emis" className="w-full max-w-md space-y-5 py-6">
        <div className="space-y-2 border-b border-filet pb-5 text-center">
          <p id="bon-emis" className="etiquette text-encre-grise">{t("bons.emis")}</p>
          <p className="text-sm text-muted-foreground">{t("bons.a_remettre")}</p>
        </div>
        <CarteBon slip={slip} chargeable={false} cancellable={false} outcome={outcome} />
        <div className="grid gap-2">
          <Button className="h-16 w-full text-base" onClick={onNew}>{t("bons.nouveau_ticket")}</Button>
          <Button variant="outline" className="w-full" onClick={onHome}>{t("caisse.retour_aujourdhui")}</Button>
        </div>
      </section>
    </div>
  );
}
