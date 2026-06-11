# chain-testnet — Launchward module template

The **minimum viable Launchward chain module**: a single-file MCP server
(`index.js`, plain Node ≥20 ESM, no build step) that passes the Launchward
conformance audit at **Bronze**. Fork it to ship your own chain module —
Launchward discovers and loads it from a manifest entry, **no fork or
recompile of the core CLI required** (AC-8 / SR-3.6).

Contract authority: `specs/launchward-mcp-contract/` v1.0.0 in the
[launchward](https://github.com/pt-act/launchward) repo.

## What the contract requires (and where this template does it)

| Requirement | Where |
|---|---|
| MCR-S1 handshake: contract version, supported tools, conformance level | `handshake` tool |
| MCR-S4 Bronze tool set: `handshake`, `capabilities`, `validate`, `module_info` | all in `index.js` |
| MCR-S2 structured errors: `category`/`code`/`message`/`retryable`/`exit_code_hint`/`sarif_category` | `ModuleError` + `fail()` |
| MCR-S5 reproducibility: `response_hash` + `deterministic` on every body, byte-identical for identical input | `canonicalize()` + `responseHash()` |
| MCR-S6 / SR-12 no-signing wall: no keys, no signer deps, no `sign_*` tools | nothing to show — that's the point |
| FR-4 modes: declare the capability mode each tool needs | `capabilities.modes` (all `offline` here) |

`scaffold` (a Silver-tier tool) is included as a shape example: deterministic
artifact generation with per-file `contents_hash` (SR-6). A module may exceed
its declared level; it must never under-deliver (declaring a level whose
required tools are missing fails the audit with `conformance:level-mismatch`).

## Use it from Launchward

Add an entry to your project's `modules.toml`:

```toml
[[module]]
id = "chain-testnet"
kind = "npm"
source = "https://github.com/pt-act/chain-testnet"
version = "0.1.0"        # exact pin — ranges are rejected (LD-9)
```

Then (MCR-S7 lifecycle):

```sh
lw modules install chain-testnet        # fetch at the pin → verify manifest → conformance audit
lw modules verify-manifest chain-testnet
lw modules audit chain-testnet          # re-run the conformance suite any time
lw modules pin chain-testnet@0.1.0      # record the pin + resolved commit in .launchward/pins.toml
```

Unsigned entries (like the above) load only under `--allow-unsigned-modules`,
and the audit reports the unsigned status as a warning-severity finding.

## Sign your releases (SR-3.6)

Launchward verifies a detached **ed25519** signature over your module's
`modules.toml` entry (canonical JSON, `signature` field excluded). Generate a
keypair and sign **outside** the module — the module itself must never contain
signing code or keys (SR-12; the conformance import-scan will flag signer
imports):

```sh
# keypair (keep ed25519.key offline; never commit it)
openssl genpkey -algorithm ed25519 -out ed25519.key
openssl pkey -in ed25519.key -pubout -outform DER | tail -c 32 | xxd -p -c 64   # 32-byte pubkey hex

# sign the canonical entry JSON (print it with: lw modules verify-manifest <id> --format json)
openssl pkeyutl -sign -inkey ed25519.key -rawin -in entry.json | xxd -p -c 256  # signature hex
```

Put the pubkey in `manifest_pubkey` and the signature in `signature` on the
entry; consumers pin your pubkey in `~/.launchward/trusted-keys.toml`.

## Develop

```sh
npm ci
npm test          # in-process contract tests (handshake, determinism, MCR-S2)
node index.js     # run as a stdio MCP server (what `lw` spawns)
```

Rules a module must respect, in one breath: **deterministic** (same input →
byte-identical output, no wall-clock, no randomness), **honest about its
level**, **structured about its errors**, **offline unless a tool's declared
mode says otherwise**, and **incapable of signing anything**. The CLI never
trusts your verification conclusions — it re-derives verdicts from the raw
data you return (MCR-S6).
