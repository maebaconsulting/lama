/**
 * QR code de la carte de fidélité pour l'imprimante thermique : encodé par
 * `uqr` (correction M, marge de 4 modules), agrandi en modules carrés d'au
 * moins un point, largeur complétée à un multiple de 8 pour `GS v 0`. Imprimé
 * en image comme le logo : ne dépend pas de la commande QR de l'imprimante.
 */
import { encode } from "uqr";
import type { PrintImage } from "./image-logo.ts";

/** Image noir et blanc du QR code de `text`, d'environ `targetDots` points de côté (8 points par mm). */
export function qrImage(text: string, targetDots = 280): PrintImage {
  const { data, size } = encode(text, { ecc: "M", border: 4 });
  const module = Math.max(1, Math.floor(targetDots / size));
  const height = size * module;
  const width = Math.ceil(height / 8) * 8;
  const bytesWide = width / 8;
  const bits = Buffer.alloc(bytesWide * height);
  for (let y = 0; y < height; y++) {
    const row = data[Math.floor(y / module)];
    for (let x = 0; x < height; x++) {
      if (row[Math.floor(x / module)]) bits[y * bytesWide + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return { width, height, bits };
}
