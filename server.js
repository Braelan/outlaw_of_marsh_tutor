import { createServer } from "node:http";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.join(__dirname, "public");
const port = Number(process.env.PORT || 4173);

const wikiBase = "https://zh.wikisource.org";
const mainTitle = "水滸傳_(120回本)";
const chapterCache = new Map();
const translationCache = new Map();
let tocCache = null;

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon"
};

async function detectPdfFile() {
  const entries = await readdir(__dirname, { withFileTypes: true });
  const pdf = entries.find((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".pdf"));
  return pdf?.name ?? null;
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(JSON.stringify(payload));
}

function sendText(res, status, text, contentType = "text/plain; charset=utf-8") {
  res.writeHead(status, {
    "Content-Type": contentType,
    "Cache-Control": "no-store"
  });
  res.end(text);
}

async function serveStatic(req, res, pathname) {
  const safePath = pathname === "/" ? "/index.html" : pathname;
  const candidatePaths = [safePath];

  if (!path.extname(safePath)) {
    candidatePaths.push(`${safePath}.html`);
    candidatePaths.push(path.join(safePath, "index.html"));
  }

  for (const candidate of candidatePaths) {
    const filePath = path.normalize(path.join(publicDir, candidate));
    if (!filePath.startsWith(publicDir)) {
      sendText(res, 403, "Forbidden");
      return;
    }

    try {
      const fileStat = await stat(filePath);
      if (!fileStat.isFile()) {
        continue;
      }

      const ext = path.extname(filePath).toLowerCase();
      const contentType = mimeTypes[ext] || "application/octet-stream";
      const data = await readFile(filePath);
      res.writeHead(200, { "Content-Type": contentType });
      res.end(data);
      return;
    } catch {}
  }

  sendText(res, 404, "Not found");
}

async function serveWorkspaceFile(res, relativePath) {
  const filePath = path.normalize(path.join(__dirname, relativePath));
  if (!filePath.startsWith(__dirname)) {
    sendText(res, 403, "Forbidden");
    return;
  }

  try {
    const ext = path.extname(filePath).toLowerCase();
    const contentType = mimeTypes[ext] || "application/octet-stream";
    const data = await readFile(filePath);
    res.writeHead(200, { "Content-Type": contentType });
    res.end(data);
  } catch {
    sendText(res, 404, "Not found");
  }
}

function decodeHtmlEntities(input) {
  return input
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function stripTags(input) {
  return decodeHtmlEntities(
    input
      .replace(/<rt[\s\S]*?<\/rt>/gi, "")
      .replace(/<rp[\s\S]*?<\/rp>/gi, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/p>/gi, "\n\n")
      .replace(/<\/dd>/gi, "\n")
      .replace(/<\/li>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
  )
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

async function fetchText(url) {
  const response = await fetch(url, {
    headers: {
      "User-Agent": "WaterMarginReader/1.0"
    }
  });

  if (!response.ok) {
    throw new Error(`Request failed: ${response.status}`);
  }

  return response.text();
}

async function loadChapters() {
  if (tocCache) {
    return tocCache;
  }

  const raw = await fetchText(
    `${wikiBase}/w/index.php?title=${encodeURIComponent(mainTitle)}&action=raw`
  );

  const chapters = [];
  let index = 0;

  for (const line of raw.split(/\r?\n/)) {
    const match = line.match(/^\*\s*\[\[\/([^|\]]+)\|([^\]]+)\]\]\s*(.*)$/);
    if (!match) continue;

    const slug = match[1].trim();
    const shortTitle = match[2].trim();
    const longTitle = match[3].replace(/'''+|'''/g, "").trim();

    chapters.push({
      id: `${index}`,
      index,
      slug,
      shortTitle,
      title: `${shortTitle} ${longTitle}`.trim(),
      sourceTitle: `${mainTitle}/${slug}`
    });
    index += 1;
  }

  tocCache = chapters;
  return chapters;
}

function parseRenderedChapter(html) {
  const article = html
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "");

  const paragraphMatches = [...article.matchAll(/<(p|dd)[^>]*>([\s\S]*?)<\/\1>/gi)];
  return paragraphMatches
    .map((match) => stripTags(match[2]))
    .filter((paragraph) => {
      if (!paragraph) return false;
      if (paragraph.includes("维基文库")) return false;
      if (paragraph.includes("返回頂部")) return false;
      if (paragraph.startsWith("此明朝作品")) return false;
      if (paragraph.startsWith("Public domain")) return false;
      return true;
    });
}

async function loadChapterBySlug(slug) {
  if (chapterCache.has(slug)) {
    return chapterCache.get(slug);
  }

  const chapters = await loadChapters();
  const chapter = chapters.find((entry) => entry.slug === slug);

  if (!chapter) {
    throw new Error("Unknown chapter");
  }

  const html = await fetchText(
    `${wikiBase}/w/index.php?title=${encodeURIComponent(chapter.sourceTitle)}&action=render&variant=zh-hans`
  );

  const paragraphs = parseRenderedChapter(html);
  const payload = { ...chapter, paragraphs };
  chapterCache.set(slug, payload);
  return payload;
}

async function translateTexts(texts) {
  const results = [];

  for (const text of texts) {
    const normalized = `${text || ""}`.trim();
    if (!normalized) {
      results.push("");
      continue;
    }

    if (translationCache.has(normalized)) {
      results.push(translationCache.get(normalized));
      continue;
    }

    try {
      const url =
        "https://translate.googleapis.com/translate_a/single?client=gtx&sl=zh-CN&tl=en&dt=t&q=" +
        encodeURIComponent(normalized);
      const response = await fetch(url, {
        headers: { "User-Agent": "WaterMarginReader/1.0" }
      });
      const json = await response.json();
      const translated = Array.isArray(json?.[0])
        ? json[0].map((entry) => entry?.[0] || "").join("").trim()
        : "";
      translationCache.set(normalized, translated);
      results.push(translated);
    } catch {
      results.push("");
    }
  }

  return results;
}

function collectJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      try {
        const body = Buffer.concat(chunks).toString("utf8");
        resolve(body ? JSON.parse(body) : {});
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const pathname = decodeURIComponent(url.pathname);

    if (req.method === "GET" && pathname === "/api/book-info") {
      const pdfFile = await detectPdfFile();
      sendJson(res, 200, {
        pdfFile,
        title: "Outlaws of the Marsh Study Reader"
      });
      return;
    }

    if (req.method === "GET" && pathname === "/api/health") {
      sendJson(res, 200, { ok: true });
      return;
    }

    if (req.method === "GET" && pathname === "/api/chapters") {
      const chapters = await loadChapters();
      sendJson(res, 200, { chapters });
      return;
    }

    if (req.method === "GET" && pathname === "/api/chapter") {
      const slug = url.searchParams.get("slug");
      if (!slug) {
        sendJson(res, 400, { error: "Missing slug" });
        return;
      }
      const chapter = await loadChapterBySlug(slug);
      sendJson(res, 200, chapter);
      return;
    }

    if (req.method === "POST" && pathname === "/api/translate") {
      const body = await collectJsonBody(req);
      const texts = Array.isArray(body.texts) ? body.texts.slice(0, 32) : [];
      const translations = await translateTexts(texts);
      sendJson(res, 200, { translations });
      return;
    }

    if (req.method === "GET" && pathname === "/book.pdf") {
      const pdfFile = await detectPdfFile();
      if (!pdfFile) {
        sendText(res, 404, "No PDF found");
        return;
      }
      await serveWorkspaceFile(res, pdfFile);
      return;
    }

    await serveStatic(req, res, pathname);
  } catch (error) {
    sendJson(res, 500, {
      error: "Server error",
      detail: error instanceof Error ? error.message : String(error)
    });
  }
});

server.listen(port, () => {
  console.log(`Water Margin reader running at http://localhost:${port}`);
});
