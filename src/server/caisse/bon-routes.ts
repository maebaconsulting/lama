/**
 * Routes des bons de prestation (option `caisse.bons`) : émission depuis un
 * rendez-vous ou au comptoir (idempotente par `request_id`), bons d'un jour,
 * un bon, son annulation motivée, le bon de 80 mm. Gérante et réception
 * seulement (`permissions.ts`). L'émission est refusée tant que l'option est
 * inactive ; lire, encaisser et annuler restent possibles ensuite, pour
 * solder les bons émis avant de la désactiver.
 */
import type { OpenAPIHono } from "@hono/zod-openapi";
import { clientIp, currentAccount } from "../auth/middleware.ts";
import { logAudit } from "../audit.ts";
import { nowOf } from "../clock.ts";
import { printAfterSlip } from "../impression/routes.ts";
import { localize, msg, requestLang } from "../messages.ts";
import { getSetting } from "../settings.ts";
import type { StorageBinding } from "../storage.ts";
import { doualaDay } from "../../shared/caisse.ts";
import { cancelSlip, daySlips, issueSlip, openSlipOf, parseCancelReason, parseSlipRequest, readSlip, slipNumber, slipRows } from "./bon.ts";
import { closingIdentity } from "./cloture-routes.ts";
import { validDay } from "./cloture.ts";
import { documentLogo, renderRows } from "./ticket-pdf.ts";
import { SaleError } from "./vente.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function mountBonRoutes(app: OpenAPIHono<any>): void {
  const storage = (c: { env: { STORAGE: unknown } }) => c.env.STORAGE as StorageBinding;

  // Bons d'un jour (`?date=`, aujourd'hui à Douala par défaut), ou bon en attente d'un rendez-vous (`?appointment_id=`).
  app.get("/api/cash/slips", (c) => {
    const appointment = c.req.query("appointment_id");
    if (appointment !== undefined) {
      if (!/^[1-9]\d{0,9}$/.test(appointment)) return c.json({ error: msg(c, "vente.rdv_inconnu") }, 400);
      const slip = storage(c).transaction!((db) => openSlipOf(db, Number(appointment)));
      return c.json({ slips: slip ? [slip] : [] });
    }
    const day = c.req.query("date") ?? doualaDay(nowOf(c));
    if (!validDay(day)) return c.json({ error: msg(c, "vente.date") }, 400);
    return c.json({ slips: storage(c).transaction!((db) => daySlips(db, day)) });
  });

  app.get("/api/cash/slips/:id", (c) => {
    const slip = storage(c).transaction!((db) => readSlip(db, Number(c.req.param("id"))));
    return slip ? c.json({ slip }) : c.json({ error: msg(c, "bon.introuvable") }, 404);
  });

  // Émission : `print: true` l'envoie aussi à l'imprimante de tickets (jamais pour une demande rejouée).
  app.post("/api/cash/slips", async (c) => {
    const account = currentAccount(c);
    if (!(await getSetting<boolean>("caisse.bons"))) return c.json({ error: msg(c, "bon.desactive") }, 403);
    const body = await c.req.json().catch(() => ({}));
    const now = nowOf(c);
    try {
      const req = parseSlipRequest(body);
      const result = storage(c).transaction!((db) => issueSlip(db, req, { now, accountId: account.id }));
      const slip = storage(c).transaction!((db) => readSlip(db, result.id))!;
      if (result.replay) return c.json({ slip }, 200);
      await logAudit({ accountId: account.id, action: "bon.emis", target: `${slipNumber(slip)} · ${slip.client_name ?? ""}`, ip: clientIp(c), now });
      const printed = (body as { print?: unknown }).print === true ? await printAfterSlip(c, slip.id) : {};
      return c.json({ slip, ...printed }, 201);
    } catch (error) {
      if (error instanceof SaleError) return c.json({ error: localize(c, error.message), ...error.extra }, error.status);
      throw error;
    }
  });

  // Annulation motivée : la gérante, ou la réception si la gérante l'a permis (`caisse.bons_annulation_reception`).
  app.post("/api/cash/slips/:id/cancel", async (c) => {
    const account = currentAccount(c);
    if (account.role !== "manager" && !(await getSetting<boolean>("caisse.bons_annulation_reception"))) {
      return c.json({ error: msg(c, "bon.annulation_gerante") }, 403);
    }
    const id = Number(c.req.param("id"));
    const now = nowOf(c);
    try {
      const reason = parseCancelReason(await c.req.json().catch(() => ({})));
      storage(c).transaction!((db) => cancelSlip(db, id, { reason, now, accountId: account.id }));
      const slip = storage(c).transaction!((db) => readSlip(db, id))!;
      await logAudit({ accountId: account.id, action: "bon.annule", target: `${slipNumber(slip)} · ${reason}`, ip: clientIp(c), now });
      return c.json({ slip }, 200);
    } catch (error) {
      if (error instanceof SaleError) return c.json({ error: localize(c, error.message), ...error.extra }, error.status);
      throw error;
    }
  });

  // Bon de 80 mm, dans la langue de l'écran qui l'imprime (document interne, sans prix).
  app.get("/api/cash/slips/:id/pdf", async (c) => {
    const slip = storage(c).transaction!((db) => readSlip(db, Number(c.req.param("id"))));
    if (!slip) return c.json({ error: msg(c, "bon.introuvable") }, 404);
    try {
      const identity = await closingIdentity();
      const logo = await documentLogo();
      const name = `bon-${slip.day}-${slip.seq}`;
      const pdf = await renderRows(slipRows(slip, identity, requestLang(c), { logo: logo !== null }), { title: name, author: identity.nom, date: slip.issued_at }, { logo });
      const disposition = c.req.query("telecharger") === "1" ? "attachment" : "inline";
      return c.body(new Uint8Array(pdf), 200, {
        "Content-Type": "application/pdf",
        "Content-Disposition": `${disposition}; filename="${name}.pdf"`,
        "Cache-Control": "private, no-store",
      });
    } catch (error) {
      console.error(error instanceof Error ? error : String(error));
      return c.json({ error: msg(c, "bon.pdf_echec") }, 500);
    }
  });
}
