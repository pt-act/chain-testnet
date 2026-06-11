/**
 * In-process tests for the template module: handshake shape, Bronze tool
 * responses, MCR-S5 determinism, MCR-S2 error bodies. Mirrors what
 * `lw modules audit chain-testnet` checks over stdio.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildServer, MODULE_ID, CONTRACT_VERSION, CHAIN_ID } from "../index.js";

async function connect() {
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  const server = buildServer();
  await server.connect(serverT);
  const client = new Client({ name: "test-harness", version: "0.0.0" });
  await client.connect(clientT);
  return client;
}

const call = async (client, tool, args = {}) => {
  const res = await client.callTool({ name: tool, arguments: args });
  return JSON.parse(res.content[0].text);
};

test("handshake declares bronze + contract 1.0.0 + all tools", async () => {
  const client = await connect();
  const hs = await call(client, "handshake");
  assert.equal(hs.module_id, MODULE_ID);
  assert.equal(hs.contract_version, CONTRACT_VERSION);
  assert.equal(hs.conformance_level, "bronze");
  for (const t of ["handshake", "capabilities", "validate", "module_info", "scaffold"])
    assert.ok(hs.supported_tools.includes(t), `missing ${t}`);
  assert.match(hs.response_hash, /^sha256:[0-9a-f]{64}$/);
});

test("capabilities matches handshake tool list; all modes offline", async () => {
  const client = await connect();
  const hs = await call(client, "handshake");
  const caps = await call(client, "capabilities");
  assert.deepEqual(caps.tools, hs.supported_tools);
  for (const mode of Object.values(caps.modes)) assert.equal(mode, "offline");
  assert.deepEqual(caps.chains, [CHAIN_ID]);
});

test("validate: empty config clean; wrong chain → finding", async () => {
  const client = await connect();
  const clean = await call(client, "validate", { config: {} });
  assert.deepEqual(clean.findings, []);
  const bad = await call(client, "validate", { config: { chain: "mainnet:1" } });
  assert.equal(bad.findings.length, 1);
  assert.equal(bad.findings[0].rule_id, `${MODULE_ID}:wrong-chain`);
  assert.equal(bad.findings[0].severity, "error");
});

test("scaffold: deterministic files with content hashes", async () => {
  const client = await connect();
  const args = { config: { name: "demo" }, template: "minimal" };
  const a = await call(client, "scaffold", args);
  const b = await call(client, "scaffold", args);
  assert.equal(a.response_hash, b.response_hash, "MCR-S5: byte-identical responses");
  assert.ok(a.files.length >= 2);
  for (const f of a.files) {
    assert.match(f.contents_hash, /^sha256:[0-9a-f]{64}$/);
    assert.equal(typeof f.contents, "string");
  }
});

test("scaffold: unknown template → MCR-S2 error body", async () => {
  const client = await connect();
  const res = await call(client, "scaffold", { config: {}, template: "nope" });
  const err = res.error;
  assert.ok(err, "expected an error body");
  for (const field of ["category", "code", "message", "retryable", "exit_code_hint", "sarif_category"])
    assert.ok(field in err, `MCR-S2 field missing: ${field}`);
  assert.equal(err.code, `${MODULE_ID}:unknown-template`);
  assert.equal(err.category, "data_format");
});

test("responses are deterministic across calls (MCR-S5)", async () => {
  const client = await connect();
  for (const tool of ["handshake", "capabilities", "module_info"]) {
    const a = await call(client, tool);
    const b = await call(client, tool);
    assert.equal(a.response_hash, b.response_hash, `${tool} response_hash drifted`);
  }
});
