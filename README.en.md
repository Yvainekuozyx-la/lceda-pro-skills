<div align="center">

# lceda-pro-skills

[简体中文](README.md) · [Engineering Guide](lceda-pcb-review/references/engineering.en.md) · [Changelog](CHANGELOG.md)

**Production AI Agent Skills for JLCEDA Pro / EasyEDA Pro (V4.1+)**

*Unified 4-stage schematic/PCB/SMT/PDF review CLI, interactive HTML reports & safe transactional desktop editing for Antigravity, Codex & Claude Code*

[![CI](https://github.com/Yvainekuozyx-la/lceda-pro-skills/actions/workflows/test.yml/badge.svg)](https://github.com/Yvainekuozyx-la/lceda-pro-skills/actions/workflows/test.yml)
[![JLCEDA Pro](https://img.shields.io/badge/JLCEDA_Pro-%3E%3D_4.1.94_(Full_4.1.118%2B)-2563EB)](#requirements--install)
[![Tests](https://img.shields.io/badge/Tests-97%2F97_Passing-16A34A)](#run-tests)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D_18-339933?logo=node.js&logoColor=white)](#requirements--install)
[![Python](https://img.shields.io/badge/Python-%3E%3D_3.9-3776AB?logo=python&logoColor=white)](#requirements--install)
[![License: MIT](https://img.shields.io/badge/License-MIT-F59E0B)](LICENSE)

![Interactive PCB Review Report (Synthetic Demo)](docs/images/demo-report.png)

</div>

---

## Try It in 10 Seconds (No Client Required)

A 100% synthetic, privacy-free `DemoPowerMcu` board (with an intentional `4 mil` below-capability via, an `8 mil` economic-tier via, and distant decoupling caps) is built right into the CLI:

```bash
git clone https://github.com/Yvainekuozyx-la/lceda-pro-skills.git
cd lceda-pro-skills
npm run demo
```

Open `demo-output/result/report/01-DemoBoard/index.html` in any browser to explore the interactive SVG board map, filter findings, track manual sign-off progress, and export reviewed JSON.

---

## What It Includes

### 1. `lceda-pcb-review` — Evidence-Driven 4-Stage Review SOP
- **Unified CLI Orchestrator (`scripts/review.mjs`)**: Chains capture/import (`--session`, `--eprj3`, `--epro2`, `--enet`, or `--bundle`) → deterministic mechanical audit → optional BOM/CPL SMT checks → local interactive HTML report.
- **Starter Scaffolds**: `init-spec` and `init-smt-rules` generate structured JSON templates from any bundle while leaving unverified fields blank so nothing is auto-approved.
- **Dual-Source Extraction & Cross-Checking**: Online multi-board capture via `DMT_Board.getAllBoardsInfo()` plus standalone offline `.eprj3` / `.esch2` / `.epcb2` / `.epro2` V3 log parsing (`||""`, `|||`, keyed `PAD_NET`, footprint pads, bottom-side mirroring) and `check-client.mjs` comparison.
- **Four-Way Pin & PDF Evidence**: `pin-evidence.mjs` pulls independent symbols by UUID from the client and reconstructs multi-page schematic connectivity; `datasheet-pins.py` extracts SHA-256-tracked pin tables from manufacturer PDFs.
- **Engineering, Physical & JLCPCB DFM Checks**: Three-way netlist comparison, power trees & LDO thermal budgets, MOS operating states & derating, LED series branches, differential pair branch skew & closest same-layer straight-track clearance, return-via distance, solid copper pour projection, stackup/impedance solver input export (official solving remains separate), and 2/4/6-layer JLCPCB baselines (`0.15/0.25 mm` vias graded as `P1` economic; 8+ layers honestly flagged `UNVERIFIED`).
- **SMT BOM/CPL Audit & Orientation Gates**: Handles UTF-8 / UTF-16LE BOM files, comma/semicolon/tab delimiters, grouped designators and ranges (`R1-R5`). `review-placement.mjs` keeps ordinary previews separate from human-confirmed engineering records before exporting rotation libraries.

### 2. `lceda-online-edit` — Safe Desktop CLI Editing
- **User Window Protection**: `close` strictly allowlists `origin === "cli"` sessions and rejects duplicate session IDs.
- **Snapshot & Focus-Drift Guards**: Writes `lceda-online-snapshot/1` baselines with `baselineComplete`, checks `__assertStillActive()` across async steps, and reports `focusRestore`.
- **Atomic PCB Transactions**: `--tx-pcb` requires scripts to read back, assert, and return `{ ok: true, verified: true }`; thrown errors or missing flags roll back automatically.
- **Static Safety Layer & Canvas Markers**: Public `invokeCode()` blocks ordering APIs, reflective/Unicode/bracket bypasses, and unapproved destructive calls; `mark`/`unmark` resolve live `tabId` from `documentUuid`.

---

## Requirements & Install

- **Node.js** `>= 18` (zero external npm dependencies)
- **Python** `>= 3.9` (for `.epro2` archive imports; `pymupdf` needed only for `datasheet-pins.py`)
- **JLCEDA Pro Desktop Client** (only for live capture/editing): `>= 4.1.94` base, `>= 4.1.118` full capabilities

```bash
git clone https://github.com/Yvainekuozyx-la/lceda-pro-skills.git
cd lceda-pro-skills
# Sync both skills into ~/.agents/skills/ (Antigravity & Codex)
npm run sync
# Or pick a custom target such as Claude Code:
node scripts/sync-skills.mjs --target ~/.claude/skills
```

In **Antigravity**, open a fresh blank conversation and check `/lceda` to confirm the updated skills are loaded.

---

## Quick Commands

```bash
# Unified review entry point
node lceda-pcb-review/scripts/review.mjs run --session <sessionId> --out <freshDir>
node lceda-pcb-review/scripts/review.mjs run --eprj3 <projectDir> --out <freshDir>
node lceda-pcb-review/scripts/review.mjs run --epro2 <archive.epro2> --out <freshDir>
node lceda-pcb-review/scripts/review.mjs run --enet <board.enet> --out <freshDir>

# Scaffolds & synthetic demo
node lceda-pcb-review/scripts/review.mjs init-spec --bundle <bundleDir> --out spec.json
node lceda-pcb-review/scripts/review.mjs init-smt-rules --bundle <bundleDir> --out rules.json
npm run demo

# Run full test suite (Node + Python)
npm test
```

See [lceda-pcb-review/references/engineering.en.md](lceda-pcb-review/references/engineering.en.md) for advanced workflows (`check-client.mjs`, `pin-evidence.mjs`, `datasheet-pins.py`, `review-placement.mjs`).

---

## Verification Status

| Area | Status | Notes |
| :--- | :---: | :--- |
| Automated unit & adversarial suite (93 Node + 4 Python) | **PASS (97/97)** | Covers unified CLI, scaffolds, synthetic demo, SMT parsing/gates, multi-page reconstruction, copper projection, impedance export, static guards, V3 `\|\|\|` & truncation handling |
| Live desktop CLI & PCB transaction rollback (`JLCEDA Pro 4.1.128`) | **PASS (`HALF_OFFLINE`)** | Exercised `doc`/`doctor`/`sessions`/`inspect`/`snapshot`/`mark`/`unmark`/`close --destroy`, commit, throw rollback, and `return false` rollback |
| Multi-board V3 pad & board review replay | **PASS** | 379 pads across 3 real designs matched desktop captures within `0.05 mil` per axis; multi-page `ESP32-S3` archive & interactive HTML report verified |
| SMT negative replay & official preview landmarks | **PASS** | Verified tab/UTF-16LE exports, 9 fault injections, and `90°`/`3.04 mm` official preview errors; positive library export uses synthetic credentials |
| Live `ONLINE` cloud project & real manual-confirmed SMT order | **Pending** | Not yet validated against an authenticated `ONLINE` cloud session or a desensitized real factory-confirmed SMT order; online impedance solving remains manual |

---

## License

[MIT](LICENSE)
