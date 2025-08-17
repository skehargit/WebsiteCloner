import "dotenv/config";
import { OpenAI } from "openai";
import readline from "readline";
import { executeCommand } from "./tools/executeCommand.js";
import { cloneSite } from "./tools/cloneSite.js";
import { getWeatherDetailsByCity } from "./tools/getWeatherDetailsByCity.js";
import { getGithubUserInfoByUsername } from "./tools/getGithubUserInfoByUsername.js";
import { SYSTEM_PROMPT } from "./utils/systemPrompt.js";

const TOOL_MAP = {
  executeCommand: executeCommand,
  cloneSite: cloneSite,
  getWeatherDetailsByCity: getWeatherDetailsByCity,
  getGithubUserInfoByUsername: getGithubUserInfoByUsername,
};

const client = new OpenAI();

async function main() {
  // Read user input from the command line (ESM compatible)
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  function ask(question) {
    return new Promise((resolve) => rl.question(question, resolve));
  }

  const userInput = await ask("Enter your command: ");

  // Fast-path: local command handler for cloning with interactive options
  // Usage examples:
  //   clone-site https://example.com
  //   clone-site https://example.com landing
  //   clone-site https://example.com all 50
  const cloneMatch = userInput
    .trim()
    .match(/^clone-site\s+(\S+)(?:\s+(landing|all))?(?:\s+(\d+))?/i);
  if (cloneMatch) {
    const siteUrl = cloneMatch[1];
    let mode = (cloneMatch[2] || "").toLowerCase();
    let maxPages = cloneMatch[3] ? Number(cloneMatch[3]) : undefined;

    // Ask for mode if not provided
    if (!mode) {
      const answer = (await ask("Choose mode (landing/all) [all]: "))
        .trim()
        .toLowerCase();
      mode = answer === "landing" || answer === "all" ? answer : "all";
    }

    // Ask for maxPages if needed
    if (mode === "all" && !maxPages) {
      const ans = (await ask("Max pages (press Enter for default): ")).trim();
      if (ans) {
        const n = Number(ans);
        if (!Number.isNaN(n) && n > 0) maxPages = n;
      }
    }

    try {
      console.log(
        `🛠️ Cloning ${siteUrl} (mode=${mode}${
          maxPages ? ", maxPages=" + maxPages : ""
        })`
      );
      const out = await cloneSite(siteUrl, { mode, maxPages });
      console.log("✅", out);
    } catch (e) {
      console.error("❌ Clone failed:", e.message);
    }
    rl.close();
    return; // Skip LLM loop for direct command
  }

  rl.close();
  let messages = [
    {
      role: "system",
      content: SYSTEM_PROMPT,
    },
    {
      role: "user",
      content: userInput,
    },
  ];

  // Maximum number of iterations to prevent infinite loops
  const MAX_ITERATIONS = 20;
  let iterations = 0;

  while (iterations < MAX_ITERATIONS) {
    iterations++;

    try {
      const response = await client.chat.completions.create({
        model: "gpt-4.1-mini",
        messages: messages,
      });

      const rawContent = response.choices[0].message.content;

      // Handle potential JSON parsing errors
      let parsedContent;
      try {
        // Clean up the content before parsing
        const cleanedContent = rawContent
          .trim()
          .replace(/\n/g, "")
          .replace(/^[^{]*({.*})[^}]*$/, "$1");
        parsedContent = JSON.parse(cleanedContent);

        // Validate required fields
        if (!parsedContent.step) {
          throw new Error("Missing 'step' field in response");
        }
      } catch (parseError) {
        console.error("Error parsing AI response:", parseError.message);
        // Add error message to conversation
        messages.push({
          role: "developer",
          content: JSON.stringify({
            step: "OBSERVE",
            content: `Error parsing response: ${parseError.message}. Please provide a valid JSON response.`,
          }),
        });
        continue;
      }

      messages.push({
        role: "assistant",
        content: JSON.stringify(parsedContent),
      });

      if (parsedContent.step === "START") {
        console.log(`🔥`, parsedContent.content);
        continue;
      }

      if (parsedContent.step === "THINK") {
        console.log(`\t🧠`, parsedContent.content);
        continue;
      }

      if (parsedContent.step === "TOOL") {
        const toolToCall = parsedContent.tool_name;
        if (!TOOL_MAP[toolToCall]) {
          console.warn(`⚠️ Tool not found: ${toolToCall}`);
          messages.push({
            role: "developer",
            content: JSON.stringify({
              step: "OBSERVE",
              content: `Error: There is no such tool as '${toolToCall}'. Available tools are: ${Object.keys(
                TOOL_MAP
              ).join(", ")}`,
            }),
          });
          continue;
        }

        if (!parsedContent.input && parsedContent.input !== 0) {
          console.warn(`⚠️ Missing input for tool: ${toolToCall}`);
          messages.push({
            role: "developer",
            content: JSON.stringify({
              step: "OBSERVE",
              content: `Error: Missing input for tool '${toolToCall}'`,
            }),
          });
          continue;
        }

        try {
          // Special handling for cloneSite to support mode and maxPages
          if (toolToCall === "cloneSite") {
            const raw = String(parsedContent.input || "").trim();
            // Allow either space or pipe separators
            const cleaned = raw.replace(/[|]/g, " ");
            const parts = cleaned.split(/\s+/).filter(Boolean);
            const siteUrl = parts[0];
            let mode = (parts[1] || "").toLowerCase();
            let maxPages = parts[2] ? Number(parts[2]) : undefined;

            // https validation (align with runClone.js)
            const isHttpsUrl = (s) => {
              try { const u = new URL(s); return u.protocol === "https:"; } catch { return false; }
            };
            if (!isHttpsUrl(siteUrl)) {
              messages.push({
                role: "developer",
                content: JSON.stringify({
                  step: "OBSERVE",
                  content: "Error: Please provide a valid https URL for cloneSite",
                }),
              });
              continue;
            }

            if (mode !== "landing" && mode !== "all") {
              mode = "all"; // default consistent with cloneSite.js
            }
            if (maxPages != null && (Number.isNaN(maxPages) || maxPages <= 0)) {
              maxPages = undefined;
            }

            console.log(
              `🛠️ Calling tool: cloneSite(${siteUrl}, { mode: ${mode}, maxPages: ${maxPages ?? "undefined"} })`
            );
            const responseFromTool = await TOOL_MAP[toolToCall](siteUrl, {
              mode,
              maxPages,
            });
            console.log(`✅ Tool response:`, responseFromTool);

            messages.push({
              role: "developer",
              content: JSON.stringify({
                step: "OBSERVE",
                content: responseFromTool,
              }),
            });
            continue;
          }

          // Default behavior for other tools (string input)
          console.log(`🛠️ Calling tool: ${toolToCall}(${parsedContent.input})`);
          const responseFromTool = await TOOL_MAP[toolToCall](parsedContent.input);
          console.log(`✅ Tool response:`, responseFromTool);

          messages.push({
            role: "developer",
            content: JSON.stringify({
              step: "OBSERVE",
              content: responseFromTool,
            }),
          });
        } catch (toolError) {
          console.error(`❌ Tool error (${toolToCall}):`, toolError);
          messages.push({
            role: "developer",
            content: JSON.stringify({
              step: "OBSERVE",
              content: `Error executing tool '${toolToCall}': ${toolError.message}`,
            }),
          });
        }
        continue;
      }

      if (parsedContent.step === "OUTPUT") {
        console.log(`🤖`, parsedContent.content);
        break;
      }

      // Handle unknown step types
      if (!["START", "THINK", "TOOL", "OUTPUT"].includes(parsedContent.step)) {
        console.warn(`⚠️ Unknown step type: ${parsedContent.step}`);
        messages.push({
          role: "developer",
          content: JSON.stringify({
            step: "OBSERVE",
            content: `Error: Unknown step type '${parsedContent.step}'. Valid steps are: START, THINK, TOOL, OUTPUT`,
          }),
        });
      }
    } catch (error) {
      console.error("❌ Error in main process:", error);
    }

    // Handle reaching the maximum number of iterations
    if (iterations >= MAX_ITERATIONS) {
      console.error(
        "⚠️ Reached maximum number of iterations. Stopping to prevent infinite loop."
      );
      console.log(
        "🤖 I apologize, but I couldn't complete the task within the allowed number of steps."
      );
    }
  }
}
// Execute main function with error handling
try {
  main();
} catch (error) {
  console.error("❌ Error in main process:", error);
}
