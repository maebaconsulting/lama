import assert from "node:assert/strict";
import { test } from "node:test";
import { canCancelSlip, pendingSlips, slipGroups, slipIdOf, slipLineRows } from "./bons.ts";
import type { Slip, SlipLine } from "./caisse-types.ts";
import { addItem, emptyTicket, fromSlip, saleBody, setClient, slipBody, slipProblem } from "./ticket.ts";
import { slipSource } from "./ticket-pdf.ts";

/** Bons de prestation côté écran : groupes de la caisse du jour, lignes, droit d'annuler, ticket repris d'un bon. */

const line = (over: Partial<SlipLine>): SlipLine => ({
  id: 1, kind: "service", ref_id: 4, label_fr: "Brushing", label_en: "Blow-dry", quantity: 1, libre_price: null, staff_id: 2, staff_name: "Brenda Tchoua", parent_line_id: null, ...over,
});

const slip = (over: Partial<Slip> = {}): Slip => ({
  id: 12, day: "2026-09-28", seq: 3, issued_at: 0, account_name: "Réception", client_id: 7, client_name: "Aïcha Mbarga", appointment_id: null,
  status: "open", invoice_id: null, invoice_number: null, cancelled_at: null, cancelled_by_name: null, cancel_reason: "",
  lines: [
    line({}),
    line({ id: 2, kind: "product", ref_id: 9, label_fr: "Sérum", label_en: "", quantity: 2, parent_line_id: 1 }),
    line({ id: 3, kind: "libre", ref_id: null, label_fr: "Pose de perles", label_en: "", libre_price: 1500, parent_line_id: 1 }),
    line({ id: 4, ref_id: 5, label_fr: "Manucure", label_en: "", staff_id: 3, staff_name: "Grace Nkeng" }),
  ],
  ...over,
});

test("caisse du jour : bons par état, en attente d'abord ; lignes dans l'ordre, suppléments sous leur prestation", () => {
  const slips = [slip({ id: 1, status: "invoiced" }), slip({ id: 2 }), slip({ id: 3, status: "cancelled" }), slip({ id: 4 })];
  assert.deepEqual(slipGroups(slips).map((g) => [g.status, g.slips.map((s) => s.id)]), [["open", [2, 4]], ["invoiced", [1]], ["cancelled", [3]]]);
  assert.deepEqual(slipGroups([slip({ status: "invoiced" })]).map((g) => g.status), ["invoiced"]);
  assert.equal(pendingSlips(slips), 2);
  assert.equal(pendingSlips(undefined), 0, "serveur plus ancien : aucun bon");
  assert.deepEqual(slipLineRows(slip()).map((r) => [r.line.id, r.supplement]), [[1, false], [2, true], [3, true], [4, false]]);
});

test("annuler un bon : la gérante toujours, la réception si la gérante l'a permis, jamais la praticienne", () => {
  assert.equal(canCancelSlip("manager", null), true);
  assert.equal(canCancelSlip("reception", { slips_cancel_reception: false }), false);
  assert.equal(canCancelSlip("reception", { slips_cancel_reception: true }), true);
  assert.equal(canCancelSlip("practitioner", { slips_cancel_reception: true }), false);
});

test("adresse de la vente d'un bon et fichier du bon", () => {
  assert.equal(slipIdOf("bon-12"), 12);
  for (const other of [null, "12", "bon-", "bon-0", "bon-1a", "Bon-3"]) assert.equal(slipIdOf(other), null, String(other));
  assert.deepEqual(slipSource({ id: 12, day: "2026-09-28", seq: 3 }), { path: "/api/cash/slips/12/pdf", fileName: "bon-2026-09-28-3.pdf" });
});

test("ticket repris d'un bon de comptoir : cliente, prestations et praticiennes, suppléments ; la vente envoie slip_id", () => {
  const ticket = fromSlip(slip(), "v-000000000000000000000001");
  assert.deepEqual([ticket.client_id, ticket.appointment_id, ticket.slip_id], [7, null, 12]);
  assert.deepEqual(ticket.lines, [
    { kind: "service", ref_id: 4, quantity: 1, staff_id: 2, supplements: [{ kind: "product", ref_id: 9, quantity: 2 }, { kind: "libre", ref_id: null, quantity: 1, label: "Pose de perles", price: 1500 }] },
    { kind: "service", ref_id: 5, quantity: 1, staff_id: 3 },
  ]);
  assert.equal(saleBody(ticket).slip_id, 12);
  assert.equal("slip_id" in saleBody(emptyTicket()), false, "sans bon, rien n'est envoyé");
  assert.equal("slip_id" in saleBody({ ...ticket, appointment_id: 4 }), false, "le bon d'un rendez-vous se solde côté serveur");
});

test("« Émettre le bon » : ce qui manque est dit dans l'ordre, puis le corps de la demande", () => {
  let t = emptyTicket("v-000000000000000000000002");
  assert.equal(slipProblem(t), "prestation");
  t = addItem(t, { kind: "service", ref_id: 4 });
  assert.equal(slipProblem(t), "cliente");
  t = setClient(t, 7);
  assert.equal(slipProblem(t), "praticienne");
  t = { ...t, lines: t.lines.map((l) => ({ ...l, staff_id: 2 })) };
  assert.equal(slipProblem(t), null);
  assert.equal(slipProblem(addItem(t, { kind: "product", ref_id: 9 })), "produit");
  assert.deepEqual(slipBody(t, "b-01"), { request_id: "b-01", client_id: 7, lines: [{ kind: "service", ref_id: 4, quantity: 1, staff_id: 2 }] });
});
