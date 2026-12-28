import path from "node:path";
import { DEMO_PASSWORD } from "../shared/copy.js";
import { createApp } from "./app.js";
import { openDatabase } from "./db.js";

const hosted = Boolean(process.env.RENDER || process.env.NODE_ENV === "production");
const panelPassword = process.env.HEARINGCHECK_DEMO_PASSWORD ?? "";
if (hosted && (panelPassword.length < 12 || panelPassword === DEMO_PASSWORD)) {
  console.error("Defina HEARINGCHECK_DEMO_PASSWORD com pelo menos 12 caracteres antes de publicar.");
  process.exit(1);
}

const dbPath = process.env.HEARINGCHECK_DB ?? path.join(process.cwd(), "data", "hearingcheck.sqlite");
const seedDemo = hosted ? process.env.HEARINGCHECK_SEED === "1" : process.env.HEARINGCHECK_SEED !== "0";
const db = openDatabase(dbPath, { seedDemo });
const app = createApp(db);
const port = Number(process.env.PORT ?? 8787);
const host = process.env.HOST ?? "0.0.0.0";

app.listen(port, host, () => {
  console.log(`HearingCheck em http://${host}:${port}`);
});
