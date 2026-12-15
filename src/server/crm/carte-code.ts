/**
 * Code client de la carte de fidélité sur ticket (conception du 15/12/2026,
 * § 1) : 6 chiffres sans zéro en tête, rangé dans `clients.card` (format de
 * la migration 016). Tapé au desk, il ouvre directement la fiche (`cardChoice`).
 */
import { randomInt as cryptoRandomInt } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

/** Tire un code de 100000 à 999999 ; `randomInt(max)` rend un entier de 0 à max - 1 (aléa cryptographique par défaut). */
export function generateCardCode(randomInt: (max: number) => number = cryptoRandomInt): string {
  return String(100000 + randomInt(900000));
}

/** Essais de tirage avant d'abandonner : avec 900 000 codes, une seule collision est déjà rare. */
const MAX_DRAWS = 20;

/** Tire un code libre (ni pris par une autre cliente, ni égal à `avoid`). */
function freeCode(db: DatabaseSync, avoid: string | null, randomInt?: (max: number) => number): string {
  const taken = db.prepare("SELECT 1 AS x FROM clients WHERE card = ?");
  for (let i = 0; i < MAX_DRAWS; i++) {
    const code = generateCardCode(randomInt);
    if (code !== avoid && !taken.get(code)) return code;
  }
  throw new Error("aucun code de carte libre après 20 tirages");
}

/**
 * Code de la cliente `clientId` : son numéro déjà posé (saisi à la main ou
 * tiré avant), sinon un code tiré et enregistré. `null` si la cliente
 * n'existe pas. À appeler dans une transaction.
 */
export function assignCard(db: DatabaseSync, clientId: number, randomInt?: (max: number) => number): { card: string; created: boolean } | null {
  const row = db.prepare("SELECT card FROM clients WHERE id = ?").get(clientId) as { card: string | null } | undefined;
  if (!row) return null;
  if (row.card) return { card: row.card, created: false };
  const card = freeCode(db, null, randomInt);
  db.prepare("UPDATE clients SET card = ?, updated_at = datetime('now') WHERE id = ?").run(card, clientId);
  return { card, created: true };
}

/** Remplace le code (photo qui a circulé) : l'ancien ne retrouve plus la cliente. `null` si elle n'existe pas. */
export function replaceCard(db: DatabaseSync, clientId: number, randomInt?: (max: number) => number): { before: string | null; card: string } | null {
  const row = db.prepare("SELECT card FROM clients WHERE id = ?").get(clientId) as { card: string | null } | undefined;
  if (!row) return null;
  const card = freeCode(db, row.card, randomInt);
  db.prepare("UPDATE clients SET card = ?, updated_at = datetime('now') WHERE id = ?").run(card, clientId);
  return { before: row.card, card };
}
