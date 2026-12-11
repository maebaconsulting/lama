/**
 * Bons de prestation (option de la caisse, `caisse.bons`, désactivée par
 * défaut) : l'accueil émet un bon pour chaque prestation, depuis un
 * rendez-vous ou au comptoir, la cliente le remet à la praticienne. Le bon
 * reste « en attente » jusqu'à son encaissement (la facture le solde) ou son
 * annulation motivée ; la caisse du jour et le ticket de clôture confrontent
 * les bons aux encaissements. Fonctions synchrones sur la base (`Database`),
 * appelées dans `StorageBinding.transaction`.
 */
import type { Database } from "../storage.ts";
import { message, type Lang, type MessageKey } from "../messages.ts";
import { doualaDay } from "../../shared/caisse.ts";
import { marquerFormation } from "../formation/marque.ts";
import { SUPPLEMENT_PREFIX, calendarDate, printable, ticketTime, type TicketRow, type TicketStyle } from "./ticket.ts";
import { parseSaleRequest, priceSale, SaleError, type SaleRequest, type SaleSettings } from "./vente.ts";

export type SlipStatus = "open" | "invoiced" | "cancelled";

export interface SlipLine {
  id: number;
  kind: "service" | "product" | "libre";
  ref_id: number | null;
  label_fr: string;
  label_en: string;
  quantity: number;
  /** Prix saisi d'un supplément libre, reporté à l'encaissement ; `null` pour un article du catalogue. */
  libre_price: number | null;
  staff_id: number | null;
  staff_name: string;
  parent_line_id: number | null;
}

export interface Slip {
  id: number;
  day: string;
  seq: number;
  issued_at: number;
  account_name: string | null;
  client_id: number;
  client_name: string | null;
  appointment_id: number | null;
  status: SlipStatus;
  invoice_id: number | null;
  invoice_number: string | null;
  cancelled_at: number | null;
  cancelled_by_name: string | null;
  cancel_reason: string;
  lines: SlipLine[];
}

/** Demande d'émission : depuis un rendez-vous (tout vient de sa fiche), ou au comptoir (cliente et lignes du ticket). */
export type SlipRequest =
  | { request_id: string; appointment_id: number }
  | { request_id: string; appointment_id: null; sale: SaleRequest };

const REQUEST_ID = /^[A-Za-z0-9-]{8,64}$/;
const isId = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0;

/** Réglages neutres pour contrôler les lignes d'un bon comme celles d'une vente (références, suppléments), sans montant. */
const NO_SALE: SaleSettings = { vat: { active: false, rate: 0 }, discounts: false, discountCap: 0, tips: false, methods: [] };

/** Lit et vérifie la forme de la demande (`POST /api/cash/slips`) ; lève une `SaleError` 400 sinon. */
export function parseSlipRequest(input: unknown): SlipRequest {
  const body = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  if (typeof body.request_id !== "string" || !REQUEST_ID.test(body.request_id)) throw new SaleError(400, "vente.requete");
  if (body.appointment_id !== undefined && body.appointment_id !== null) {
    if (!isId(body.appointment_id)) throw new SaleError(400, "vente.rdv_inconnu");
    return { request_id: body.request_id, appointment_id: body.appointment_id };
  }
  // Au comptoir : mêmes lignes qu'une vente (prestations et leurs suppléments), sans remise, pourboire ni versement.
  const sale = parseSaleRequest({ request_id: body.request_id, client_id: body.client_id, lines: body.lines, payments: [] });
  if (sale.client_id === null) throw new SaleError(400, "vente.cliente_obligatoire");
  if (sale.lines.some((l) => l.quantity > 99)) throw new SaleError(400, "vente.ligne_invalide");
  if (sale.lines.some((l) => l.kind === "product" && l.parent === null)) throw new SaleError(400, "bon.produit");
  if (sale.lines.some((l) => l.parent === null && l.staff_id === null)) throw new SaleError(400, "bon.praticienne");
  return { request_id: body.request_id, appointment_id: null, sale };
}

type Row = Record<string, unknown>;
const one = (db: Database, sql: string, ...params: (string | number | null)[]) => db.prepare(sql).get(...params) as Row | undefined;

interface NewLine {
  kind: SlipLine["kind"];
  ref_id: number | null;
  label_fr: string;
  label_en: string;
  quantity: number;
  libre_price: number | null;
  staff_id: number | null;
  /** Indice de la prestation dans la liste, pour un supplément. */
  parent: number | null;
}

/** Lignes d'un bon de comptoir : celles de la vente, contrôlées comme elle (catalogue, praticiennes, suppléments permis). */
function counterLines(db: Database, sale: SaleRequest): NewLine[] {
  return priceSale(db, sale, NO_SALE).lines.map((l): NewLine => ({
    kind: l.kind, ref_id: l.ref_id, label_fr: l.label_fr, label_en: l.label_en, quantity: l.quantity,
    libre_price: l.kind === "libre" ? l.unit_price : null, staff_id: l.staff_id, parent: l.parent,
  }));
}

/** Lignes d'un bon de rendez-vous : ses prestations et leurs suppléments, à la praticienne du rendez-vous. */
function appointmentLines(db: Database, appointmentId: number, staffId: number): NewLine[] {
  const services = db.prepare(
    `SELECT aps.id, aps.service_id, s.name, s.name_en FROM appointment_services aps JOIN services s ON s.id = aps.service_id
      WHERE aps.appointment_id = ? ORDER BY aps.id`,
  ).all(appointmentId) as Row[];
  const supplements = db.prepare(
    `SELECT x.appointment_service_id, x.kind, x.ref_id, x.label_fr, x.label_en, x.quantity, x.price
       FROM appointment_supplements x JOIN appointment_services aps ON aps.id = x.appointment_service_id
      WHERE aps.appointment_id = ? ORDER BY x.appointment_service_id, x.position, x.id`,
  ).all(appointmentId) as Row[];
  const lines: NewLine[] = [];
  for (const svc of services) {
    const parent = lines.length;
    lines.push({ kind: "service", ref_id: Number(svc.service_id), label_fr: String(svc.name ?? ""), label_en: String(svc.name_en ?? ""), quantity: 1, libre_price: null, staff_id: staffId, parent: null });
    for (const x of supplements.filter((s) => s.appointment_service_id === svc.id)) {
      const kind = x.kind as SlipLine["kind"];
      lines.push({
        kind, ref_id: kind === "libre" ? null : Number(x.ref_id), label_fr: String(x.label_fr ?? ""), label_en: String(x.label_en ?? ""),
        quantity: Number(x.quantity), libre_price: kind === "libre" ? Number(x.price) : null, staff_id: staffId, parent,
      });
    }
  }
  return lines;
}

/** Numéro d'un bon tel qu'on le dit : « n° 3 » du jour. */
export function slipNumber(slip: { day: string; seq: number }): string {
  return `${slip.day} n°\u00a0${slip.seq}`;
}

/**
 * Émet un bon, dans la transaction ouverte par l'appelant : même `request_id`,
 * le bon existant (`replay`). Depuis un rendez-vous : refusé s'il est annulé,
 * déjà encaissé, sans praticienne, sans prestation, ou s'il a déjà un bon en
 * attente. Au comptoir : cliente et praticiennes obligatoires, prestations et
 * suppléments contrôlés comme pour une vente. Le numéro suit ceux du jour.
 */
export function issueSlip(db: Database, req: SlipRequest, ctx: { now: number; accountId: number }): { id: number; replay: boolean } {
  const existing = one(db, "SELECT id FROM service_slips WHERE request_id = ?", req.request_id);
  if (existing) return { id: Number(existing.id), replay: true };
  let clientId: number;
  let lines: NewLine[];
  if (req.appointment_id !== null) {
    const apt = one(db, "SELECT client_id, staff_id, status FROM appointments WHERE id = ?", req.appointment_id);
    if (!apt) throw new SaleError(400, "vente.rdv_inconnu");
    if (apt.status === "cancelled") throw new SaleError(409, "bon.rdv_annule");
    const paid = one(db, "SELECT i.number FROM invoices i JOIN invoice_balance b ON b.invoice_id = i.id WHERE i.appointment_id = ? AND b.cancelled = 0", req.appointment_id);
    if (paid) throw new SaleError(409, "vente.rdv_deja_paye", { numero: String(paid.number) });
    const pending = one(db, "SELECT day, seq FROM service_slips WHERE appointment_id = ? AND status = 'open'", req.appointment_id);
    if (pending) throw new SaleError(409, "bon.deja", { numero: Number(pending.seq), date: calendarDate(String(pending.day)) });
    if (apt.staff_id === null || apt.staff_id === undefined) throw new SaleError(400, "bon.praticienne");
    clientId = Number(apt.client_id);
    lines = appointmentLines(db, req.appointment_id, Number(apt.staff_id));
  } else {
    clientId = req.sale.client_id!;
    lines = counterLines(db, req.sale);
  }
  if (!lines.some((l) => l.kind === "service" && l.parent === null)) throw new SaleError(400, "bon.vide");
  const day = doualaDay(ctx.now);
  const seq = Number((one(db, "SELECT COUNT(*) AS n FROM service_slips WHERE day = ?", day) as Row).n) + 1;
  const info = db.prepare("INSERT INTO service_slips (day, seq, issued_at, account_id, client_id, appointment_id, request_id) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(day, seq, ctx.now, ctx.accountId, clientId, req.appointment_id, req.request_id);
  const id = Number(info.lastInsertRowid);
  const add = db.prepare(
    "INSERT INTO service_slip_lines (slip_id, kind, ref_id, label_fr, label_en, quantity, libre_price, staff_id, staff_name, parent_line_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const names = new Map<number, string>();
  const staffName = (staffId: number | null) => {
    if (staffId === null) return "";
    if (!names.has(staffId)) names.set(staffId, String(one(db, "SELECT name FROM staff WHERE id = ?", staffId)?.name ?? ""));
    return names.get(staffId)!;
  };
  const lineIds: number[] = [];
  for (const line of lines) {
    const written = add.run(id, line.kind, line.ref_id, line.label_fr, line.label_en, line.quantity, line.libre_price, line.staff_id, staffName(line.staff_id), line.parent === null ? null : lineIds[line.parent]);
    lineIds.push(Number(written.lastInsertRowid));
  }
  return { id, replay: false };
}

const SLIP_SQL = `SELECT s.*, a.display_name AS account_name, c.name AS client_name, i.number AS invoice_number, x.display_name AS cancelled_by_name
  FROM service_slips s
  LEFT JOIN accounts a ON a.id = s.account_id
  LEFT JOIN clients c ON c.id = s.client_id
  LEFT JOIN invoices i ON i.id = s.invoice_id
  LEFT JOIN accounts x ON x.id = s.cancelled_by`;

function slipOf(db: Database, row: Row): Slip {
  const lines = (db.prepare("SELECT id, kind, ref_id, label_fr, label_en, quantity, libre_price, staff_id, staff_name, parent_line_id FROM service_slip_lines WHERE slip_id = ? ORDER BY id").all(Number(row.id)) as Row[])
    .map((l): SlipLine => ({
      id: Number(l.id), kind: l.kind as SlipLine["kind"], ref_id: l.ref_id === null ? null : Number(l.ref_id), label_fr: String(l.label_fr), label_en: String(l.label_en ?? ""),
      quantity: Number(l.quantity), libre_price: l.libre_price === null ? null : Number(l.libre_price), staff_id: l.staff_id === null ? null : Number(l.staff_id),
      staff_name: String(l.staff_name ?? ""), parent_line_id: l.parent_line_id === null ? null : Number(l.parent_line_id),
    }));
  return {
    id: Number(row.id), day: String(row.day), seq: Number(row.seq), issued_at: Number(row.issued_at), account_name: (row.account_name as string | null) ?? null,
    client_id: Number(row.client_id), client_name: (row.client_name as string | null) ?? null, appointment_id: row.appointment_id === null ? null : Number(row.appointment_id),
    status: row.status as SlipStatus, invoice_id: row.invoice_id === null ? null : Number(row.invoice_id), invoice_number: (row.invoice_number as string | null) ?? null,
    cancelled_at: row.cancelled_at === null ? null : Number(row.cancelled_at), cancelled_by_name: (row.cancelled_by_name as string | null) ?? null,
    cancel_reason: String(row.cancel_reason ?? ""), lines,
  };
}

/** Un bon avec ses lignes ; `null` s'il n'existe pas. */
export function readSlip(db: Database, id: number): Slip | null {
  const row = one(db, `${SLIP_SQL} WHERE s.id = ?`, id);
  return row ? slipOf(db, row) : null;
}

/** Bons émis un jour (civil, Douala), dans l'ordre de leur numéro. */
export function daySlips(db: Database, day: string): Slip[] {
  return (db.prepare(`${SLIP_SQL} WHERE s.day = ? ORDER BY s.seq`).all(day) as Row[]).map((row) => slipOf(db, row));
}

/** Bon en attente d'un rendez-vous, s'il y en a un. */
export function openSlipOf(db: Database, appointmentId: number): Slip | null {
  const row = one(db, `${SLIP_SQL} WHERE s.appointment_id = ? AND s.status = 'open' ORDER BY s.id DESC`, appointmentId);
  return row ? slipOf(db, row) : null;
}

/** Bons d'un jour face aux encaissements, figés dans le résumé d'une clôture et imprimés sur son ticket. */
export interface SlipsSummary {
  issued: number;
  invoiced: number;
  cancelled: number;
  /** Bons encore en attente à l'instant de la clôture, avec la cliente. */
  open: { seq: number; client_name: string }[];
}

/** Résumé des bons d'un jour ; `null` si aucun bon n'a été émis ce jour (option inactive ou journée sans bon). */
export function slipsSummary(db: Database, day: string): SlipsSummary | null {
  const rows = db.prepare("SELECT s.seq, s.status, COALESCE(c.name, '') AS client_name FROM service_slips s LEFT JOIN clients c ON c.id = s.client_id WHERE s.day = ? ORDER BY s.seq").all(day) as Row[];
  if (rows.length === 0) return null;
  const count = (status: SlipStatus) => rows.filter((r) => r.status === status).length;
  return {
    issued: rows.length, invoiced: count("invoiced"), cancelled: count("cancelled"),
    open: rows.filter((r) => r.status === "open").map((r) => ({ seq: Number(r.seq), client_name: String(r.client_name) })),
  };
}

const MOTIF_MIN = 3;
const MOTIF_MAX = 200;

/** Motif d'annulation : une ligne de 3 à 200 caractères ; lève une `SaleError` 400 sinon. */
export function parseCancelReason(input: unknown): string {
  const reason = typeof (input as { reason?: unknown } | null)?.reason === "string" ? (input as { reason: string }).reason.trim() : "";
  // eslint-disable-next-line no-control-regex
  if ([...reason].length < MOTIF_MIN || [...reason].length > MOTIF_MAX || /[\u0000-\u001f\u007f]/.test(reason)) throw new SaleError(400, "bon.motif", { min: MOTIF_MIN, max: MOTIF_MAX });
  return reason;
}

/** Refus d'un bon qui n'est plus en attente : dit s'il est encaissé (et par quelle facture) ou annulé. */
function settled(db: Database, slip: Row): SaleError {
  if (slip.status === "invoiced") {
    const number = String(one(db, "SELECT number FROM invoices WHERE id = ?", Number(slip.invoice_id))?.number ?? "");
    return new SaleError(409, "bon.encaisse", { numero: number }, { code: "bon" });
  }
  return new SaleError(409, "bon.annule", {}, { code: "bon" });
}

/** Annule un bon en attente, avec son motif et la personne, dans la transaction ouverte par l'appelant. */
export function cancelSlip(db: Database, id: number, ctx: { reason: string; now: number; accountId: number }): void {
  const slip = one(db, "SELECT id, status, invoice_id FROM service_slips WHERE id = ?", id);
  if (!slip) throw new SaleError(404, "bon.introuvable");
  if (slip.status !== "open") throw settled(db, slip);
  db.prepare("UPDATE service_slips SET status = 'cancelled', cancelled_at = ?, cancelled_by = ?, cancel_reason = ? WHERE id = ?").run(ctx.now, ctx.accountId, ctx.reason, id);
}

/**
 * Solde les bons d'une vente, dans la transaction d'émission de la facture
 * `invoiceId` : au comptoir, le bon désigné (`slipId`), qui doit être en
 * attente, de la même cliente et sans rendez-vous ; pour un rendez-vous, son
 * bon en attente. La vente doit reprendre chaque prestation des bons soldés,
 * avec la même praticienne (`bon.lignes`) : un bon ne solde pas une autre
 * prestation que la sienne. `required` (réglage « Bon obligatoire ») : toute
 * prestation de la vente doit être portée par un bon soldé, sinon la vente
 * est refusée (`bon.obligatoire`). Rend le nombre de bons soldés.
 */
export function settleSlips(
  db: Database,
  sale: { slipId: number | null; appointmentId: number | null; clientId: number | null; services: { ref_id: number; staff_id: number | null; quantity: number }[] },
  invoiceId: number,
  required: boolean,
): number {
  const ids: number[] = [];
  if (sale.slipId !== null) {
    const slip = one(db, "SELECT id, status, invoice_id, client_id, appointment_id FROM service_slips WHERE id = ?", sale.slipId);
    if (!slip) throw new SaleError(404, "bon.introuvable", {}, { code: "bon" });
    if (slip.status !== "open") throw settled(db, slip);
    if (Number(slip.client_id) !== sale.clientId) throw new SaleError(409, "bon.autre_cliente", {}, { code: "bon" });
    if (slip.appointment_id !== null || sale.appointmentId !== null) throw new SaleError(409, "bon.autre_rdv", {}, { code: "bon" });
    ids.push(sale.slipId);
  }
  if (sale.appointmentId !== null) {
    for (const row of db.prepare("SELECT id FROM service_slips WHERE appointment_id = ? AND status = 'open' ORDER BY id").all(sale.appointmentId) as Row[]) ids.push(Number(row.id));
  }
  // Prestations des bons face à celles de la vente, en quantités par prestation et praticienne (un compte, jamais une
  // liste d'unités : la quantité d'une ligne de vente n'est pas bornée). Chaque unité d'un bon consomme une unité
  // identique de la vente. Les suppléments ne sont pas confrontés : ils s'ajoutent en cours de soin.
  const key = (l: { ref_id: unknown; staff_id: unknown }) => `${Number(l.ref_id)}:${l.staff_id === null ? "" : Number(l.staff_id)}`;
  const left = new Map<string, number>();
  for (const l of sale.services) left.set(key(l), (left.get(key(l)) ?? 0) + l.quantity);
  for (const id of ids) {
    for (const line of db.prepare("SELECT ref_id, staff_id, quantity FROM service_slip_lines WHERE slip_id = ? AND kind = 'service' AND parent_line_id IS NULL").all(id) as Row[]) {
      const k = key(line as { ref_id: unknown; staff_id: unknown });
      const rest = (left.get(k) ?? 0) - Number(line.quantity);
      if (rest < 0) throw new SaleError(409, "bon.lignes", {}, { code: "bon" });
      left.set(k, rest);
    }
  }
  if (required && [...left.values()].some((n) => n > 0)) throw new SaleError(409, "bon.obligatoire", {}, { code: "bon" });
  const mark = db.prepare("UPDATE service_slips SET status = 'invoiced', invoice_id = ? WHERE id = ? AND status = 'open'");
  for (const id of ids) mark.run(invoiceId, id);
  return ids.length;
}

/** Bon de 80 mm : institut, numéro du jour, heure et personne, cliente, prestations avec leur praticienne, sans aucun prix. */
export function slipRows(slip: Slip, identity: { nom?: unknown; adresse?: unknown; marque_documents?: unknown }, lang: Lang, options: { logo?: boolean } = {}): TicketRow[] {
  const t = (key: MessageKey, values?: Record<string, string | number>) => message(lang, key, values);
  const rows: TicketRow[] = [];
  const text = (value: string, style: TicketStyle, align: "left" | "center" = "left") => {
    if (value.trim()) rows.push({ type: "text", text: value, style, align });
  };
  const name = typeof identity.nom === "string" ? identity.nom : "";
  const logoAlone = options.logo === true && identity.marque_documents === "logo";
  if (options.logo) rows.push({ type: "logo" });
  if (!logoAlone) text(name, "nom", "center");
  rows.push({ type: "rule" });
  text(t("ticket.bon"), "titre", "center");
  text(t("ticket.bon_numero", { numero: slip.seq }), "numero", "center");
  text(t(slip.account_name ? "ticket.bon_emis_par" : "ticket.bon_emis", { date: calendarDate(slip.day), heure: ticketTime(slip.issued_at), nom: slip.account_name ?? "" }), "detail", "center");
  if (slip.status === "cancelled") {
    text(t("ticket.bon_annule"), "titre", "center");
    text(t("ticket.bon_motif", { motif: slip.cancel_reason }), "detail", "center");
  } else if (slip.status === "invoiced") {
    text(t("ticket.bon_encaisse", { numero: slip.invoice_number ?? "" }), "detail", "center");
  }
  rows.push({ type: "rule" });
  text(t("ticket.bon_cliente", { nom: slip.client_name ?? "" }), "corps");
  rows.push({ type: "rule" });
  const label = (l: SlipLine) => (lang === "en" && l.label_en ? l.label_en : l.label_fr);
  for (const line of slip.lines.filter((l) => l.parent_line_id === null)) {
    rows.push({ type: "pair", left: label(line), right: line.staff_name, style: "corps" });
    for (const sup of slip.lines.filter((l) => l.parent_line_id === line.id)) {
      text(`${SUPPLEMENT_PREFIX}${label(sup)}${sup.quantity > 1 ? `\u00a0×\u00a0${sup.quantity}` : ""}`, "detail");
    }
  }
  rows.push({ type: "rule" });
  text(t("ticket.bon_mention"), "mention", "center");
  if (logoAlone) text(name, "mention", "center");
  text(t("ticket.propulse"), "mention", "center");
  return marquerFormation(rows.map((row) => {
    if (row.type === "text") return { ...row, text: printable(row.text) };
    if (row.type === "pair") return { ...row, left: printable(row.left), right: printable(row.right) };
    return row;
  }), lang);
}
