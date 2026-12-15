import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

/** Carte de fidélité sur ticket (conception du 15/12/2026, § 2 et § 3) : bouton de la fiche et de la caisse. */
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const bouton = read("./carte-fidelite.tsx");
const fiche = read("./fiche-cliente.tsx");
const caisse = read("../caisse/ticket-vente.tsx");
const fr = read("../../i18n/fr.ts");
const en = read("../../i18n/en.ts");

test("le bouton appelle la route de la carte, remplacement seulement après confirmation", () => {
  assert.match(bouton, /api<[^>]*>\("POST", `\/api\/clients\/\$\{clientId\}\/card`, body\)/);
  assert.match(bouton, /onClick=\{\(\) => void send\(\{\}\)\}/, "le bouton crée ou réimprime");
  assert.match(bouton, /<Dialog [\s\S]*send\(\{ replace: true \}\)/, "le remplacement part de la fenêtre de confirmation");
  assert.match(bouton, /<Dialog /, "fenêtre de confirmation");
  assert.match(bouton, /formatCardCode\(/);
});

test("la fiche monte le bouton avec « Remplacer le code » et affiche le code formaté", () => {
  assert.match(fiche, /\{commands\.edit && parts\.loyalty && <BoutonCarteFidelite clientId=\{client\.id\} remplacer /, "fidélité active seulement");
  assert.match(fiche, /formatCardCode\(client\.card\)/);
});

test("la caisse monte le bouton sans remplacement, jamais pour une praticienne", () => {
  assert.match(caisse, /\{loyalty && client && <BoutonCarteFidelite clientId=\{client\.id\} remplacer=\{false\} \/>/);
});

test("textes de la carte en français et en anglais", () => {
  for (const key of ["carte.bouton", "carte.imprimee", "carte.non_imprimee", "carte.remplacer", "carte.remplacer_titre", "carte.remplacer_aide"]) {
    assert.ok(fr.includes(`"${key}":`), `fr ${key}`);
    assert.ok(en.includes(`"${key}":`), `en ${key}`);
  }
});
