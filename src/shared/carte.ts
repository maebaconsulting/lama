/**
 * Numéro de carte d'une cliente (mini CRM § 5), commun au serveur et à
 * l'écran : lettres et chiffres, 4 à 32, enregistré sans espaces ni tirets
 * et en majuscules, pour qu'un numéro tapé à la main ou lu par un lecteur
 * soit toujours le même.
 */
export const CARD_FORMAT = /^[A-Z0-9]{4,32}$/;

/** Forme enregistrée d'un numéro saisi ou lu : espaces et tirets retirés, majuscules. */
export function normalizeCard(input: string): string {
  return input.replace(/[\s-]+/g, "").toUpperCase();
}

/** Carte de fidélité sur ticket (conception du 15/12/2026, § 1) : code de 6 chiffres, sans zéro en tête. */
export const CARD_CODE = /^[1-9]\d{5}$/;

/** Forme affichée : `482 915` (espace insécable) pour un code de la carte, tout autre numéro tel quel. */
export function formatCardCode(card: string): string {
  return CARD_CODE.test(card) ? `${card.slice(0, 3)}\u00a0${card.slice(3)}` : card;
}
