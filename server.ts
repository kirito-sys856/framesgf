import "dotenv/config";
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isGeminiConfigured } from "./server/gemini.ts";
import { handleAnalyzeVideo } from "./server/routes/analyze.ts";
import { handleEditorPatch } from "./server/routes/editorChat.ts";
import { handleGenerateReelPack, handleYtToSkill } from "./server/routes/growth.ts";
import { handleDirectorPlan } from "./server/routes/director.ts";
import { handleLyricsSearch } from "./server/routes/lyrics.ts";
import {
  handleMediaProxy,
  handleMediaSearch,
  handleMediaStatus,
  handleUnsplashDownload,
} from "./server/routes/media.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === "production";

async function startServer() {
  const app = express();
  const defaultJson = express.json({ limit: "1mb" });
  const uploadJson = express.json({ limit: "25mb" });

  // Lightweight readiness check so the UI can show a clean setup banner if key is missing
  app.get("/api/health", (_req, res) => {
    res.json({
      ok: true,
      geminiConfigured: isGeminiConfigured(),
    });
  });

  app.post("/api/analyze", uploadJson, (req, res) => {
    void handleAnalyzeVideo(req, res);
  });

  app.post("/api/editor/patch", defaultJson, (req, res) => {
    void handleEditorPatch(req, res);
  });

  app.post("/api/growth/reel-pack", defaultJson, (req, res) => {
    void handleGenerateReelPack(req, res);
  });

  app.post("/api/growth/yt-to-skill", defaultJson, (req, res) => {
    void handleYtToSkill(req, res);
  });

  app.post("/api/director/plan", uploadJson, (req, res) => {
    void handleDirectorPlan(req, res);
  });

  app.get("/api/media/status", (req, res) => {
    handleMediaStatus(req, res);
  });

  app.get("/api/media/search", (req, res) => {
    void handleMediaSearch(req, res);
  });

  app.get("/api/media/proxy", (req, res) => {
    void handleMediaProxy(req, res);
  });

  app.post("/api/media/unsplash/download", defaultJson, (req, res) => {
    void handleUnsplashDownload(req, res);
  });

  app.get("/api/lyrics/search", (req, res) => {
    void handleLyricsSearch(req, res);
  });

  app.all("/api/*", (_req, res) => {
    res.status(404).json({ error: "NOT_FOUND", message: "API endpoint not found." });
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
