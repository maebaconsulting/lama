/**
 * Ticket de la carte de fidélité (conception du 15/12/2026, § 4) : logo,
 * institut, titre, nom de la cliente, QR code, code en gras double taille,
 * consigne et date. Aucun solde de points : il change à chaque visite.
 */
import { formatCardCode } from "../../shared/carte.ts";
import { printable, ticketDate, type TicketRow, type TicketStyle } from "../caisse/ticket.ts";
import { marquerFormation } from "../formation/marque.ts";
import { message, type Lang, type MessageKey } from "../messages.ts";

/** Rangées du ticket ; `options.logo` : le logo de l'institut est imprimé (même règle que le bon de prestation). */
export function cardRows(
  client: { name: string; card: string },
  identity: { nom?: unknown; marque_documents?: unknown },
  lang: Lang,
  now: number,
  options: { logo?: boolean } = {},
): TicketRow[] {
  const t = (key: MessageKey, values?: Record<string, string | number>) => message(lang, key, values);
  const rows: TicketRow[] = [];
  const text = (value: string, style: TicketStyle) => {
    if (value.trim()) rows.push({ type: "text", text: printable(value), style, align: "center" });
  };
  const name = typeof identity.nom === "string" ? identity.nom : "";
  if (options.logo) rows.push({ type: "logo" });
  if (!(options.logo === true && identity.marque_documents === "logo")) text(name, "nom");
  rows.push({ type: "rule" });
  text(t("ticket.carte_titre"), "titre");
  text(client.name, "corps");
  rows.push({ type: "qr" });
  text(formatCardCode(client.card), "code");
  rows.push({ type: "rule" });
  text(t("ticket.carte_consigne"), "mention");
  text(t("ticket.carte_date", { date: ticketDate(now) }), "detail");
  text(t("ticket.propulse"), "mention");
  return marquerFormation(rows, lang);
}
