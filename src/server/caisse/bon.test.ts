import assert from "node:assert/strict";
import { test } from "node:test";
import { slipRows, type Slip } from "./bon.ts";
import { closingRows, type ClosingRecord } from "./cloture.ts";
import type { TicketRow } from "./ticket.ts";

/** Contenu imprimé : le bon de prestation (sans aucun prix) et les bons du jour sur le ticket de clôture. */

const texts = (rows: TicketRow[]) => rows.flatMap((r) => (r.type === "text" ? [r.text] : r.type === "pair" ? [`${r.left} | ${r.right}`] : []));

const SLIP: Slip = {
  id: 4, day: "2026-09-28", seq: 3, issued_at: Date.parse("2026-09-28T13:05:00Z"), account_name: "Ngozi", client_id: 1, client_name: "Aïcha Mbarga",
  appointment_id: null, status: "open", invoice_id: null, invoice_number: null, cancelled_at: null, cancelled_by_name: null, cancel_reason: "",
  lines: [
    { id: 10, kind: "service", ref_id: 1, label_fr: "Brushing", label_en: "Blow-dry", quantity: 1, libre_price: null, staff_id: 2, staff_name: "Brenda Tchoua", parent_line_id: null },
    { id: 11, kind: "libre", ref_id: null, label_fr: "Soin express", label_en: "", quantity: 1, libre_price: 2500, staff_id: 2, staff_name: "Brenda Tchoua", parent_line_id: 10 },
    { id: 12, kind: "product", ref_id: 7, label_fr: "Ampoule", label_en: "", quantity: 2, libre_price: null, staff_id: 2, staff_name: "Brenda Tchoua", parent_line_id: 10 },
  ],
};

test("bon de prestation : numéro du jour, cliente, prestation et praticienne, suppléments, aucun prix", () => {
  const fr = texts(slipRows(SLIP, { nom: "Institut Essai" }, "fr"));
  assert.ok(fr.includes("Institut Essai"));
  assert.ok(fr.includes("BON DE PRESTATION"));
  assert.ok(fr.some((x) => x.endsWith("3") && x.startsWith("n°")), fr.join(" / "));
  assert.ok(fr.some((x) => x.includes("28/09/2026") && x.includes("14:05") && x.includes("Ngozi")), "heure de Douala et personne");
  assert.ok(fr.some((x) => x.startsWith("Cliente") && x.endsWith("Aïcha Mbarga")));
  assert.ok(fr.includes("Brushing | Brenda Tchoua"));
  assert.ok(fr.some((x) => x.includes("Soin express")) && fr.some((x) => x.includes("Ampoule") && x.endsWith("2")));
  assert.ok(fr.includes("À remettre à la praticienne. Ce bon n'est pas une facture."));
  assert.ok(!fr.some((x) => /2[\s\u00a0 ]?500|FCFA/.test(x)), "le prix saisi d'un supplément libre n'est jamais imprimé");

  const en = texts(slipRows(SLIP, { nom: "Institut Essai" }, "en"));
  assert.ok(en.includes("SERVICE VOUCHER") && en.includes("Blow-dry | Brenda Tchoua"));

  const cancelled = texts(slipRows({ ...SLIP, status: "cancelled", cancelled_at: SLIP.issued_at + 60_000, cancelled_by_name: "Gérante", cancel_reason: "Cliente repartie" }, {}, "fr"));
  assert.ok(cancelled.includes("ANNULÉ") && cancelled.some((x) => x.endsWith("Cliente repartie")));
  const paid = texts(slipRows({ ...SLIP, status: "invoiced", invoice_id: 9, invoice_number: "FAC-2026-000009" }, {}, "fr"));
  assert.ok(paid.includes("Encaissé, facture FAC-2026-000009"));
});

test("ticket de clôture : les bons du jour seulement s'il y en a eu, avec ceux restés en attente", () => {
  const summary = {
    methods: [{ method: "cash" as const, received: 7000, refunded: 0, net: 7000 }], invoices: { count: 1, total: 7000 }, credit_notes: { count: 0, total: 0 },
    deposits: { received: { count: 0, total: 0 }, refunded: { count: 0, total: 0 } }, tips: [], cash_expected: 7000,
  };
  const closing: ClosingRecord = {
    id: 1, day: "2026-09-28", seq: 1, closed_at: Date.parse("2026-09-28T17:00:00Z"), period_start: Date.parse("2026-09-27T23:00:00Z"), last_invoice_id: 1, last_payment_id: 1,
    account_id: 1, account_name: "Ngozi", cash_expected: 7000, cash_counted: 7000, difference: 0, note: "", summary,
  };
  const sans = texts(closingRows(closing, { nom: "Institut Essai" }, "fr"));
  assert.ok(!sans.includes("Bons de prestation du jour"));
  const avec = texts(closingRows({ ...closing, summary: { ...summary, slips: { issued: 3, invoiced: 1, cancelled: 1, open: [{ seq: 2, client_name: "Aïcha Mbarga" }] } } }, { nom: "Institut Essai" }, "fr"));
  const at = avec.indexOf("Bons de prestation du jour");
  assert.ok(at > 0);
  assert.deepEqual(avec.slice(at + 1, at + 5), ["Émis | 3", "Encaissés | 1", "Annulés | 1", "En attente | 1"]);
  assert.ok(avec[at + 5].endsWith("2 · Aïcha Mbarga"));
});
