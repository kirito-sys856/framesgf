import "dotenv/config";
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isGeminiConfigured } from "./server/gemini.ts";
import { handleAnalyzeVideo } from "./server/routes/analyze.ts";
import { handleEditorPatch } from "./server/routes/editorChat.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === "production";

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "25mb" }));

  // Lightweight readiness check so the UI can show a clean setup banner if key is missing
  app.get("/api/health", (_req, res) => {
    res.json({
      ok: true,
      geminiConfigured: isGeminiConfigured(),
    });
  });

  app.post("/api/analyze", (req, res) => {
    void handleAnalyzeVideo(req, res);
  });

  app.post("/api/editor/patch", (req, res) => {
    void handleEditorPatch(req, res);
  });

  if (isProduction) {
    const distDir = path.resolve(__dirname, "dist");
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get("*", (_req, res) => {
        res.sendFile(path.join(distDir, "index.html"));
      });
    }
  } else {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`FrameVault server listening on http://localhost:${PORT}`);
  });
}

void startServer();
