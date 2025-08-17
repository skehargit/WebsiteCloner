import fs from "fs";
import path from "path";
import puppeteer from "puppeteer";
import * as cheerio from "cheerio";
import axios from "axios";
import { URL } from "url";
import beautify from "js-beautify";
import crypto from "crypto";

/**
 * Clone a website using Puppeteer with organized folder structure
 * @param {string} siteUrl - URL of the website to clone
 * @param {string} baseDir - Base directory to save the cloned site
 * @param {Set} visited - Set of already visited URLs
 * @param {number} maxPages - Maximum number of pages to clone
 * @returns {Promise<void>}
 */
export async function puppeteerCloneSite(
  siteUrl,
  baseDir,
  visited = new Set(),
  maxPages
) {
  // Create organized folder structure (no html folder)
  const cssDir = path.join(baseDir, "styles");
  const jsDir = path.join(baseDir, "js");
  const imgDir = path.join(baseDir, "images");
  const videoDir = path.join(baseDir, "videos");

  // Create directories if they don't exist
  for (const dir of [cssDir, jsDir, imgDir, videoDir]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  /**
   * Sanitize DOM by removing Next.js/Vercel bootstrapping and analytics scripts that
   * can inject client-side overlays or fail in a local static context.
   * @param {CheerioStatic} $
   */
  function sanitizeNextRuntime($) {
    try {
      // Keep Next runtime; remove only analytics/telemetry scripts
      $("script[src]").each((_, el) => {
        const src = $(el).attr("src") || "";
        const blocked = [
          "plausible",
          "@dub/analytics",
          "/_proxy/plausible",
          "vercel-analytics",
          "gtag",
          "google-analytics.com",
          "umami",
          "segment",
        ];
        if (blocked.some((k) => src.includes(k))) {
          $(el).remove();
        }
      });

      // Keep __NEXT_DATA__; remove only inline analytics initializers
      $("script:not([src])").each((_, el) => {
        const txt = ($(el).html() || "").toLowerCase();
        if (
          txt.includes("next-plausible-init") ||
          txt.includes("plausible") ||
          txt.includes("vercel-analytics") ||
          txt.includes("gtag")
        ) {
          $(el).remove();
        }
      });

      // Remove Next.js route announcer custom element if present
      $("next-route-announcer").remove();

      // Keep preloads

      // Remove script tags added via data-nscript markers
      $("[data-nscript]").remove();
    } catch (_) {
      // best-effort; ignore
    }
  }

  // Determine max pages from env or default
  const effectiveMaxPages =
    Number(process.env.CLONE_MAX_PAGES) || maxPages || 100;

  // Launch puppeteer browser
  const browser = await puppeteer.launch({
    headless: "new",
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  });

  const toVisit = [siteUrl];
  let pageCount = 0;
  const processedResources = new Set(); // Track processed resources

  console.log(
    `🔍 Starting to crawl ${siteUrl} (max ${effectiveMaxPages} pages)`
  );

  try {
    while (toVisit.length > 0 && pageCount < effectiveMaxPages) {
      const currentUrl = toVisit.shift();
      if (visited.has(currentUrl)) continue;

      visited.add(currentUrl);
      pageCount++;
      console.log(
        `📄 Processing page ${pageCount}/${effectiveMaxPages}: ${currentUrl}`
      );

      // Open a new page
      const page = await browser.newPage();
      // Stealth-like setup to avoid bot detection returning SSR 404
      try {
        await page.setUserAgent(
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36"
        );
        await page.setExtraHTTPHeaders({ "Accept-Language": "en-US,en;q=0.9" });
        await page.setViewport({
          width: 1366,
          height: 768,
          deviceScaleFactor: 1,
        });
        await page.evaluateOnNewDocument(() => {
          // navigator.webdriver
          Object.defineProperty(navigator, "webdriver", { get: () => false });
          // chrome runtime
          window.chrome = { runtime: {} };
          // permissions
          const originalQuery = window.navigator.permissions.query;
          window.navigator.permissions.query = (parameters) =>
            parameters?.name === "notifications"
              ? Promise.resolve({ state: Notification.permission })
              : originalQuery(parameters);
          // languages
          Object.defineProperty(navigator, "languages", {
            get: () => ["en-US", "en"],
          });
          // plugins
          Object.defineProperty(navigator, "plugins", { get: () => [1, 2, 3] });
        });
      } catch {}

      // Hydration fail-safe: if Next.js throws early, kill hydration and keep static DOM
      try {
        const killSwitch = `(() => {\n  window.__NEXT_PREVENT_ERROR_OVERLAY__ = true;\n  let killed = false;\n  function removeNextScripts(){\n    if (killed) return;\n    killed = true;\n    // Remove external Next chunks
    document.querySelectorAll('script[src*="/_next/static/"]').forEach(s=>s.remove());\n    // Remove inline Next bootstrap blocks
    document.querySelectorAll('script#__NEXT_DATA__,script[data-nscript]')\n      .forEach(s=>{ try{s.remove();}catch{} });\n  }\n  function shouldKill(ev){\n    try {\n      const msg = (ev && (ev.message || (ev.reason && ev.reason.message))) || '';\n      const src = (ev && ev.filename) || '';\n      if (/Application error|hydration|Cannot read properties/i.test(String(msg))) return true;\n      if (src && src.indexOf('/_next/static/') !== -1) return true;\n    } catch {}\n    return false;\n  }\n  window.addEventListener('error', (ev)=>{\n    if (shouldKill(ev)) {\n      ev.preventDefault();\n      removeNextScripts();\n    }\n  }, true);\n  window.addEventListener('unhandledrejection', (ev)=>{\n    if (shouldKill(ev)) {\n      ev.preventDefault();\n      removeNextScripts();\n    }\n  }, true);\n  // Also set a timeout: if page stays blank due to Next, kill after 2s but only if there's content
  window.addEventListener('load', ()=>{\n    setTimeout(()=>{\n      if (!killed) {\n        const hasAppRoot = document.querySelector('#__next, [data-nextjs]');\n        const hasContent = document.body && document.body.innerText && document.body.innerText.trim().length > 0;\n        if (hasAppRoot && hasContent) { removeNextScripts(); }\n      }\n    }, 2000);\n  });\n})();`;
        await page.evaluateOnNewDocument(() => {
          document.body.innerHTML += `<script>${killSwitch}<\/script>`;
        });
      } catch {}

      // Enable request interception to track resources
      await page.setRequestInterception(true);

      // Track all resources loaded by the page
      const resources = {
        css: new Map(),
        js: new Map(),
        images: new Map(),
        videos: new Map(),
      };

      page.on("request", (request) => {
        request.continue();
      });

      page.on("response", async (response) => {
        const url = response.url();
        const resourceType = response.request().resourceType();

        // Skip if already processed or not a successful response
        if (processedResources.has(url) || !response.ok()) return;
        processedResources.add(url);

        try {
          // Process different resource types
          if (resourceType === "stylesheet") {
            const content = await response.text();
            resources.css.set(url, content);
          } else if (resourceType === "script") {
            const content = await response.text();
            resources.js.set(url, content);
          } else if (resourceType === "image") {
            const buffer = await response.buffer();
            resources.images.set(url, buffer);
          } else if (resourceType === "media") {
            const headers = response.headers();
            const ct = headers["content-type"] || headers["Content-Type"] || "";
            if (ct.includes("video/")) {
              const buffer = await response.buffer();
              resources.videos.set(url, { buffer, contentType: ct });
            }
          } else {
            // Some servers label videos as 'fetch' or 'xhr'; detect by content-type
            const headers = response.headers();
            const ct = headers["content-type"] || headers["Content-Type"] || "";
            if (ct.includes("video/")) {
              const buffer = await response.buffer();
              resources.videos.set(url, { buffer, contentType: ct });
            }
          }
        } catch (error) {
          console.warn(
            `⚠️ Failed to process resource ${url}: ${error.message}`
          );
        }
      });

      // Navigate to the URL with retries and 404 detection
      const navVariants = [
        {
          ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36",
          waitUntil: "networkidle2",
        },
        {
          ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1",
          waitUntil: "domcontentloaded",
        },
        {
          ua: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
          waitUntil: "load",
        },
      ];

      let loadedOk = false;
      for (const variant of navVariants) {
        try {
          await page.setUserAgent(variant.ua);
        } catch {}
        try {
          const response = await page.goto(currentUrl, {
            waitUntil: variant.waitUntil,
            timeout: 30000,
          });
          const status = response ? response.status() : 200;
          // Quick heuristic: if status >= 400, retry
          if (status >= 400) throw new Error(`HTTP ${status}`);
          // Detect Next.js error page by __NEXT_DATA__ statusCode 404
          const isNextError = await page.evaluate(() => {
            try {
              const el = document.querySelector("#__NEXT_DATA__");
              if (!el) return false;
              const data = JSON.parse(el.textContent || "{}");
              return (
                data?.props?.pageProps?.statusCode === 404 ||
                data?.page === "/_error"
              );
            } catch {
              return false;
            }
          });
          if (isNextError) throw new Error("Next runtime 404 detected");
          loadedOk = true;
          break;
        } catch (error) {
          console.warn(
            `⚠️ Retry navigation for ${currentUrl} due to: ${error.message}`
          );
        }
      }
      if (!loadedOk) {
        console.warn(
          `⚠️ Failed to load usable content for ${currentUrl}, skipping.`
        );
        await page.close();
        continue;
      }

      // Get the HTML content
      const html = await page.content();
      // Keep an untouched copy for SSR link discovery (avoid using modified $)
      const $orig = cheerio.load(html);
      const $ = cheerio.load(html);

      // Sanitize: remove Next.js/Vercel runtime & analytics that break local static rendering
      sanitizeNextRuntime($);

      // Process and save resources
      await processAndSaveResources(resources, $, baseDir, currentUrl);

      // Modify HTML to use local paths
      modifyHtmlToUseLocalPaths($, resources, currentUrl, siteUrl);

      // Save the HTML file
      const fileName = getHtmlFileName(currentUrl, siteUrl);
      const htmlPath = path.join(baseDir, fileName);
      const prettyHtml = beautify.html($.html(), {
        indent_size: 2,
        wrap_line_length: 120,
      });
      fs.writeFileSync(htmlPath, prettyHtml);

      // Find internal links to crawl
      if (pageCount < effectiveMaxPages) {
        // 1) From the live DOM (Puppeteer)
        const internalLinksLive = await page.evaluate(() => {
          const hrefs = new Set();
          document.querySelectorAll("a[href]").forEach((a) => {
            const href = a.href;
            if (!href) return;
            if (
              href.startsWith("javascript:") ||
              href.startsWith("mailto:") ||
              href.startsWith("#")
            )
              return;
            hrefs.add(href);
          });
          // rel=next/prev from link tags
          document
            .querySelectorAll(
              'link[rel="next" i][href], link[rel="prev" i][href]'
            )
            .forEach((l) => {
              try {
                hrefs.add(new URL(l.getAttribute("href"), location.href).href);
              } catch {}
            });
          return Array.from(hrefs);
        });

        // 2) From server HTML via Cheerio (captures SSR links) using ORIGINAL HTML, not modified
        const internalLinksSSR = (() => {
          const out = new Set();
          try {
            $orig("a[href]").each((_, el) => {
              const href = $orig(el).attr("href");
              if (
                !href ||
                href.startsWith("javascript:") ||
                href.startsWith("mailto:") ||
                href.startsWith("#")
              )
                return;
              try {
                out.add(new URL(href, currentUrl).href);
              } catch {}
            });
            $orig('link[rel="next"][href], link[rel="prev"][href]').each(
              (_, el) => {
                const href = $orig(el).attr("href");
                try {
                  out.add(new URL(href, currentUrl).href);
                } catch {}
              }
            );
          } catch {}
          return Array.from(out);
        })();

        const combined = Array.from(
          new Set([...(internalLinksLive || []), ...(internalLinksSSR || [])])
        );

        // Add extensionless variants for .html links to avoid server 404s on pretty-route sites
        const withVariants = new Set(combined);
        for (const link of combined) {
          try {
            const u = new URL(link);
            if (u.pathname.endsWith(".html")) {
              const noExt =
                u.pathname === "/index.html"
                  ? "/"
                  : u.pathname.replace(/\.html$/, "");
              const alt = new URL(noExt + u.search + u.hash, u.origin).href;
              withVariants.add(alt);
            }
          } catch {}
        }
        const baseUrlHostname = new URL(siteUrl).hostname;
        const newLinks = Array.from(withVariants).filter((link) => {
          try {
            const linkUrl = new URL(link);
            return linkUrl.hostname === baseUrlHostname && !visited.has(link);
          } catch {
            return false;
          }
        });

        toVisit.push(...newLinks);
        console.log(`📚 Found ${newLinks.length} new internal links`);
      }

      await page.close();
    }
  } catch (error) {
    console.error(`❌ Error during crawling: ${error.message}`);
  } finally {
    await browser.close();
    console.log(`✅ Crawling completed: ${pageCount} pages processed`);
  }
}

/**
 * Get HTML file name from URL
 * @param {string} url - Current URL
 * @param {string} baseUrl - Base URL of the site
 * @returns {string} - HTML file name
 */
function getHtmlFileName(url, baseUrl) {
  if (url === baseUrl) return "index.html";

  try {
    const urlObj = new URL(url);
    let fileName = urlObj.pathname;

    // Clean up the pathname

    if (fileName === "/") fileName = "index";

    // Incorporate query params to support pagination and distinct pages
    const search = urlObj.search ? urlObj.search.slice(1) : "";
    if (search) {
      const sanitizedSearch = search.replace(/[^a-zA-Z0-9._-]/g, "_");
      fileName = `${fileName}_${sanitizedSearch}`;
    }
    // if (fileName === '/') return 'index.html';
    fileName = fileName.replace(/\//g, "_").replace(/^_/, "");
    if (!fileName.endsWith(".html")) fileName += ".html";

    return fileName;
  } catch {
    return `page_${Date.now()}.html`;
  }
}

/**
 * Process and save resources (CSS, JS, images)
 * @param {Object} resources - Collected resources
 * @param {CheerioStatic} $ - Cheerio instance
 * @param {string} baseDir - Base directory
 * @param {string} currentUrl - Current URL
 */
async function processAndSaveResources(resources, $, baseDir, currentUrl) {
  const cssDir = path.join(baseDir, "styles");
  const jsDir = path.join(baseDir, "js");
  const imgDir = path.join(baseDir, "images");
  const videoDir = path.join(baseDir, "videos");

  // Process CSS files
  for (const [url, content] of resources.css.entries()) {
    const fileName = getResourceFileName(url, "css");
    const filePath = path.join(cssDir, fileName);
    fs.writeFileSync(filePath, content);
    console.log(`💾 Saved CSS: ${fileName}`);
  }

  // Process JS files
  for (const [url, content] of resources.js.entries()) {
    const fileName = getResourceFileName(url, "js");
    const filePath = path.join(jsDir, fileName);
    fs.writeFileSync(filePath, content);
    console.log(`💾 Saved JS: ${fileName}`);
  }

  // Process images
  for (const [url, buffer] of resources.images.entries()) {
    const effectiveUrl = resolveNextImageUrl(url, currentUrl);
    const fileName = getResourceFileName(effectiveUrl, "img");
    const filePath = path.join(imgDir, fileName);
    try {
      if (new URL(url, currentUrl).pathname.startsWith("/_next/image")) {
        // Fetch the original image, not the optimizer proxy buffer (often webp)
        const resp = await axios.get(effectiveUrl, {
          responseType: "arraybuffer",
        });
        fs.writeFileSync(filePath, Buffer.from(resp.data));
      } else {
        fs.writeFileSync(filePath, buffer);
      }
      console.log(`💾 Saved image: ${fileName}`);
    } catch (e) {
      console.warn(`⚠️ Failed to save image ${effectiveUrl}: ${e.message}`);
    }
  }

  // Process videos
  for (const [url, data] of resources.videos.entries()) {
    const fileName = getResourceFileName(url, "video", data.contentType);
    const filePath = path.join(videoDir, fileName);
    try {
      fs.writeFileSync(filePath, data.buffer);
      console.log(`💾 Saved video: ${fileName}`);
    } catch (e) {
      console.warn(`⚠️ Failed to save video ${url}: ${e.message}`);
    }
  }

  // Process inline resources that weren't caught by request interception
  await processInlineResources($, baseDir, currentUrl);
}

/**
 * Process inline resources (CSS, images) that weren't caught by request interception
 * @param {CheerioStatic} $ - Cheerio instance
 * @param {string} baseDir - Base directory
 * @param {string} currentUrl - Current URL
 */
async function processInlineResources($, baseDir, currentUrl) {
  const cssDir = path.join(baseDir, "styles");
  const imgDir = path.join(baseDir, "images");
  const videoDir = path.join(baseDir, "videos");

  // Process <link> tags that weren't caught
  $('link[rel="stylesheet"][href]').each(async (_, el) => {
    const href = $(el).attr("href");
    if (!href || href.startsWith("data:")) return;

    try {
      const absoluteUrl = new URL(href, currentUrl).href;
      const fileName = getResourceFileName(absoluteUrl, "css");
      const filePath = path.join(cssDir, fileName);

      // Skip if already downloaded
      if (fs.existsSync(filePath)) return;

      const response = await axios.get(absoluteUrl, { responseType: "text" });
      fs.writeFileSync(filePath, response.data);
      console.log(`💾 Saved additional CSS: ${fileName}`);
    } catch (error) {
      console.warn(`⚠️ Failed to download CSS ${href}: ${error.message}`);
    }
  });

  // Process <img> tags that weren't caught
  $("img[src]").each(async (_, el) => {
    const src = $(el).attr("src");
    if (!src || src.startsWith("data:")) return;

    try {
      const absoluteUrl = new URL(src, currentUrl).href;
      const effectiveUrl = resolveNextImageUrl(absoluteUrl, currentUrl);
      const fileName = getResourceFileName(effectiveUrl, "img");
      const filePath = path.join(imgDir, fileName);

      // Skip if already downloaded
      if (fs.existsSync(filePath)) return;

      const response = await axios.get(effectiveUrl, {
        responseType: "arraybuffer",
      });
      fs.writeFileSync(filePath, Buffer.from(response.data));
      console.log(`💾 Saved additional image: ${fileName}`);
    } catch (error) {
      console.warn(`⚠️ Failed to download image ${src}: ${error.message}`);
    }
  });

  // Process meta og/twitter images
  $('meta[property$="image"][content], meta[name$="image"][content]').each(
    async (_, el) => {
      const content = $(el).attr("content");
      if (!content || content.startsWith("data:")) return;
      try {
        const absoluteUrl = new URL(content, currentUrl).href;
        const effectiveUrl = resolveNextImageUrl(absoluteUrl, currentUrl);
        const fileName = getResourceFileName(effectiveUrl, "img");
        const filePath = path.join(imgDir, fileName);
        if (!fs.existsSync(filePath)) {
          const response = await axios.get(effectiveUrl, {
            responseType: "arraybuffer",
          });
          fs.writeFileSync(filePath, Buffer.from(response.data));
          console.log(`💾 Saved additional meta image: ${fileName}`);
        }
        $(el).attr("content", `images/${fileName}`);
      } catch (error) {
        console.warn(
          `⚠️ Failed to download meta image ${content}: ${error.message}`
        );
      }
    }
  );

  // Process link icons
  $(
    'link[rel~="icon"][href], link[rel="apple-touch-icon"][href], link[rel="shortcut icon"][href]'
  ).each(async (_, el) => {
    const href = $(el).attr("href");
    if (!href || href.startsWith("data:")) return;
    try {
      const absoluteUrl = new URL(href, currentUrl).href;
      const effectiveUrl = resolveNextImageUrl(absoluteUrl, currentUrl);
      const fileName = getResourceFileName(effectiveUrl, "img");
      const filePath = path.join(imgDir, fileName);
      if (!fs.existsSync(filePath)) {
        const response = await axios.get(effectiveUrl, {
          responseType: "arraybuffer",
        });
        fs.writeFileSync(filePath, Buffer.from(response.data));
        console.log(`💾 Saved additional icon: ${fileName}`);
      }
      $(el).attr("href", `images/${fileName}`);
    } catch (error) {
      console.warn(`⚠️ Failed to download icon ${href}: ${error.message}`);
    }
  });

  // Final pass: ensure any remaining Next optimizer URLs are absolute
  absolutizeNextOptimizerUrls($, currentUrl);

  // Process <video src> and <source src> that weren't caught
  const videoUrlSet = new Set();
  $("video[src]").each((_, el) => {
    const src = $(el).attr("src");
    if (src) videoUrlSet.add(src);
  });
  $("video source[src]").each((_, el) => {
    const src = $(el).attr("src");
    if (src) videoUrlSet.add(src);
  });
  for (const raw of videoUrlSet) {
    try {
      const abs = new URL(raw, currentUrl).href;
      const fileName = getResourceFileName(abs, "video");
      const filePath = path.join(videoDir, fileName);
      if (fs.existsSync(filePath)) continue;
      const resp = await axios.get(abs, { responseType: "arraybuffer" });
      fs.writeFileSync(filePath, Buffer.from(resp.data));
      console.log(`💾 Saved additional video: ${fileName}`);
    } catch (error) {
      console.warn(`⚠️ Failed to download video ${raw}: ${error.message}`);
    }
  }
}

/**
 * Get resource file name from URL
 * @param {string} url - Resource URL
 * @param {string} type - Resource type (css, js, img)
 * @returns {string} - File name
 */
function getResourceFileName(url, type) {
  try {
    const urlObj = new URL(url);
    let fileName = path.basename(urlObj.pathname);

    // Determine extension
    const hasExt = !!path.extname(fileName);
    let defaultExt = ".bin";
    if (type === "css") defaultExt = ".css";
    else if (type === "js") defaultExt = ".js";
    else if (type === "img") defaultExt = ".png";
    else if (type === "video") defaultExt = guessVideoExt(url);

    // Build a deterministic hash of the full URL (including query) to avoid collisions
    const hash = crypto
      .createHash("md5")
      .update(url)
      .digest("hex")
      .slice(0, 10);

    if (!fileName || fileName === "/" || !hasExt) {
      // Next.js and CDN URLs often lack a proper filename/extension
      fileName = `${type}_${hash}${defaultExt}`;
    } else {
      // Keep original filename when it has an extension; append short hash to avoid collisions on same basenames
      const base = path
        .basename(fileName, path.extname(fileName))
        .replace(/[^a-zA-Z0-9._-]/g, "_");
      const ext = path.extname(fileName);
      fileName = `${base}_${hash}${ext}`;
    }

    return fileName;
  } catch {
    const fallbackHash = crypto
      .createHash("md5")
      .update(String(url))
      .digest("hex")
      .slice(0, 10);
    if (type === "css") return `style_${fallbackHash}.css`;
    else if (type === "js") return `script_${fallbackHash}.js`;
    else if (type === "video")
      return `video_${fallbackHash}${guessVideoExt(url)}`;
    else return `image_${fallbackHash}.png`;
  }
}

// Guess video extension from URL or content-type like mp4/webm
function guessVideoExt(urlOrCt) {
  const s = String(urlOrCt).toLowerCase();
  if (s.includes(".mp4") || s.includes("video/mp4")) return ".mp4";
  if (s.includes(".webm") || s.includes("video/webm")) return ".webm";
  if (s.includes(".ogg") || s.includes("video/ogg") || s.includes("video/ogv"))
    return ".ogv";
  return ".mp4";
}

/**
 * Modify HTML to use local paths for resources
 * @param {CheerioStatic} $ - Cheerio instance
 * @param {Object} resources - Collected resources
 * @param {string} currentUrl - Current URL
 */
function modifyHtmlToUseLocalPaths($, resources, currentUrl, baseUrl) {
  // Keep external scripts and preloads so animations/elements work.
  // Only remove inline Next data to avoid hydration-driven rewrites.
  $("script:not([src])").each((_, el) => {
    const text = $(el).html() || "";
    if (text.includes("__NEXT_DATA__")) {
      $(el).remove();
    }
  });

  // Remove Next image hinting attribute to avoid client-side handlers
  $("[data-nimg]").removeAttr("data-nimg");

  // Update CSS links
  $('link[rel="stylesheet"][href]').each((_, el) => {
    const href = $(el).attr("href");
    if (!href || href.startsWith("data:")) return;

    try {
      const absoluteUrl = new URL(href, currentUrl).href;
      const fileName = getResourceFileName(absoluteUrl, "css");
      $(el).attr("href", `styles/${fileName}`);
    } catch {
      // Skip invalid URLs
    }
  });

  // Update JS scripts: keep Next.js runtime/chunks remote; rewrite others to local
  $("script[src]").each((_, el) => {
    const src = $(el).attr("src");
    if (!src || src.startsWith("data:")) return;
    try {
      const u = new URL(src, currentUrl);
      const s = u.pathname + u.search;
      const isNextRuntime =
        s.includes("/_next/") ||
        s.includes("webpack") ||
        s.includes("framework") ||
        s.includes("_app");
      if (isNextRuntime) {
        // ensure absolute URL so it loads from the network
        $(el).attr("src", u.href);
      } else {
        const fileName = getResourceFileName(u.href, "js");
        $(el).attr("src", `js/${fileName}`);
      }
    } catch {
      // Skip invalid URLs
    }
  });

  // Update images
  $("img[src]").each((_, el) => {
    const src = $(el).attr("src");
    if (!src || src.startsWith("data:")) return;

    try {
      const absolute = new URL(src, currentUrl);
      if (absolute.pathname.startsWith("/_next/image")) {
        // Keep Next optimizer path but make it absolute so it loads when opened locally
        $(el).attr("src", absolute.href);
      } else {
        const effectiveUrl = resolveNextImageUrl(absolute.href, currentUrl);
        const fileName = getResourceFileName(effectiveUrl, "img");
        $(el).attr("src", `images/${fileName}`);
      }
    } catch {
      // Skip invalid URLs
    }
  });

  // Update <video> and <source> tags to use local video files
  $("video").each((_, el) => {
    const $el = $(el);
    const vsrc = $el.attr("src");
    if (vsrc && !vsrc.startsWith("data:")) {
      try {
        const abs = new URL(vsrc, currentUrl).href;
        const fileName = getResourceFileName(abs, "video");
        $el.attr("src", `videos/${fileName}`);
      } catch {}
    }
    // poster images
    const poster = $el.attr("poster");
    if (poster && !poster.startsWith("data:")) {
      try {
        const abs = new URL(poster, currentUrl).href;
        const fileName = getResourceFileName(abs, "img");
        $el.attr("poster", `images/${fileName}`);
      } catch {}
    }
  });

  $("video source[src]").each((_, el) => {
    const src = $(el).attr("src");
    if (!src || src.startsWith("data:")) return;
    try {
      const abs = new URL(src, currentUrl).href;
      const fileName = getResourceFileName(abs, "video");
      $(el).attr("src", `videos/${fileName}`);
    } catch {}
  });

  // Normalize <img srcset> to local file
  $("img[srcset]").each((_, el) => {
    const srcset = $(el).attr("srcset");
    if (!srcset) return;
    const parts = srcset
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const firstUrl = parts[0]?.split(/\s+/)[0];
    if (!firstUrl) return;
    try {
      const firstAbs = new URL(firstUrl, currentUrl);
      if (firstAbs.pathname.startsWith("/_next/image")) {
        // Convert all entries to absolute Next URLs
        const rebuilt = parts
          .map((p) => {
            const [u, d] = p.split(/\s+/, 2);
            const abs = new URL(u, currentUrl).href;
            return d ? `${abs} ${d}` : abs;
          })
          .join(", ");
        $(el).attr("srcset", rebuilt);
        if (!$(el).attr("src"))
          $(el).attr("src", new URL(firstUrl, currentUrl).href);
      } else {
        const absoluteUrl = firstAbs.href;
        const effectiveUrl = resolveNextImageUrl(absoluteUrl, currentUrl);
        const fileName = getResourceFileName(effectiveUrl, "img");
        $(el).attr("srcset", `images/${fileName} 1x`);
        // Ensure src also set
        if (!$(el).attr("src")) $(el).attr("src", `images/${fileName}`);
      }
    } catch {
      // ignore
    }
  });

  // Picture/source srcset
  $("source[srcset]").each((_, el) => {
    const srcset = $(el).attr("srcset");
    if (!srcset) return;
    const parts = srcset
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const firstUrl = parts[0]?.split(/\s+/)[0];
    if (!firstUrl) return;
    try {
      const firstAbs = new URL(firstUrl, currentUrl);
      if (firstAbs.pathname.startsWith("/_next/image")) {
        const rebuilt = parts
          .map((p) => {
            const [u, d] = p.split(/\s+/, 2);
            const abs = new URL(u, currentUrl).href;
            return d ? `${abs} ${d}` : abs;
          })
          .join(", ");
        $(el).attr("srcset", rebuilt);
      } else {
        const absoluteUrl = firstAbs.href;
        const effectiveUrl = resolveNextImageUrl(absoluteUrl, currentUrl);
        const fileName = getResourceFileName(effectiveUrl, "img");
        $(el).attr("srcset", `images/${fileName} 1x`);
      }
    } catch {
      // ignore
    }
  });

  // Handle data-src and data-srcset attributes
  $("[data-src]").each((_, el) => {
    const dataSrc = $(el).attr("data-src");
    if (!dataSrc || dataSrc.startsWith("data:")) return;
    try {
      const absoluteUrl = new URL(dataSrc, currentUrl).href;
      const effectiveUrl = resolveNextImageUrl(absoluteUrl, currentUrl);
      const fileName = getResourceFileName(effectiveUrl, "img");
      $(el).attr("data-src", `images/${fileName}`);
      if ($(el).is("img") && !$(el).attr("src"))
        $(el).attr("src", `images/${fileName}`);
    } catch {
      // ignore
    }
  });

  $("[data-srcset]").each((_, el) => {
    const dataSrcset = $(el).attr("data-srcset");
    if (!dataSrcset) return;
    const firstUrl = dataSrcset.split(",")[0]?.trim().split(" ")[0];
    if (!firstUrl) return;
    try {
      const absoluteUrl = new URL(firstUrl, currentUrl).href;
      const effectiveUrl = resolveNextImageUrl(absoluteUrl, currentUrl);
      const fileName = getResourceFileName(effectiveUrl, "img");
      $(el).attr("data-srcset", `images/${fileName} 1x`);
    } catch {
      // ignore
    }
  });

  // Inject a small runtime fixer to convert any /_next/image to absolute URLs after hydration
  try {
    const baseOrigin = new URL(currentUrl).origin;
    const patch = `(() => {\n  const BASE = ${JSON.stringify(
      ""
    )}${JSON.stringify(
      ""
    )};\n  function fixNextImages() {\n    // src attributes\n    document.querySelectorAll('[src]').forEach(el => {\n      const v = el.getAttribute('src');\n      if (!v) return;\n      if (v.startsWith('/_next/image')) {\n        try {\n          const abs = new URL(v, '${baseOrigin}').href;\n          el.setAttribute('src', abs);\n        } catch (_) {}\n      }\n    });\n    // srcset attributes\n    document.querySelectorAll('[srcset]').forEach(el => {\n      const v = el.getAttribute('srcset');\n      if (!v) return;\n      const rebuilt = v.split(',').map(s => s.trim()).filter(Boolean).map(p => {\n        const [u0, d] = p.split(/\\s+/, 2);\n        try {\n          const u = new URL(u0, '${baseOrigin}');\n          const out = u.pathname.startsWith('/_next/image') ? u.href : u0;\n          return d ? out + ' ' + d : out;\n        } catch(_) {\n          return p;\n        }\n      }).join(', ');\n      el.setAttribute('srcset', rebuilt);\n    });\n  }\n  if (document.readyState === 'complete' || document.readyState === 'interactive') {\n    setTimeout(fixNextImages, 0);\n  } else {\n    document.addEventListener('DOMContentLoaded', fixNextImages);\n  }\n  window.addEventListener('load', fixNextImages);\n  setTimeout(fixNextImages, 300);\n})();`;
    $("body").append(`<script>${patch}<\/script>`);
  } catch {}

  // Final pass: ensure any remaining Next optimizer URLs are absolute (server-side)
  absolutizeNextOptimizerUrls($, currentUrl);

  // Inject a guard to disable Next.js client-side router interception while preserving animations
  try {
    const noSpa = `(() => {\n  function disableNextRouter(){\n    try {\n      if (window.next && window.next.router) {\n        const r = window.next.router;\n        r.push = (u, as) => { location.href = (as||u); return Promise.resolve(true); };\n        r.replace = (u, as) => { location.replace(as||u); return Promise.resolve(true); };\n        r.prefetch = () => Promise.resolve();\n      }\n    } catch {}\n  }\n  window.__NEXT_DISABLE_CLIENT_SIDE_ROUTER = true;\n  // Prevent Next's click interception from hijacking anchor clicks\n  window.addEventListener('click', (e) => {\n    const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;\n    if (!a) return;\n    const href = a.getAttribute('href') || '';\n    if (!href || href.startsWith('javascript:') || href.startsWith('mailto:') || href.startsWith('#')) return;\n    // Allow default browser navigation, but stop SPA handlers\n    e.stopImmediatePropagation();\n  }, true);\n  if (document.readyState === 'complete' || document.readyState === 'interactive') {\n    setTimeout(disableNextRouter, 0);\n  } else {\n    document.addEventListener('DOMContentLoaded', disableNextRouter);\n  }\n  window.addEventListener('load', disableNextRouter);\n})();`;
    $("body").append(`<script>${noSpa}<\/script>`);
  } catch {}

  // Rewrite internal anchor links to point to local HTML files for offline navigation
  try {
    const baseHostname = new URL(baseUrl || currentUrl).hostname;
    $("a[href]").each((_, el) => {
      const href = $(el).attr("href");
      if (
        !href ||
        href.startsWith("javascript:") ||
        href.startsWith("mailto:") ||
        href.startsWith("#")
      )
        return;
      try {
        const abs = new URL(href, currentUrl);
        if (abs.hostname === baseHostname) {
          const local = getHtmlFileName(abs.href, baseUrl || currentUrl);
          // Preserve hash fragments if present
          const out = abs.hash ? `${local}${abs.hash}` : local;
          $(el).attr("href", out);
        }
      } catch {}
    });
  } catch {}
}

/**
 * Resolve Next.js optimizer URL (/_next/image?url=...) to underlying image URL, relative to current page
 * @param {string} rawUrl - Raw URL
 * @param {string} currentUrl - Current URL
 * @returns {string} - Resolved URL
 */
function resolveNextImageUrl(rawUrl, currentUrl) {
  try {
    const u = new URL(rawUrl, currentUrl);
    if (u.pathname.startsWith("/_next/image")) {
      const inner = u.searchParams.get("url");
      if (inner) {
        const resolved = new URL(inner, currentUrl).href;
        return resolved;
      }
    }
    return u.href;
  } catch {
    return rawUrl;
  }
}

// Ensure any /_next/image URLs are made absolute with base URL
function absolutizeNextOptimizerUrls($, baseUrl) {
  // src attributes
  $("[src]").each((_, el) => {
    const val = $(el).attr("src");
    if (!val) return;
    try {
      const u = new URL(val, baseUrl);
      if (u.pathname.startsWith("/_next/image")) {
        $(el).attr("src", u.href);
      }
    } catch {
      // ignore invalid
    }
  });

  // srcset attributes
  $("[srcset]").each((_, el) => {
    const v = $(el).attr("srcset");
    if (!v) return;
    const parts = v
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (!parts.length) return;
    const rebuilt = parts
      .map((p) => {
        const [u0, d] = p.split(/\s+/, 2);
        let out = u0;
        try {
          const u = new URL(u0, baseUrl);
          if (u.pathname.startsWith("/_next/image")) out = u.href;
        } catch {}
        return d ? `${out} ${d}` : out;
      })
      .join(", ");
    $(el).attr("srcset", rebuilt);
  });
}
