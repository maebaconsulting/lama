import assert from "node:assert/strict";
import { test } from "node:test";
import { setupApp } from "../test-support.ts";
import { decodeCp858 } from "../impression/escpos.ts";
import { startFakePrinter, type FakePrinter } from "../impression/fausse-imprimante.ts";

// La fausse imprimante écoute 127.0.0.1 : adresse permise aux essais seulement.
process.env.LAMA_IMPRESSION_ESSAI = "1";

/** Carte de fidélité sur ticket (conception du 15/12/2026, § 2 et § 3) : création, réimpression, remplacement, droits. */

const FR = { "Accept-Language": "fr" };

async function withPrinter(t: Parameters<typeof setupApp>[0], printer = true) {
  const ctx = await setupApp(t, { demo: false });
  const fake = await startFakePrinter();
  t.after(() => fake.close());
  const g = await ctx.as("manager");
  if (printer) await g("PUT", "/api/settings/caisse.imprimante", { value: fake.address });
  await g("PUT", "/api/settings/fidelite.active", { value: true });
  const r = await ctx.as("reception");
  const id = (await r("POST", "/api/clients", { name: "Aïcha Ndongo" })).body.client.id as number;
  return { ctx, fake, g, r, id };
}

async function received(fake: FakePrinter): Promise<string[]> {
  await new Promise((res) => setTimeout(res, 30));
  return fake.jobs.map((j) => decodeCp858(j));
}

test("carte : réception crée le code et imprime ; la fausse imprimante reçoit CARTE DE FIDELITE et le code", async (t) => {
  const { fake, r, id } = await withPrinter(t);
  const res = await r("POST", `/api/clients/${id}/card`, {}, FR);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.match(res.body.card, /^[1-9]\d{5}$/);
  assert.equal(res.body.created, true);
  assert.equal(res.body.printed, true);
  const [ticket] = await received(fake);
  assert.ok(ticket.includes("CARTE DE FIDÉLITÉ"), ticket);
  assert.ok(ticket.includes(`${res.body.card.slice(0, 3)} ${res.body.card.slice(3)}`), "code en groupes de trois");
  assert.ok(ticket.includes("Aïcha Ndongo"));
  assert.ok(fake.jobs[0].includes(Buffer.from([0x1d, 0x76, 0x30, 0x00])), "QR code en image raster");
});

test("carte : second appel, même code, created false, réimprimé", async (t) => {
  const { fake, r, id } = await withPrinter(t);
  const first = (await r("POST", `/api/clients/${id}/card`, {})).body;
  const second = (await r("POST", `/api/clients/${id}/card`, {})).body;
  assert.equal(second.card, first.card);
  assert.equal(second.created, false);
  assert.equal(second.printed, true);
  assert.equal((await received(fake)).length, 2);
});

test("carte : sans imprimante : code créé, print_error, GET /api/clients/{id} montre card", async (t) => {
  const { r, id } = await withPrinter(t, false);
  const res = await r("POST", `/api/clients/${id}/card`, {}, FR);
  assert.equal(res.status, 200);
  assert.equal(res.body.created, true);
  assert.equal(res.body.print_error, "Aucune imprimante réglée dans les réglages de la caisse.");
  assert.equal(res.body.printed, undefined);
  assert.equal((await r("GET", `/api/clients/${id}`)).body.client.card, res.body.card);
});

test("carte : replace change le code, journal cliente.carte, l'ancien code ne trouve plus la cliente", async (t) => {
  const { ctx, g, id } = await withPrinter(t);
  const before = (await g("POST", `/api/clients/${id}/card`, {})).body.card as string;
  const res = await g("POST", `/api/clients/${id}/card`, { replace: true });
  assert.equal(res.status, 200);
  assert.notEqual(res.body.card, before);
  assert.equal(res.body.created, true);
  const audit = ctx.db.prepare("SELECT target FROM audit_log WHERE action = 'cliente.carte'").all() as { target: string }[];
  assert.equal(audit.length, 1);
  assert.equal(audit[0].target, `Aïcha Ndongo\u00a0: ${before.slice(0, 3)}\u00a0${before.slice(3)}\u00a0→ ${res.body.card.slice(0, 3)}\u00a0${res.body.card.slice(3)}`);
  assert.equal((await g("GET", `/api/clients?search=${before}`)).body.total, 0);
  assert.equal((await g("GET", `/api/clients?search=${res.body.card}`)).body.total, 1);
  assert.equal(ctx.db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'cliente.carte'").get()!.n, 1, "la création n'écrit pas au journal");
});

test("carte : praticienne 403, cliente inconnue 404", async (t) => {
  const { ctx, r, id } = await withPrinter(t);
  const p = await ctx.as("practitioner");
  assert.equal((await p("POST", `/api/clients/${id}/card`, {})).status, 403);
  const missing = await r("POST", "/api/clients/99999/card", {}, FR);
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.length > 0, true);
});

test("carte : la recherche par les 6 chiffres, avec ou sans espace, trouve la cliente", async (t) => {
  const { g, id } = await withPrinter(t);
  const card = (await g("POST", `/api/clients/${id}/card`, {})).body.card as string;
  for (const search of [card, `${card.slice(0, 3)} ${card.slice(3)}`]) {
    assert.equal((await g("GET", `/api/clients?search=${encodeURIComponent(search)}`)).body.total, 1, search);
  }
});

test("carte : refusée tant que la fidélité est désactivée (le ticket promet des points), rien n'est enregistré", async (t) => {
  const { g, r, id } = await withPrinter(t);
  await g("PUT", "/api/settings/fidelite.active", { value: false });
  const res = await r("POST", `/api/clients/${id}/card`, {}, FR);
  assert.equal(res.status, 400);
  assert.equal(res.body.error, "La fidélité n'est pas activée dans les réglages.");
  assert.equal((await r("GET", `/api/clients/${id}`)).body.client.card, null);
});
