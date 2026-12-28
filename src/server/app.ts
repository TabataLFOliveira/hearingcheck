import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express, { type NextFunction, type Request, type Response } from "express";
import type { DatabaseSync } from "node:sqlite";
import { THANKS_LEAD } from "../shared/copy.js";
import type { AnswerValue, TrackingInput } from "../shared/types.js";
import { ANSWER_VALUES } from "../shared/types.js";
import {
  authenticate,
  closeSession,
  createAdminSession,
  createLead,
  createSession,
  DbError,
  deleteAdminSession,
  finishSession,
  getLead,
  isLeadStatus,
  isLevel,
  isOrigin,
  issueSessionAccess,
  listLeads,
  readPublicSession,
  saveAnswer,
  sessionAccessAllowed,
  summarize,
  updateLeadStatus,
  userForToken,
  type StaffUser,
} from "./db.js";
import {
  adminCookie,
  allowLogin,
  allowNewSession,
  clearCookie,
  originAllowed,
  securityHeaders,
  sessionCookie,
} from "./security.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const indexHtml = path.join(root, "dist", "index.html");

type AuthedRequest = Request & { staff?: StaffUser };

function cookieValue(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key !== name) continue;
    try {
      return decodeURIComponent(rest.join("="));
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function routeId(value: string | string[] | undefined): string {
  const id = Array.isArray(value) ? value[0] : value;
  if (!id) throw new DbError(404, "Não encontrado.");
  return id;
}

function sendError(res: Response, error: unknown): void {
  if (error instanceof DbError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  console.error(error);
  res.status(500).json({ error: "Não foi possível concluir agora." });
}

function asyncRoute(handler: (req: AuthedRequest, res: Response) => Promise<void>) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    handler(req, res).catch((error: unknown) => {
      if (res.headersSent) {
        next(error);
        return;
      }
      sendError(res, error);
    });
  };
}

const TEST_COOKIE_SECONDS = 24 * 60 * 60;
const ADMIN_COOKIE_SECONDS = 12 * 60 * 60;

export function createApp(db: DatabaseSync) {
  const app = express();
  if (process.env.RENDER) app.set("trust proxy", 1);
  app.disable("x-powered-by");
  app.use(securityHeaders);
  app.use(express.json({ limit: "32kb" }));

  function requireStaff(req: AuthedRequest): StaffUser {
    const token = cookieValue(req.header("cookie"), "hc_admin");
    if (!token) throw new DbError(401, "Sessão expirada.");
    const staff = userForToken(db, token);
    if (!staff) throw new DbError(401, "Sessão expirada.");
    return staff;
  }

  function requireTest(req: AuthedRequest, sessionId: string): void {
    if (!sessionAccessAllowed(db, sessionId, cookieValue(req.header("cookie"), "hc_test"))) {
      throw new DbError(401, "Sessão do teste expirada.");
    }
  }

  function requireSameOrigin(req: AuthedRequest): void {
    if (!originAllowed(req)) throw new DbError(403, "Origem da requisição recusada.");
  }

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, service: "hearingcheck" });
  });

  app.post(
    "/api/sessions",
    asyncRoute(async (req, res) => {
      const body = req.body ?? {};
      if (body.purposeAccepted !== true || body.dataAccepted !== true) {
        throw new DbError(400, "Aceite os dois termos para iniciar.");
      }
      const tracking = body.tracking ?? {};
      if (typeof tracking !== "object" || tracking == null || Array.isArray(tracking)) {
        throw new DbError(400, "Origem inválida.");
      }
      if (!allowNewSession(req)) throw new DbError(429, "Muitas tentativas. Aguarde um pouco e tente de novo.");
      const name = String(body.name ?? "");
      const whatsapp = String(body.whatsapp ?? "");
      db.exec("BEGIN");
      try {
        const id = createSession(db, tracking as TrackingInput);
        const lead = createLead(db, id, name, whatsapp);
        const token = issueSessionAccess(db, id);
        db.exec("COMMIT");
        res.setHeader("Set-Cookie", sessionCookie(token, req, TEST_COOKIE_SECONDS));
        res.status(201).json({ id, conversion: "Lead", origin: lead.origin });
      } catch (error) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // The transaction was already closed.
        }
        throw error;
      }
    }),
  );

  app.get(
    "/api/sessions/:id",
    asyncRoute(async (req, res) => {
      const id = routeId(req.params.id);
      requireTest(req, id);
      res.json(readPublicSession(db, id));
    }),
  );

  app.post(
    "/api/sessions/:id/answers",
    asyncRoute(async (req, res) => {
      const id = routeId(req.params.id);
      requireTest(req, id);
      const value = req.body?.value as AnswerValue;
      const questionId = req.body?.questionId;
      if (!Number.isInteger(questionId)) throw new DbError(400, "Pergunta inválida.");
      if (!ANSWER_VALUES.includes(value)) throw new DbError(400, "Resposta inválida.");
      saveAnswer(db, id, questionId, value);
      res.json({ ok: true });
    }),
  );

  app.post(
    "/api/sessions/:id/finish",
    asyncRoute(async (req, res) => {
      const id = routeId(req.params.id);
      requireTest(req, id);
      res.json(finishSession(db, id));
    }),
  );

  app.post(
    "/api/sessions/:id/close",
    asyncRoute(async (req, res) => {
      const id = routeId(req.params.id);
      requireTest(req, id);
      closeSession(db, id);
      res.json({ message: THANKS_LEAD });
    }),
  );

  app.post(
    "/api/admin/login",
    asyncRoute(async (req, res) => {
      requireSameOrigin(req);
      if (!allowLogin(req)) throw new DbError(429, "Muitas tentativas. Aguarde um pouco e tente de novo.");
      const email = String(req.body?.email ?? "");
      const password = String(req.body?.password ?? "");
      const staff = authenticate(db, email, password);
      if (!staff) throw new DbError(401, "E-mail ou senha incorretos.");
      const token = createAdminSession(db, staff.id);
      res.setHeader("Set-Cookie", adminCookie(token, req, ADMIN_COOKIE_SECONDS));
      res.json({ email: staff.email, name: staff.name, role: staff.role });
    }),
  );

  app.post(
    "/api/admin/logout",
    asyncRoute(async (req, res) => {
      const token = cookieValue(req.header("cookie"), "hc_admin");
      if (token) deleteAdminSession(db, token);
      res.setHeader("Set-Cookie", clearCookie("hc_admin", req));
      res.json({ ok: true });
    }),
  );

  app.get(
    "/api/admin/me",
    asyncRoute(async (req, res) => {
      const staff = requireStaff(req);
      res.json({ email: staff.email, name: staff.name, role: staff.role });
    }),
  );

  app.get(
    "/api/admin/summary",
    asyncRoute(async (req, res) => {
      requireStaff(req);
      const days = Number(req.query.days ?? 30);
      if (!Number.isInteger(days) || days < 1 || days > 365) throw new DbError(400, "Período inválido.");
      res.json(summarize(db, days));
    }),
  );

  app.get(
    "/api/admin/leads",
    asyncRoute(async (req, res) => {
      const staff = requireStaff(req);
      const status = req.query.status;
      const origin = req.query.origin;
      const level = req.query.level === undefined ? undefined : Number(req.query.level);
      if (status !== undefined && !isLeadStatus(status)) throw new DbError(400, "Status inválido.");
      if (origin !== undefined && !isOrigin(origin)) throw new DbError(400, "Origem inválida.");
      if (level !== undefined && !isLevel(level)) throw new DbError(400, "Nível inválido.");
      const days = req.query.days === undefined ? undefined : Number(req.query.days);
      if (days !== undefined && (!Number.isInteger(days) || days < 1 || days > 365)) {
        throw new DbError(400, "Período inválido.");
      }
      res.json({
        leads: listLeads(db, {
          status: isLeadStatus(status) ? status : undefined,
          origin: isOrigin(origin) ? origin : undefined,
          level: isLevel(level) ? level : undefined,
          days,
        }, staff.role),
      });
    }),
  );

  app.get(
    "/api/admin/leads/:id",
    asyncRoute(async (req, res) => {
      const staff = requireStaff(req);
      const lead = getLead(db, routeId(req.params.id), staff.role);
      if (!lead) throw new DbError(404, "Lead não encontrado.");
      res.json(lead);
    }),
  );

  app.patch(
    "/api/admin/leads/:id",
    asyncRoute(async (req, res) => {
      requireSameOrigin(req);
      const staff = requireStaff(req);
      if (!isLeadStatus(req.body?.status)) throw new DbError(400, "Status inválido.");
      res.json(updateLeadStatus(db, routeId(req.params.id), req.body.status, staff.role));
    }),
  );

  if (existsSync(indexHtml)) {
    app.use(express.static(path.dirname(indexHtml), { index: false }));
    app.get("*", (req, res, next) => {
      if (req.path.startsWith("/api")) {
        next();
        return;
      }
      res.sendFile(indexHtml);
    });
  }

  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "Não encontrado." });
  });

  return app;
}
