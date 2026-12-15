/**
 * Impression d'un document (spec du 03/10/2026, § 1 et § 2) : facture, avoir
 * ou reçu d'acompte, depuis ses valeurs figées (mêmes rangées que le PDF) ;
 * ticket de clôture de caisse, document interne sans compteur de duplicata.
 * Lecture du compteur, envoi et incrément se font d'un seul tenant (un envoi
 * à la fois dans le processus) : deux impressions simultanées du même
 * document donnent un original et un duplicata, jamais deux originaux.
 */
import { depositTicket } from "../caisse/acompte-routes.ts";
import { readDeposit } from "../caisse/acompte.ts";
import { readSlip, slipNumber, slipRows } from "../caisse/bon.ts";
import { closingRows, readClosing } from "../caisse/cloture.ts";
import { closingIdentity } from "../caisse/cloture-routes.ts";
import { invoiceTicket, readInvoice } from "../caisse/routes.ts";
import { cardRows } from "../crm/carte-ticket.ts";
import { ticketRows, type TicketDocument } from "../caisse/ticket.ts";
import { readPrintImage } from "../institut/logos.ts";
import { message, type Lang } from "../messages.ts";
import { getSetting } from "../settings.ts";
import type { StorageBinding } from "../storage.ts";
import { ticketBytes } from "./escpos.ts";
import { unpackPrintImage, type PrintImage } from "./image-logo.ts";
import { exclusive, sendToPrinter, type PrintFailure } from "./imprimante.ts";
import { qrImage } from "./qr.ts";

export type PrintKind = "invoice" | "credit" | "deposit" | "closing" | "slip";
export const PRINT_KINDS: readonly PrintKind[] = ["invoice", "credit", "deposit", "closing", "slip"];
/** Documents comptés (original puis duplicata) ; la clôture et le bon de prestation sont internes. */
export type CountedKind = Exclude<PrintKind, "closing" | "slip">;

export type DocumentPrint =
  | { ok: true; number: string; duplicate: boolean }
  | { ok: false; reason: PrintFailure | "introuvable" };

/** Document à imprimer, son numéro, sa table et son compteur ; `null` s'il n'existe pas ou n'est pas de ce type. */
async function load(storage: StorageBinding, doc: { kind: CountedKind; id: number }): Promise<{ ticket: TicketDocument; table: "invoices" | "deposits"; count: number } | null> {
  if (doc.kind === "deposit") {
    const deposit = storage.transaction!((db) => readDeposit(db, doc.id));
    if (!deposit) return null;
    return { ticket: depositTicket(deposit), table: "deposits", count: printCount(storage, "deposits", doc.id) };
  }
  const invoice = await readInvoice(doc.id);
  if (!invoice || invoice.kind !== (doc.kind === "credit" ? "credit_note" : "invoice")) return null;
  return { ticket: invoiceTicket(invoice), table: "invoices", count: printCount(storage, "invoices", doc.id) };
}

/** Impressions réussies d'un document (0 s'il n'a jamais été imprimé). */
export function printCount(storage: StorageBinding, table: "invoices" | "deposits", id: number): number {
  const row = storage.transaction!((db) => db.prepare("SELECT count FROM print_counts WHERE doc = ? AND doc_id = ?").get(table, id)) as { count: number } | undefined;
  return row?.count ?? 0;
}

/** Image du logo pour le ticket papier : seulement si la gérante l'a demandé et qu'elle est lisible ; jamais d'exception. */
export async function paperLogo(): Promise<PrintImage | null> {
  try {
    if ((await getSetting<boolean>("caisse.imprimer_logo")) !== true) return null;
    const packed = await readPrintImage();
    return packed ? unpackPrintImage(packed) : null;
  } catch {
    return null;
  }
}

/** Imprime le document sur l'imprimante de `address` ; ne lève jamais pour une panne d'imprimante. */
export function printDocument(storage: StorageBinding, doc: { kind: CountedKind; id: number }, address: string): Promise<DocumentPrint> {
  return exclusive(async () => {
    const found = await load(storage, doc);
    if (!found) return { ok: false, reason: "introuvable" } as const;
    const duplicate = found.count > 0;
    // La rangée logo n'existe que si l'image est utilisable : « Logo seul » ne retire jamais le nom sans image imprimée.
    const logo = await paperLogo();
    const bytes = ticketBytes(ticketRows(found.ticket, { logo: logo !== null }), { ...(duplicate ? { duplicate: message(found.ticket.lang, "ticket.duplicata") } : {}), logo });
    const sent = await sendToPrinter(address, bytes, { checkStatus: true });
    if (!sent.ok) return sent;
    storage.transaction!((db) => db.prepare("INSERT INTO print_counts (doc, doc_id, count) VALUES (?, ?, 1) ON CONFLICT (doc, doc_id) DO UPDATE SET count = count + 1").run(found.table, doc.id));
    return { ok: true, number: found.ticket.number, duplicate } as const;
  });
}

/**
 * Imprime le ticket de clôture `id` dans la langue `lang` de l'écran, comme son
 * PDF. Document interne : chaque impression est un original, rien n'est compté.
 */
export function printClosing(storage: StorageBinding, id: number, address: string, lang: Lang): Promise<DocumentPrint> {
  return exclusive(async () => {
    const closing = storage.transaction!((db) => readClosing(db, id));
    if (!closing) return { ok: false, reason: "introuvable" } as const;
    const logo = await paperLogo();
    const bytes = ticketBytes(closingRows(closing, await closingIdentity(), lang, { logo: logo !== null }), { logo });
    const sent = await sendToPrinter(address, bytes, { checkStatus: true });
    if (!sent.ok) return sent;
    return { ok: true, number: `${closing.day} n°\u00a0${closing.seq}`, duplicate: false } as const;
  });
}

/** Imprime le bon de prestation `id` dans la langue `lang` de l'écran. Document interne : rien n'est compté. */
export function printSlip(storage: StorageBinding, id: number, address: string, lang: Lang): Promise<DocumentPrint> {
  return exclusive(async () => {
    const slip = storage.transaction!((db) => readSlip(db, id));
    if (!slip) return { ok: false, reason: "introuvable" } as const;
    const logo = await paperLogo();
    const bytes = ticketBytes(slipRows(slip, await closingIdentity(), lang, { logo: logo !== null }), { logo });
    const sent = await sendToPrinter(address, bytes, { checkStatus: true });
    if (!sent.ok) return sent;
    return { ok: true, number: slipNumber(slip), duplicate: false } as const;
  });
}

/** Imprime la carte de fidélité d'une cliente (conception du 15/12/2026, § 4). Document interne : rien n'est compté. */
export function printCard(client: { name: string; card: string }, address: string, lang: Lang, now: number): Promise<{ ok: true } | { ok: false; reason: PrintFailure }> {
  return exclusive(async () => {
    const logo = await paperLogo();
    const rows = cardRows(client, await closingIdentity(), lang, now, { logo: logo !== null });
    return sendToPrinter(address, ticketBytes(rows, { logo, qr: qrImage(client.card) }), { checkStatus: true });
  });
}
