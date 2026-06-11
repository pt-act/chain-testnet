#!/usr/bin/env node
/**
 * chain-testnet — the minimum viable Launchward chain module (Bronze).
 *
 * This file is the entire module. It demonstrates everything the Launchward
 * MCP contract (specs/launchward-mcp-contract, v1.0.0) requires from a
 * third-party module:
 *
 *   MCR-S1  `handshake` declaring contract version, tools, conformance level
 *   MCR-S2  structured error bodies (category/code/message/retryable/
 *           exit_code_hint/sarif_category)
 *   MCR-S4  Bronze tool set: handshake, capabilities, validate, module_info
 *           (plus `scaffold`, included to show a Silver-tier tool shape)
 *   MCR-S5  `response_hash` + `deterministic` on every response — same input
 *           must produce a byte-identical body
 *   MCR-S6/SR-12  no signing: no keys, no signer imports, no sign_* tools
 *
 * Wire protocol: MCP over stdio. Launchward spawns this process per command
 * invocation and calls tools sequentially (SR-3.4).
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";

export const MODULE_ID = "chain-testnet";
export const MODULE_VERSION = "0.1.0";
export const CONTRACT_VERSION = "1.0.0";
export const CHAIN_ID = "testnet:0";

/** Bronze requires handshake/capabilities/validate/module_info (MCR-S4).
 *  `scaffold` is a Silver-tier tool included so forks can see the shape;
 *  declaring Bronze while supporting extra tools is conformant (a module
 *  may exceed its declared level, never under-deliver). */
const TOOLS = ["handshake", "capabilities", "validate", "module_info", "scaffold"];

// ── MCR-S5: RFC 8785 (JCS) canonical JSON, integer-only subset ─────────────
function canonicalize(value) {
  if (value === null) return "null";
  switch (typeof value) {
    case "string":
      return JSON.stringify(value);
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (!Number.isFinite(value) || !Number.isInteger(value))
        throw new Error("only finite integers are canonicalizable in this module");
      return JSON.stringify(value);
    case "object":
      if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
      return `{${Object.keys(value)
        .sort()
        .map((k) => `${JSON.stringify(k)}:${canonicalize(value[k])}`)
        .join(",")}}`;
    default:
      throw new Error(`unsupported type: ${typeof value}`);
  }
}

const sha256Hex = (data) => createHash("sha256").update(data).digest("hex");

/** Response hash over the canonical body minus `response_hash` itself. */
function responseHash(body) {
  const { response_hash: _drop, ...rest } = body;
  return `sha256:${sha256Hex(canonicalize(rest))}`;
}

/** Every success body carries MCR-S5 reproducibility fields. */
function ok(body) {
  const full = { ...body, deterministic: true };
  full.response_hash = responseHash(full);
  return { content: [{ type: "text", text: JSON.stringify(full) }] };
}

/** MCR-S2 structured error body. Categories: chain_state | network |
 *  data_format | module_internal. Codes are module-namespaced. */
class ModuleError extends Error {
  constructor(body) {
    super(body.message);
    this.body = body;
  }
}

function fail(e) {
  const body =
    e instanceof ModuleError
      ? { error: e.body }
      : {
          error: {
            category: "module_internal",
            code: `${MODULE_ID}:internal`,
            message: e instanceof Error ? e.message : String(e),
            retryable: false,
            exit_code_hint: 11,
            sarif_category: "CHAIN-TESTNET-INTERNAL",
          },
        };
  return { content: [{ type: "text", text: JSON.stringify(body) }] };
}

const run = (fn) => {
  try {
    return ok(fn());
  } catch (e) {
    return fail(e);
  }
};

// ── Tools ───────────────────────────────────────────────────────────────────
export function buildServer() {
  const server = new McpServer({ name: MODULE_ID, version: MODULE_VERSION });

  // MCR-S1 — first call the CLI makes. Declares what this module is.
  server.registerTool(
    "handshake",
    { description: "MCR-S1 contract handshake", inputSchema: {} },
    async () =>
      ok({
        module_id: MODULE_ID,
        module_version: MODULE_VERSION,
        contract_version: CONTRACT_VERSION,
        supported_tools: TOOLS,
        conformance_level: "bronze",
        chain_id: CHAIN_ID,
      })
  );

  // Bronze — enumerates tools + the capability mode each one needs (FR-4).
  // Everything in this template is offline: it never opens a socket.
  server.registerTool(
    "capabilities",
    { description: "Enumerate supported tools, required modes, and chains", inputSchema: {} },
    async () =>
      ok({
        tools: TOOLS,
        modes: Object.fromEntries(TOOLS.map((t) => [t, "offline"])),
        chains: [CHAIN_ID],
      })
  );

  // Bronze — module identity. If your release manifest is signed, report the
  // pubkey here: the audit cross-checks it against modules.toml (MCR-S6).
  server.registerTool(
    "module_info",
    { description: "Module identity and manifest metadata", inputSchema: {} },
    async () =>
      ok({
        module_id: MODULE_ID,
        module_version: MODULE_VERSION,
        contract_version: CONTRACT_VERSION,
        chain_id: CHAIN_ID,
        description: "Launchward third-party module template (minimum viable Bronze shape)",
      })
  );

  // Bronze — deterministic config validation. Findings, never opinions the
  // CLI has to trust (MCR-S6): the CLI adjudicates severity downstream.
  server.registerTool(
    "validate",
    {
      description:
        "Validate the chain-specific parts of a launch config; returns deterministic findings",
      inputSchema: { config: z.record(z.unknown()) },
    },
    async ({ config }) =>
      run(() => {
        const findings = [];
        const cfg = config ?? {};
        if (typeof cfg.chain === "string" && cfg.chain !== CHAIN_ID) {
          findings.push({
            rule_id: `${MODULE_ID}:wrong-chain`,
            severity: "error",
            message: `config targets chain '${cfg.chain}' but this module serves '${CHAIN_ID}'`,
            config_path: "chain",
            module_id: MODULE_ID,
          });
        }
        if (cfg.launch !== undefined && typeof cfg.launch !== "object") {
          findings.push({
            rule_id: `${MODULE_ID}:launch-not-object`,
            severity: "error",
            message: "config.launch must be an object",
            config_path: "launch",
            module_id: MODULE_ID,
          });
        }
        return { findings };
      })
  );

  // Silver-tier shape example — deterministic artifact generation (SR-6):
  // same config + template → byte-identical files, hence stable hashes.
  server.registerTool(
    "scaffold",
    {
      description: "Generate testnet launch artifacts from a validated config (deterministic)",
      inputSchema: {
        config: z.record(z.unknown()),
        template: z.string(),
        output_dir: z.string().optional(),
      },
    },
    async ({ config, template }) =>
      run(() => {
        if (template !== "minimal") {
          throw new ModuleError({
            category: "data_format",
            code: `${MODULE_ID}:unknown-template`,
            message: `unknown template '${template}' (this module ships: minimal)`,
            retryable: false,
            exit_code_hint: 12,
            sarif_category: "CHAIN-TESTNET-SCAFFOLD",
          });
        }
        const cfg = config ?? {};
        const name = typeof cfg.name === "string" ? cfg.name : "unnamed-launch";
        const files = [
          {
            path: "launch.yaml",
            contents: `# Generated by ${MODULE_ID}@${MODULE_VERSION} — template: minimal\nname: ${name}\nchain: ${CHAIN_ID}\n`,
          },
          {
            path: "GENERATED.md",
            contents: `# ${name}\n\nScaffolded for \`${CHAIN_ID}\` by \`${MODULE_ID}@${MODULE_VERSION}\`.\nReview before use — generated artifacts are inputs to human review, never\nlaunch actions (FR-5: Launchward signs nothing, deploys nothing).\n`,
          },
        ].map(({ path, contents }) => ({
          path,
          contents,
          contents_hash: `sha256:${sha256Hex(contents)}`,
        }));
        return { files };
      })
  );

  return server;
}

// Entry point: stdio transport, one process per CLI invocation.
const isMain =
  process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const server = buildServer();
  await server.connect(new StdioServerTransport());
}
