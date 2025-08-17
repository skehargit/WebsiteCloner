import fs from "fs";
import path from "path";
import { puppeteerCloneSite } from "./toolHelpers/puppeteerCloneSite.js";
import { removeHiteshNextScripts } from "./postProcess/removeNextScripts.js";

export async function cloneSite(siteUrl, options = {}) {
  // Determine folder name from domain
  let folderName;
  try {
    const { hostname } = new URL(siteUrl);
    folderName = hostname.replace(/[^a-zA-Z0-9-_]/g, "_");
  } catch {
    folderName = "cloned_" + Date.now();
  }
  const parentDir = path.join(process.cwd(), "cloned_sites");
  if (!fs.existsSync(parentDir)) {
    fs.mkdirSync(parentDir, { recursive: true });
  }
  let baseDir = path.join(parentDir, folderName);
  if (fs.existsSync(baseDir)) {
    baseDir += "_" + Date.now();
  }
  console.log(`📂 Creating folder: ./${path.relative(process.cwd(), baseDir)}`);
  fs.mkdirSync(baseDir, { recursive: true });

  // Resolve crawl scope: landing (index only) or all (paginate)
  const { mode = "all", maxPages } = options || {};
  const effectiveMaxPages = mode === "landing" ? 1 : (Number(process.env.CLONE_MAX_PAGES) || maxPages || undefined);
  if (mode === "landing") {
    console.log("🌐 Mode: landing (index.html only)");
  } else {
    console.log("🌐 Mode: all pages (pagination enabled)");
  }

  // Puppeteer-based cloning with organized folders (styles, js, images, videos)
  await puppeteerCloneSite(siteUrl, baseDir, new Set(), effectiveMaxPages);

  // Post-process: remove problematic Next.js scripts for hitesh.ai (safe no-op for others)
  try {
    await removeHiteshNextScripts(baseDir);
  } catch (e) {
    console.warn(`⚠️ Post-processing failed: ${e.message}`);
  }

  console.log(`✅ Site saved to ./${path.relative(process.cwd(), baseDir)}`);
  console.log(
    '👉 To preview your site, open index.html in the cloned folder and select "Open with Live Server" or click the "Go Live" button in VS Code.'
  );
  console.log(
    "Then open this link if Live Server is running: http://127.0.0.1:5500/" +
      path
        .relative(process.cwd(), path.join(baseDir, "index.html"))
        .replace(/\\/g, "/")
  );

  return `Site cloned to ./${path.relative(process.cwd(), baseDir)}`;
}
