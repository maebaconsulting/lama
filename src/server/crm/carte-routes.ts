/**
 * Carte de fidélité sur ticket (conception du 15/12/2026, § 2 et § 3) :
 * `POST /api/clients/{id}/card` pose le code de la cliente s'il manque (ou le
 * remplace avec `replace: true`), puis imprime le ticket. Le code est
 * enregistré même si l'impression échoue : la réponse porte alors
 * `print_error`, et un nouvel appui réimprime le même code.
 */
import type { OpenAPIHono } from "@hono/zod-openapi";
import { clientIp, currentAccount } from "../auth/middleware.ts";
import { logAudit, MAX_TARGET_LENGTH } from "../audit.ts";
import { nowOf } from "../clock.ts";
import { printCard } from "../impression/documents.ts";
import { printerAddress } from "../impression/routes.ts";
import { msg, requestLang, type MessageKey } from "../messages.ts";
import type { StorageBinding } from "../storage.ts";
import { formatCardCode } from "../../shared/carte.ts";
import { assignCard, replaceCard } from "./carte-code.ts";
import { readLoyaltySettings } from "./fidelite.ts";

const ID = /^[1-9]\d{0,9}$/;

const FAILURES: Record<"injoignable" | "papier" | "capot", MessageKey> = { injoignable: "impression.injoignable", papier: "impression.papier", capot: "impression.capot" };

/** Cible du journal au remplacement : « Aïcha : 482 915 → 731 064 », le nom raccourci pour garder les codes. */
function replaceTarget(name: string, before: string | null, after: string): string {
  const suffix = `\u00a0: ${before ? formatCardCode(before) : "-"}\u00a0→ ${formatCardCode(after)}`;
  const room = MAX_TARGET_LENGTH - [...suffix].length;
  const chars = [...name];
  return `${chars.length <= room ? name : `${chars.slice(0, Math.max(room - 1, 0)).join("")}…`}${suffix}`;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function mountCardRoutes(app: OpenAPIHono<any>): void {
  app.post("/api/clients/:id/card", async (c) => {
    const id = c.req.param("id");
    if (!ID.test(id)) return c.json({ error: msg(c, "vente.cliente_inconnue") }, 404);
    // Fidélité désactivée : le ticket promettrait des points qui ne se gagnent pas ; rien n'est enregistré.
    if (!(await readLoyaltySettings()).active) return c.json({ error: msg(c, "fidelite.inactive") }, 400);
    const body = (await c.req.json().catch(() => ({}))) as { replace?: unknown };
    const replace = body.replace === true;
    const clientId = Number(id);
    const storage = c.env.STORAGE as StorageBinding;
    const outcome = storage.transaction!((db) => {
      const row = db.prepare("SELECT name FROM clients WHERE id = ?").get(clientId) as { name: string } | undefined;
      if (!row) return null;
      if (replace) {
        const r = replaceCard(db, clientId)!;
        return { name: row.name, card: r.card, created: true, before: r.before };
      }
      const a = assignCard(db, clientId)!;
      return { name: row.name, card: a.card, created: a.created, before: undefined };
    });
    if (!outcome) return c.json({ error: msg(c, "vente.cliente_inconnue") }, 404);
    const now = nowOf(c);
    if (outcome.before !== undefined) {
      await logAudit({ accountId: currentAccount(c).id, action: "cliente.carte", target: replaceTarget(outcome.name, outcome.before, outcome.card), ip: clientIp(c), now });
    }
    const result = { card: outcome.card, created: outcome.created };
    const address = await printerAddress();
    if (!address) return c.json({ ...result, print_error: msg(c, "impression.non_reglee") });
    try {
      const sent = await printCard({ name: outcome.name, card: outcome.card }, address, requestLang(c), now);
      if (sent.ok) return c.json({ ...result, printed: true });
      return c.json({ ...result, print_error: msg(c, FAILURES[sent.reason]) });
    } catch (error) {
      console.error("Impression\u00a0:", error instanceof Error ? error.message : error);
      return c.json({ ...result, print_error: msg(c, "impression.injoignable") });
    }
  });
}
