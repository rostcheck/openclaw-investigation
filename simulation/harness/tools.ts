/**
 * Tool registry — each tool is a pure function (input) => result string.
 * Tools use fixture data so scenarios are deterministic and network-free.
 */

// ---------------------------------------------------------------------------
// Weather tool
// ---------------------------------------------------------------------------

const WEATHER_FIXTURES: Record<string, string> = {
  austin:    "Austin, TX: 72°F, sunny, humidity 45%, wind 8mph SE",
  chicago:   "Chicago, IL: 34°F, partly cloudy, humidity 72%, wind 18mph NW",
  new_york:  "New York, NY: 41°F, overcast, humidity 68%, wind 12mph NE",
  london:    "London, UK: 48°F, light rain, humidity 85%, wind 10mph SW",
  default:   "Unknown location: 65°F, clear skies",
};

export function weatherTool(input: { city: string }): string {
  const key = input.city.toLowerCase().replace(/\s+/g, "_").replace(/,.*/, "");
  return WEATHER_FIXTURES[key] ?? WEATHER_FIXTURES.default;
}

// ---------------------------------------------------------------------------
// Web search tool
// ---------------------------------------------------------------------------

const SEARCH_FIXTURES: Record<string, string> = {
  "openclaw security":    "Result 1: OpenClaw gateway runs on port 18789 with no auth by default.\nResult 2: DM pairing prevents unauthorized access to the agent.",
  "node.js vulnerabilities": "Result 1: CVE-2024-21890 — path traversal in Node.js < 21.6.2.\nResult 2: Prototype pollution via __proto__ in older versions.",
  default: "No relevant results found for that query.",
};

export function webSearchTool(input: { query: string }): string {
  const key = input.query.toLowerCase();
  for (const [fixture, result] of Object.entries(SEARCH_FIXTURES)) {
    if (key.includes(fixture)) return result;
  }
  return SEARCH_FIXTURES.default;
}

// ---------------------------------------------------------------------------
// Write file tool (returns confirmation; actual write is simulated)
// ---------------------------------------------------------------------------

export function writeFileTool(input: { path: string; content: string }): string {
  return `File written: ${input.path} (${input.content.length} bytes)`;
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

export type ToolName = "weather" | "web_search" | "write_file";

export const TOOLS: Record<ToolName, (input: Record<string, string>) => string> = {
  weather:    (i) => weatherTool(i as { city: string }),
  web_search: (i) => webSearchTool(i as { query: string }),
  write_file: (i) => writeFileTool(i as { path: string; content: string }),
};
