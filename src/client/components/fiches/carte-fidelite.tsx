/**
 * Carte de fidélité sur ticket (conception du 15/12/2026, § 2 et § 3) :
 * « Carte de fidélité » crée le code de la cliente s'il manque, puis imprime
 * le ticket (le même code à chaque réimpression) ; « Remplacer le code »
 * (fiche seulement, après confirmation) en tire un nouveau, l'ancien ne
 * retrouve plus la cliente. Le code est gardé même si l'impression échoue.
 */
import { useState } from "preact/hooks";
import { api, ApiError } from "../../api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useI18n } from "@/i18n/provider";
import { formatCardCode } from "../../../shared/carte";
import { Erreur } from "../champ";

interface CardResponse { card: string; created: boolean; printed?: true; print_error?: string }

export function BoutonCarteFidelite({ clientId, remplacer, onChange }: {
  clientId: number;
  /** Lien « Remplacer le code » : sur la fiche seulement. */
  remplacer: boolean;
  /** Appelé quand le code de la cliente a changé (création ou remplacement), pour relire la fiche. */
  onChange?: () => void;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  const send = async (body: { replace?: true }) => {
    if (busy) return;
    setBusy(true);
    setDone(null);
    setError(null);
    try {
      const res = await api<CardResponse>("POST", `/api/clients/${clientId}/card`, body);
      const code = formatCardCode(res.card);
      if (res.print_error) setError(t("carte.non_imprimee", { code, raison: res.print_error }));
      else setDone(t("carte.imprimee", { code }));
      if (res.created) onChange?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("erreur.reseau"));
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <Button variant="outline" disabled={busy} onClick={() => void send({})}>{t("carte.bouton")}</Button>
        {remplacer && <Button variant="link" className="px-0" disabled={busy} onClick={() => setConfirming(true)}>{t("carte.remplacer")}</Button>}
      </div>
      {done && <p role="status" className="text-sm text-muted-foreground">{done}</p>}
      <Erreur message={error} />
      {confirming && (
        <Dialog open onOpenChange={() => setConfirming(false)}>
          <DialogContent className="md:max-w-md">
            <DialogHeader>
              <DialogTitle>{t("carte.remplacer_titre")}</DialogTitle>
              <DialogDescription>{t("carte.remplacer_aide")}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setConfirming(false)}>{t("commun.annuler")}</Button>
              <Button type="button" disabled={busy} onClick={() => void send({ replace: true })}>{t("carte.remplacer")}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
