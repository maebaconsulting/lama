import assert from "node:assert/strict";
import { test } from "node:test";
import type { DatabaseSync } from "node:sqlite";
import { setupApp } from "../test-support.ts";
import { CARD_FORMAT, formatCardCode, normalizeCard } from "../../shared/carte.ts";
import { assignCard, generateCardCode, replaceCard } from "./carte-code.ts";

/** Code client de la carte de fidélité sur ticket (conception du 15/12/2026, § 1). */

test("generateCardCode : 6 chiffres sans zéro en tête, au format de carte", () => {
  const code = generateCardCode();
  assert.match(code, /^[1-9]\d{5}$/);
  assert.match(code, CARD_FORMAT);
  assert.equal(generateCardCode(() => 0), "100000");
  assert.equal(generateCardCode((max) => max - 1), "999999");
});

test("formatCardCode : 482 915 pour un code de 6 chiffres, autres numéros inchangés", () => {
  assert.equal(formatCardCode("482915"), "482\u00a0915");
  assert.equal(formatCardCode("AB1234"), "AB1234");
  assert.equal(formatCardCode("048291"), "048291");
  assert.equal(formatCardCode("4829150"), "4829150");
  assert.equal(normalizeCard(formatCardCode("482915")), "482915");
});

/** Base d'essai avec une cliente « Aïcha » ; rend la base et l'identifiant. */
async function base(t: Parameters<typeof setupApp>[0]) {
  const ctx = await setupApp(t, { demo: false });
  const id = Number(ctx.db.prepare("INSERT INTO clients (name) VALUES ('Aïcha')").run().lastInsertRowid);
  return { db: ctx.db, id };
}
const cardOf = (db: DatabaseSync, id: number) => (db.prepare("SELECT card FROM clients WHERE id = ?").get(id) as { card: string | null }).card;

test("assignCard : crée un code de 6 chiffres une fois, puis rend le même code (created false)", async (t) => {
  const { db, id } = await base(t);
  const first = assignCard(db, id)!;
  assert.match(first.card, /^[1-9]\d{5}$/);
  assert.equal(first.created, true);
  assert.equal(cardOf(db, id), first.card);
  assert.deepEqual(assignCard(db, id), { card: first.card, created: false });
});

test("assignCard : garde un numéro saisi à la main (AB1234)", async (t) => {
  const { db, id } = await base(t);
  db.prepare("UPDATE clients SET card = 'AB1234' WHERE id = ?").run(id);
  assert.deepEqual(assignCard(db, id), { card: "AB1234", created: false });
});

test("assignCard : nouveau tirage sur collision", async (t) => {
  const { db, id } = await base(t);
  db.prepare("UPDATE clients SET card = '100000' WHERE id = ?").run(id);
  const other = Number(db.prepare("INSERT INTO clients (name) VALUES ('Brenda')").run().lastInsertRowid);
  let calls = 0;
  const random = () => (calls++ < 5 ? 0 : 1);
  assert.deepEqual(assignCard(db, other, random), { card: "100001", created: true });
});

test("assignCard : null pour une cliente inconnue", async (t) => {
  const { db } = await base(t);
  assert.equal(assignCard(db, 9999), null);
  assert.equal(replaceCard(db, 9999), null);
});

test("replaceCard : nouveau code, ancien rendu dans before, l'ancien ne trouve plus personne", async (t) => {
  const { db, id } = await base(t);
  const before = assignCard(db, id)!.card;
  const replaced = replaceCard(db, id)!;
  assert.equal(replaced.before, before);
  assert.notEqual(replaced.card, before);
  assert.equal(cardOf(db, id), replaced.card);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM clients WHERE card = ?").get(before)!.n, 0);
  db.prepare("UPDATE clients SET card = '100000' WHERE id = ?").run(id);
  let calls = 0;
  assert.deepEqual(replaceCard(db, id, () => (calls++ < 5 ? 0 : 1)), { before: "100000", card: "100001" }, "jamais le même code");
});
