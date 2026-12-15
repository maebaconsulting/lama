import assert from "node:assert/strict";
import { test } from "node:test";
import jsQR from "jsqr";
import { qrImage } from "./qr.ts";

/** Image du QR code de la carte de fidélité, au format raster `GS v 0`. */

test("qrImage : largeur multiple de 8, au plus 576 points, décodé par jsQR en 482915", () => {
  const img = qrImage("482915");
  assert.equal(img.width % 8, 0);
  assert.ok(img.width <= 576 && img.width >= 200, `largeur ${img.width}`);
  assert.equal(img.bits.length, (img.width / 8) * img.height);
  const rgba = new Uint8ClampedArray(img.width * img.height * 4);
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const black = (img.bits[y * (img.width / 8) + (x >> 3)] >> (7 - (x & 7))) & 1;
      const i = (y * img.width + x) * 4;
      rgba[i] = rgba[i + 1] = rgba[i + 2] = black ? 0 : 255;
      rgba[i + 3] = 255;
    }
  }
  assert.equal(jsQR(rgba, img.width, img.height)?.data, "482915");
});
