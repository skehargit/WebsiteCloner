import fs from "fs";
import path from "path";
import * as cheerio from "cheerio";

// manage iframe shell page
export async function removeHiteshNextScripts(baseDir) {
  try {
    const indexPath = path.join(baseDir, "index.html");
    if (!fs.existsSync(indexPath)) return;
    const html = fs.readFileSync(indexPath, "utf-8");
    const $ = cheerio.load(html);

    // Detect iframe usage (shell page that embeds content)
    const iframeCount = $("iframe").length;
    if (iframeCount === 0) {
      console.log("🧹 Post-process: no iframe detected; skipping Next script removal");
      return;
    }

    // Host-agnostic removal: strip common Next runtime assets from shell
    const patterns = [
      /\/_next\/static\/.*\.js/i, 
      /\/_next\/.*webpack.*\.js/i,
      /\/_next\/.*framework.*\.js/i,
      /\/_next\/static\/chunks\/main-.*\.js/i,
      /\/_next\/static\/chunks\/main-app-.*\.js/i,
      /\/_next\/static\/chunks\/polyfills.*\.js/i,
      /\/_next\/static\/.*_buildManifest.*\.js/i,
      /\/_next\/static\/.*_ssgManifest.*\.js/i,
    ];

    let removed = 0;
    $("script[src]").each((_, el) => {
      const src = $(el).attr("src") || "";
      if (patterns.some((re) => re.test(src))) {
        $(el).remove();
        removed++;
      }
    });

    // Also remove inline __NEXT_DATA__ and data-nscript blocks on shell
    let inlineRemoved = 0;
    $("script:not([src])").each((_, el) => {
      const txt = ($(el).html() || "").toLowerCase();
      if (txt.includes("__next_data__")) {
        $(el).remove();
        inlineRemoved++;
      }
    });
    $("[data-nscript]").remove();

    if (removed + inlineRemoved > 0) {
      fs.writeFileSync(indexPath, $.html());
      console.log(`🧹 Post-processed index.html: removed ${removed} Next chunks and ${inlineRemoved} inline blocks due to iframe shell`);
    } else {
      console.log("🧹 Post-processed index.html: no matching Next chunks found to remove");
    }
  } catch (e) {
    console.warn(`⚠️ Post-process (removeHiteshNextScripts) failed: ${e.message}`);
  }
}
