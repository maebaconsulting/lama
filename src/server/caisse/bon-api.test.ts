import assert from "node:assert/strict";
import { test } from "node:test";
import { setupApp } from "../test-support.ts";

/**
 * Bons de prestation (option `caisse.bons`, désactivée par défaut) : émission
 * au comptoir et depuis un rendez-vous, bon soldé par la facture, annulation
 * motivée, bon obligatoire, confrontation à la clôture.
 */

const FR = { "Accept-Language": "fr" };

type Caller = Awaited<ReturnType<Awaited<ReturnType<typeof setupApp>>["as"]>>;

async function fixtures(g: Caller) {
  const service = (await g("POST", "/api/services", { name: "Brushing", price: 7000, duration: 45 })).body.service.id as number;
  const staff = (await g("POST", "/api/staff", { name: "Brenda Tchoua" })).body.staff.id as number;
  const client = (await g("POST", "/api/clients", { name: "Aïcha Mbarga" })).body.client.id as number;
  return { service, staff, client };
}

const setting = (g: Caller, key: string, value: unknown) => g("PUT", `/api/settings/${key}`, { value });

test("option désactivée par défaut : aucun bon ne s'émet, la vente passe comme avant", async (t) => {
  const ctx = await setupApp(t, { demo: false });
  const g = await ctx.as("manager");
  const { service, staff, client } = await fixtures(g);
  const settings = (await g("GET", "/api/sales/settings")).body;
  assert.deepEqual([settings.slips, settings.slips_required], [false, false]);
  const refused = await g("POST", "/api/cash/slips", { request_id: "bon-off-0001", client_id: client, lines: [{ kind: "service", ref_id: service, quantity: 1, staff_id: staff }] }, FR);
  assert.deepEqual([refused.status, refused.body.error], [403, "Les bons de prestation ne sont pas activés."]);
  const sale = await g("POST", "/api/sales", { request_id: "bon-off-vente-1", client_id: client, lines: [{ kind: "service", ref_id: service, quantity: 1, staff_id: staff }], payments: [{ method: "cash", amount: 7000 }] });
  assert.equal(sale.status, 201, JSON.stringify(sale.body));
  assert.deepEqual((await g("GET", "/api/cash/day")).body.slips, []);
});

test("bon de comptoir : émis par la réception, soldé par la facture, visible à la clôture", async (t) => {
  const ctx = await setupApp(t, { demo: false });
  const g = await ctx.as("manager");
  const r = await ctx.as("reception");
  const p = await ctx.as("practitioner");
  const { service, staff, client } = await fixtures(g);
  assert.equal((await setting(g, "caisse.bons", true)).status, 200);
  assert.equal((await r("GET", "/api/sales/settings")).body.slips, true);

  const line = { kind: "service", ref_id: service, quantity: 1, staff_id: staff };
  const body = { request_id: "bon-comptoir-01", client_id: client, lines: [line] };
  const issued = await r("POST", "/api/cash/slips", body);
  assert.equal(issued.status, 201, JSON.stringify(issued.body));
  const slip = issued.body.slip;
  assert.deepEqual([slip.day, slip.seq, slip.status, slip.client_name, slip.account_name], ["2026-09-28", 1, "open", "Aïcha Mbarga", "reception"]);
  assert.deepEqual(slip.lines.map((l: { label_fr: string; staff_name: string }) => [l.label_fr, l.staff_name]), [["Brushing", "Brenda Tchoua"]]);
  assert.equal((await r("POST", "/api/cash/slips", body)).status, 200, "même request_id : le bon déjà émis");

  // Refus de forme : sans praticienne, avec un produit seul, sans cliente.
  const product = (await g("POST", "/api/products", { name: "Crème", price: 5000, stock: 3 })).body.product.id;
  const sans = await r("POST", "/api/cash/slips", { request_id: "bon-comptoir-02", client_id: client, lines: [{ ...line, staff_id: null }] }, FR);
  assert.deepEqual([sans.status, sans.body.error], [400, "Choisissez la praticienne de chaque prestation du bon."]);
  assert.equal((await r("POST", "/api/cash/slips", { request_id: "bon-comptoir-03", client_id: client, lines: [line, { kind: "product", ref_id: product, quantity: 1 }] })).status, 400);
  assert.equal((await r("POST", "/api/cash/slips", { request_id: "bon-comptoir-04", lines: [line] })).status, 400);

  // La praticienne n'émet ni ne lit les bons.
  assert.equal((await p("POST", "/api/cash/slips", { ...body, request_id: "bon-comptoir-05" })).status, 403);
  assert.equal((await p("GET", "/api/cash/slips")).status, 403);

  const pdf = await r("GET", `/api/cash/slips/${slip.id}/pdf?telecharger=1`);
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get("content-disposition"), 'attachment; filename="bon-2026-09-28-1.pdf"');
  assert.equal(String(pdf.body).slice(0, 5), "%PDF-");

  // Second bon resté en attente, puis encaissement du premier : la facture le solde.
  const second = (await r("POST", "/api/cash/slips", { ...body, request_id: "bon-comptoir-06" })).body.slip;
  assert.equal(second.seq, 2);
  // Le bon ne solde que sa prestation, avec sa praticienne : une autre prestation ou une autre praticienne est refusée.
  const autre = (await g("POST", "/api/services", { name: "Manucure", price: 8000, duration: 45 })).body.service.id;
  const autreStaff = (await g("POST", "/api/staff", { name: "Grace Nkeng" })).body.staff.id;
  const swap = await r("POST", "/api/sales", { request_id: "bon-vente-0000", client_id: client, slip_id: slip.id, lines: [{ ...line, ref_id: autre }], payments: [{ method: "cash", amount: 8000 }] }, FR);
  assert.deepEqual([swap.status, swap.body.code], [409, "bon"]);
  assert.equal((await r("POST", "/api/sales", { request_id: "bon-vente-000a", client_id: client, slip_id: slip.id, lines: [{ ...line, staff_id: autreStaff }], payments: [{ method: "cash", amount: 7000 }] })).status, 409);
  const sale = await r("POST", "/api/sales", { request_id: "bon-vente-0001", client_id: client, slip_id: slip.id, lines: [line], payments: [{ method: "cash", amount: 7000 }] });
  assert.equal(sale.status, 201, JSON.stringify(sale.body));
  const paid = (await r("GET", `/api/cash/slips/${slip.id}`)).body.slip;
  assert.deepEqual([paid.status, paid.invoice_number], ["invoiced", sale.body.invoice.number]);
  const again = await r("POST", "/api/sales", { request_id: "bon-vente-0002", client_id: client, slip_id: slip.id, lines: [line], payments: [{ method: "cash", amount: 7000 }] }, FR);
  assert.deepEqual([again.status, again.body.code], [409, "bon"]);
  assert.equal(ctx.db.prepare("SELECT COUNT(*) AS n FROM invoices").get()!.n, 1, "la vente refusée n'a rien écrit");

  const day = (await r("GET", "/api/cash/day")).body;
  assert.deepEqual(day.slips.map((s: { seq: number; status: string }) => [s.seq, s.status]), [[1, "invoiced"], [2, "open"]]);
  const closed = await r("POST", "/api/cash/closings", { request_id: "bon-cloture-01", day: "2026-09-28", cash_counted: 7000, note: "" });
  assert.equal(closed.status, 201, JSON.stringify(closed.body));
  assert.deepEqual(closed.body.closing.summary.slips, { issued: 2, invoiced: 1, cancelled: 0, open: [{ seq: 2, client_name: "Aïcha Mbarga" }] });

  const journal = ctx.db.prepare("SELECT action, target FROM audit_log WHERE action LIKE 'bon.%' ORDER BY id").all().map((row) => ({ ...row }));
  assert.deepEqual(journal, [
    { action: "bon.emis", target: "2026-09-28 n°\u00a01 · Aïcha Mbarga" },
    { action: "bon.emis", target: "2026-09-28 n°\u00a02 · Aïcha Mbarga" },
  ]);
  // Une cliente qui a un bon garde sa fiche.
  const kept = await g("DELETE", `/api/clients/${client}`, undefined, FR);
  assert.equal(kept.status, 409);
});

test("annulation motivée : gérante, ou réception si la gérante l'a permis ; un bon soldé ne change plus", async (t) => {
  const ctx = await setupApp(t, { demo: false });
  const g = await ctx.as("manager");
  const r = await ctx.as("reception");
  const { service, staff, client } = await fixtures(g);
  await setting(g, "caisse.bons", true);
  const line = { kind: "service", ref_id: service, quantity: 1, staff_id: staff };
  const emit = async (id: string) => (await r("POST", "/api/cash/slips", { request_id: id, client_id: client, lines: [line] })).body.slip.id as number;
  const a = await emit("bon-annul-0001");
  const b = await emit("bon-annul-0002");

  const refused = await r("POST", `/api/cash/slips/${a}/cancel`, { reason: "Cliente repartie" }, FR);
  assert.deepEqual([refused.status, refused.body.error], [403, "Seule la gérante annule un bon de prestation."]);
  assert.equal((await g("POST", `/api/cash/slips/${a}/cancel`, { reason: " " })).status, 400, "motif obligatoire");
  const done = await g("POST", `/api/cash/slips/${a}/cancel`, { reason: "Cliente repartie" });
  assert.deepEqual([done.status, done.body.slip.status, done.body.slip.cancel_reason, done.body.slip.cancelled_by_name], [200, "cancelled", "Cliente repartie", "manager"]);
  assert.equal((await g("POST", `/api/cash/slips/${a}/cancel`, { reason: "Encore" })).status, 409, "déjà annulé");
  assert.equal((await g("POST", "/api/cash/slips/999/cancel", { reason: "Inconnu" })).status, 404);

  await setting(g, "caisse.bons_annulation_reception", true);
  assert.equal((await r("POST", `/api/cash/slips/${b}/cancel`, { reason: "Erreur de saisie" })).status, 200);
  // Un bon annulé ne solde plus une vente, et rien ne le modifie ni ne le supprime en SQL direct.
  const sale = await r("POST", "/api/sales", { request_id: "bon-annul-vente", client_id: client, slip_id: b, lines: [line], payments: [{ method: "cash", amount: 7000 }] });
  assert.equal(sale.status, 409);
  assert.throws(() => ctx.db.prepare("UPDATE service_slips SET status = 'open', cancelled_at = NULL WHERE id = ?").run(b), /ne se modifie pas/);
  assert.throws(() => ctx.db.prepare("DELETE FROM service_slips WHERE id = ?").run(b), /ne se supprime pas/);
  assert.deepEqual(ctx.db.prepare("SELECT action, target FROM audit_log WHERE action = 'bon.annule' ORDER BY id").all().map((row) => ({ ...row })), [
    { action: "bon.annule", target: "2026-09-28 n°\u00a01 · Cliente repartie" },
    { action: "bon.annule", target: "2026-09-28 n°\u00a02 · Erreur de saisie" },
  ]);
});

test("bon d'un rendez-vous : soldé en encaissant le rendez-vous ; bon obligatoire : pas de prestation encaissée sans bon", async (t) => {
  const ctx = await setupApp(t, { demo: false });
  const g = await ctx.as("manager");
  const r = await ctx.as("reception");
  const { service, staff, client } = await fixtures(g);
  await setting(g, "caisse.bons", true);
  await setting(g, "caisse.bons_obligatoires", true);
  assert.equal((await r("GET", "/api/sales/settings")).body.slips_required, true);
  const apt = await r("POST", "/api/appointments", { client_id: client, staff_id: staff, scheduled_date: "2026-09-28", start_time: "10:00", end_time: "10:45", service_ids: [service] });
  assert.equal(apt.status, 201, JSON.stringify(apt.body));
  const aptId = apt.body.appointment.id as number;
  const line = { kind: "service", ref_id: service, quantity: 1, staff_id: staff };
  const charge = (id: string, extra: Record<string, unknown> = {}) => r("POST", "/api/sales", { request_id: id, client_id: client, lines: [line], payments: [{ method: "cash", amount: 7000 }], ...extra }, FR);

  // Bon obligatoire : ni le rendez-vous ni le comptoir n'encaissent une prestation sans bon ; un produit seul passe.
  const sans = await charge("bon-rdv-vente-01", { appointment_id: aptId });
  assert.deepEqual([sans.status, sans.body.code], [409, "bon"]);
  assert.equal((await charge("bon-rdv-vente-02")).status, 409);
  const product = (await g("POST", "/api/products", { name: "Crème", price: 5000, stock: 3 })).body.product.id;
  assert.equal((await r("POST", "/api/sales", { request_id: "bon-rdv-vente-03", lines: [{ kind: "product", ref_id: product, quantity: 1 }], payments: [{ method: "cash", amount: 5000 }] })).status, 201);

  const issued = await r("POST", "/api/cash/slips", { request_id: "bon-rdv-000001", appointment_id: aptId });
  assert.equal(issued.status, 201, JSON.stringify(issued.body));
  assert.deepEqual([issued.body.slip.appointment_id, issued.body.slip.lines.map((l: { label_fr: string; staff_name: string }) => `${l.label_fr} · ${l.staff_name}`)], [aptId, ["Brushing · Brenda Tchoua"]]);
  const twice = await r("POST", "/api/cash/slips", { request_id: "bon-rdv-000002", appointment_id: aptId }, FR);
  assert.deepEqual([twice.status, twice.body.error], [409, "Ce rendez-vous a déjà le bon n°\u00a01 du 28/09/2026 en attente."]);
  assert.deepEqual((await r("GET", `/api/cash/slips?appointment_id=${aptId}`)).body.slips.map((s: { seq: number }) => s.seq), [1]);
  // Le bon d'un rendez-vous ne solde pas une vente de comptoir.
  assert.equal((await charge("bon-rdv-vente-04", { slip_id: issued.body.slip.id })).status, 409);
  assert.equal((await g("DELETE", `/api/appointments/${aptId}`)).status, 409, "un rendez-vous qui a un bon ne se supprime plus");

  // Un bon ne se nomme jamais avec un rendez-vous ; bon obligatoire : une prestation ajoutée sans bon bloque la vente.
  assert.equal((await charge("bon-rdv-vente-06", { appointment_id: aptId, slip_id: issued.body.slip.id })).status, 400);
  const extra = await r("POST", "/api/sales", { request_id: "bon-rdv-vente-07", client_id: client, appointment_id: aptId, lines: [line, line], payments: [{ method: "cash", amount: 14000 }] }, FR);
  assert.deepEqual([extra.status, extra.body.error], [409, "Une prestation de cette vente n'a pas de bon\u00a0: émettez le bon avant de l'encaisser."]);
  const double = await r("POST", "/api/sales", { request_id: "bon-rdv-vente-08", client_id: client, appointment_id: aptId, lines: [{ ...line, quantity: 2 }], payments: [{ method: "cash", amount: 14000 }] });
  assert.equal(double.status, 409, "une quantité de 2 ne passe pas avec un bon pour une seule prestation");
  const enorme = await r("POST", "/api/sales", { request_id: "bon-rdv-vente-09", client_id: client, appointment_id: aptId, lines: [{ ...line, quantity: 1_000_000_000 }], payments: [{ method: "cash", amount: 7000 }] });
  assert.equal(enorme.status, 409, "une quantité énorme est refusée sans rien allouer");
  const paid = await charge("bon-rdv-vente-05", { appointment_id: aptId });
  assert.equal(paid.status, 201, JSON.stringify(paid.body));
  assert.equal((await r("GET", `/api/cash/slips/${issued.body.slip.id}`)).body.slip.status, "invoiced");
  assert.deepEqual((await r("GET", `/api/cash/slips?appointment_id=${aptId}`)).body.slips, []);
});
