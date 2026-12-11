/**
 * Bons de prestation côté écran (option de la caisse), fonctions pures testées sous Node :
 * groupes de la caisse du jour, lignes d'un bon dans l'ordre d'affichage, droit d'annuler,
 * bon ouvert par l'adresse de la vente.
 */
import type { Role } from "./auth-types.ts";
import type { SaleSettings, Slip, SlipLine, SlipStatus } from "./caisse-types.ts";

const ORDER: SlipStatus[] = ["open", "invoiced", "cancelled"];

/** Bons d'un jour par état, dans l'ordre de l'écran (en attente, encaissés, annulés) ; un état sans bon n'a pas de groupe. */
export function slipGroups(slips: Slip[]): { status: SlipStatus; slips: Slip[] }[] {
  return ORDER.map((status) => ({ status, slips: slips.filter((s) => s.status === status) })).filter((g) => g.slips.length > 0);
}

/** Lignes d'un bon dans l'ordre d'affichage : chaque prestation suivie de ses suppléments (`supplement: true`). */
export function slipLineRows(slip: Pick<Slip, "lines">): { line: SlipLine; supplement: boolean }[] {
  const out: { line: SlipLine; supplement: boolean }[] = [];
  for (const line of slip.lines.filter((l) => l.parent_line_id === null)) {
    out.push({ line, supplement: false });
    for (const sup of slip.lines.filter((l) => l.parent_line_id === line.id)) out.push({ line: sup, supplement: true });
  }
  return out;
}

/** Annuler un bon : la gérante toujours ; la réception si la gérante l'a permis (`slips_cancel_reception`), comme le serveur. */
export function canCancelSlip(role: Role, settings: Pick<SaleSettings, "slips_cancel_reception"> | null): boolean {
  return role === "manager" || (role === "reception" && settings?.slips_cancel_reception === true);
}

/** Bon désigné par l'adresse de la vente (`/vente/bon-12`) : son identifiant, sinon `null`. */
export function slipIdOf(routeId: string | null): number | null {
  const found = routeId === null ? null : /^bon-([1-9]\d{0,9})$/.exec(routeId);
  return found ? Number(found[1]) : null;
}

/** Nombre de bons encore en attente (phrase du formulaire de clôture). */
export function pendingSlips(slips: Slip[] | undefined): number {
  return (slips ?? []).filter((s) => s.status === "open").length;
}
