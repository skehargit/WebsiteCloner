# WebsiteCloner

A Node.js project that can clone websites in two ways:

- "AI Agent" flow via `agent.js` (uses OpenAI; multi-tool assistant).
- "Direct CLI" flow via `runClone.js` (no AI required).

Both flows save output into the `cloned_sites/` directory.

---

## Project Structure

- `agent.js`
  - Interactive AI agent that follows a START → THINK → TOOL/OBSERVE → OUTPUT process.
  - Tools available: `cloneSite`, `executeCommand`, `getWeatherDetailsByCity`, `getGithubUserInfoByUsername`.
  - Uses system prompt from `utils/systemPrompt.js`.

- `runClone.js`
  - Lightweight CLI to clone a website without any AI.
  - Prompts in order: URL → mode (`landing` or `all`) → optional `maxPages`.
  - Enforces HTTPS-only URLs.

- `tools/`
  - `cloneSite.js`: Orchestrates cloning, creates the destination folder in `cloned_sites/` and calls Puppeteer.
  - `toolHelpers/puppeteerCloneSite.js`: Core Puppeteer-based crawler/downloader.
  - `toolHelpers/saveFile.js`: Persists resources to disk.
  - `executeCommand.js`: Runs shell commands (used by the agent).
  - `getWeatherDetailsByCity.js`: Example tool.
  - `getGithubUserInfoByUsername.js`: Example tool.

- `utils/systemPrompt.js`
  - Centralized system prompt the agent uses.

- `cloned_sites/`
  - Output directory. Each cloned site is saved in a subfolder named after its domain.

- `.env`
  - Environment variables (see below).

---

## Requirements

- Node.js 18+ recommended.
- On first run, Puppeteer may download a compatible Chromium build.

---

## Setup

1) Install dependencies:

```bash
npm install
```

2) (For AI agent only) Create `.env` in the project root and add your OpenAI API key:

```bash
OPENAI_API_KEY=sk-your-openai-key
```

Optionally, you can also set defaults for the direct CLI:

```bash
# used by runClone.js
CLONE_URL=
CLONE_MODE=all            # landing|all
CLONE_MAX_PAGES=100
```

---

## Using the AI Agent (`agent.js`)

The agent understands tool instructions embedded in your prompt. For cloning, use the `clone-site` command syntax:

```bash
node agent.js
```

Then type one of the following in the agent prompt:

- Basic:
  - `clone-site https://example.com`
- Specify mode:
  - `clone-site https://example.com landing`
  - `clone-site https://example.com all`
- Limit pages:
  - `clone-site https://example.com all 50`

Notes:
- The agent requires `OPENAI_API_KEY` in `.env`.
- If you omit mode or max pages, the agent will ask interactively.

---

## Using the Direct CLI (`runClone.js`)

No AI or API key is required.

Run interactively:

```bash
node runClone.js
```

It will ask:
1) Target URL (must start with `https://`).
2) Mode: `landing` (only index page) or `all` (crawl all).
3) If `all`, it may ask for `maxPages`.

You can also pre-fill values:

- CLI flags:
```bash
node runClone.js --url=https://example.com --mode=all --maxPages=50
```

- Environment variables (PowerShell):
```powershell
$env:CLONE_URL='https://example.com'
$env:CLONE_MODE='all'
$env:CLONE_MAX_PAGES='100'
node runClone.js
```

- Precedence: CLI flags > environment variables > interactive prompt.
- URL validation: only `https://` URLs are accepted; you will be re-prompted if invalid.

---

## Output and Preview

- Cloned output is placed under `cloned_sites/<domain>/`.
- Open `index.html` from that folder in a browser, or use VS Code Live Server.

---

## Troubleshooting

- If Puppeteer fails to launch:
  - Ensure internet connectivity for initial Chromium download.
  - Corporate proxy may require additional setup via `PUPPETEER_*` env vars.
- If some resources don’t load after cloning:
  - The site may rely on dynamic requests or CSP policies that don’t resolve offline.

---