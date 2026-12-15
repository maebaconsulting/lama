import assert from "node:assert/strict";
import { test } from "node:test";
import type { TicketRow } from "../caisse/ticket.ts";
import { decodeCp858, ticketBytes } from "../impression/escpos.ts";
import { cardRows } from "./carte-ticket.ts";

/** Ticket de la carte de fidélité (conception du 15/12/2026, § 4). */

const NOW = Date.parse("2026-12-15T10:00:00Z");
const texts = (rows: TicketRow[]) => rows.map((r) => (r.type === "text" ? `${r.style}:${r.text}` : r.type));

test("cardRows : ordre des rangées, code 482\u00a0915 en style code, pas de points", () => {
  const rows = cardRows({ name: "Aïcha Ndongo", card: "482915" }, { nom: "Institut Zeta" }, "fr", NOW, { logo: true });
  assert.deepEqual(texts(rows), [
    "logo",
    "nom:Institut Zeta",
    "rule",
    "titre:CARTE DE FIDÉLITÉ",
    "corps:Aïcha Ndongo",
    "qr",
    "code:482\u00a0915",
    "rule",
    "mention:Photographiez ce ticket et montrez-le à chaque visite pour gagner vos points.",
    "detail:Imprimée le 15/12/2026",
    "mention:propulsé par lama",
  ]);
  assert.ok(!texts(rows).some((r) => /\bpoints?\b/i.test(r) && !r.startsWith("mention:Photographiez")), "aucun solde de points");
});

test("cardRows : logo seul, sans nom de l'institut ; numéro saisi à la main imprimé tel quel", () => {
  const rows = cardRows({ name: "Brenda", card: "AB1234" }, { nom: "Institut Zeta", marque_documents: "logo" }, "fr", NOW, { logo: true });
  assert.ok(!texts(rows).includes("nom:Institut Zeta"));
  assert.ok(texts(rows).includes("code:AB1234"));
});

test("cardRows : anglais", () => {
  const rows = texts(cardRows({ name: "Grace", card: "482915" }, { nom: "Institut Zeta" }, "en", NOW));
  assert.ok(rows.includes("titre:LOYALTY CARD"));
  assert.ok(rows.includes("mention:Take a photo of this receipt and show it at every visit to earn your points."));
  assert.ok(rows.includes("detail:Printed on 15/12/2026"));
  assert.ok(!rows.includes("logo"), "pas de logo demandé");
});

test("cardRows : nom long coupé", () => {
  const name = "Marie-Christelle Ngo Bassong épouse Mbarga Atangana";
  const printed = decodeCp858(ticketBytes(cardRows({ name: `${name} Ze`, card: "482915" }, { nom: "Institut Zeta" }, "fr", NOW)));
  assert.ok(printed.includes("Marie-Christelle Ngo Bassong épouse Mbarga"), printed);
  assert.ok(printed.includes("Atangana Ze"));
});

test("cardRows : base de formation marquée", () => {
  const before = process.env.LAMA_FORMATION;
  process.env.LAMA_FORMATION = "1";
  try {
    const rows = texts(cardRows({ name: "Aïcha", card: "482915" }, { nom: "Institut Zeta" }, "fr", NOW));
    assert.equal(rows[0], "total:FORMATION");
    assert.equal(rows.at(-1), "total:FORMATION");
  } finally {
    if (before === undefined) delete process.env.LAMA_FORMATION;
    else process.env.LAMA_FORMATION = before;
  }
});
