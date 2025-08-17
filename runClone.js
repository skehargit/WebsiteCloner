import { cloneSite } from "./tools/cloneSite.js";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

(async () => {
  // Shared readline for all prompts
  const rl = createInterface({ input, output });

  // Helpers
  const parseArg = (name) => {
    const prefix = `--${name}=`;
    const found = process.argv.find((a) => a.startsWith(prefix));
    return found ? found.split("=")[1] : undefined;
  };
  const ask = async (q) => (await rl.question(q)).trim();
  const isHttpsUrl = (s) => {
    try {
      const u = new URL(s);
      return u.protocol === "https:";
    } catch {
      return false;
    }
  };
  // Choose target URL (CLI --url=..., env CLONE_URL, else ask)
  let url = (parseArg("url") || process.env.CLONE_URL || "").trim();
  while (!isHttpsUrl(url)) {
    if (url) {
      console.log("Please enter a valid https URL (e.g., https://example.com)");
    }
    url = await ask("Enter target URL (e.g., https://example.com): ");
  }

  // Mode control: "landing" => only index.html, "all" => crawl all pages (pagination)
  // Priority: CLI arg --mode=landing|all > env CLONE_MODE; if invalid/missing, prompt until valid
  let argMode = (process.argv.find((a) => a.startsWith("--mode=")) || "").split("=")[1];
  let mode = (argMode || process.env.CLONE_MODE || "").toLowerCase();

  const isValidMode = (m) => m === "landing" || m === "all";
  if (!isValidMode(mode)) {
    // Prompt in a loop until valid
    while (true) {
      const answer = (
        await ask(
          "Choose mode:\n" +
            "  landing → Download only the landing (home) page\n" +
            "  all     → Download the entire website (all accessible pages)\n\n" +
            "[all]: "
        )
      ).toLowerCase();
      if (answer === "") {
        mode = "all"; // default on empty Enter
        break;
      }
      if (isValidMode(answer)) {
        mode = answer;
        break;
      }
      console.log("Invalid choice. Type 'landing' or 'all'. Press Enter for default [all].");
    }
  }

  // Optional: limit pages when mode === 'all' (CLI --maxPages=50 or env CLONE_MAX_PAGES)
  let argMax = parseArg("maxPages");
  let envMax = process.env.CLONE_MAX_PAGES
    ? Number(process.env.CLONE_MAX_PAGES)
    : undefined;
  let maxPages = argMax ? Number(argMax) : envMax;
  if (mode === "all" && (maxPages == null || Number.isNaN(maxPages))) {
    while (true) {
      const ans = await ask("Max pages (press Enter for default): ");
      if (ans.trim() === "") {
        // leave maxPages undefined to use default inside cloner
        break;
      }
      const n = Number(ans);
      if (!Number.isNaN(n) && n > 0) {
        maxPages = n;
        break;
      }
      console.log("Invalid number. Enter a positive integer or press Enter for default.");
    }
  }

  // Close readline before starting clone
  rl.close();

  await cloneSite(url, { mode, maxPages });
})();
