# lceda-pro-skills

[简体中文](README.md) · [Changelog](CHANGELOG.md) · [MIT license](LICENSE)

Two skills for JLCEDA Pro / EasyEDA Pro desktop users working with Codex, Antigravity or Claude Code.

- [Online editing](lceda-online-edit/SKILL.md) inspects existing sessions, captures a baseline and protects user windows during edits.
- [PCB review](lceda-pcb-review/SKILL.md) collects evidence per board, checks core IC pins against manufacturer datasheets, reviews layout and assembly, and reports unresolved risks. Offline project extraction cannot provide live DRC or ratline results.

## Multi-page review and physical checks

Reconstruct pages, mirrors and distinct symbol units. Extract PDF table rows, sample solid copper and export stack parameters. Official solving remains separate. [Configuration and limits](lceda-pcb-review/references/engineering.en.md)

## Netlist screening and branched paths

Run `node lceda-pcb-review/scripts/enet-review.mjs board.enet fresh.json` on a JLCEDA schematic netlist to screen duplicate references, pin conflicts, similar supply names and candidate LED resistors. With a board capture, check pad nets, measure multiple endpoint pairs and locate the closest same-layer straight traces. See [usage, limits and related projects](lceda-pcb-review/references/engineering.en.md).

## Independent symbol and connectivity checks

Follow the [quick reference](lceda-pcb-review/references/engineering.en.md) to retrieve source symbols by UUID and reconstruct schematic pages from geometry. A real board with 73 documented pins returned 53 connected matches, 10 explicit no-connects and 10 review items. Library coverage alone cannot establish device identity or function.

## Install

Use Node.js 18 or newer. Desktop operations need JLCEDA Pro 4.1.94 or newer, with 4.1.118 or newer for full functionality. Copy both skill folders side by side into your agent’s skills directory, typically `~/.agents/skills/` or `~/.claude/skills/`.

```bash
git clone https://github.com/Yvainekuozyx-la/lceda-pro-skills.git
cd lceda-pro-skills
node lceda-online-edit/scripts/lceda-ctl.mjs doctor
node lceda-online-edit/scripts/lceda-ctl.mjs sessions
```

## Review a board

Ask your agent to review the target board read-only and report missing evidence. To collect a bundle manually, run one extraction command from the repository root, then run the mechanical audit.

```bash
node lceda-pcb-review/scripts/extract-bundle.mjs --session SESSION_ID --out bundle
# Offline alternative
node lceda-pcb-review/scripts/extract-bundle.mjs --eprj3 PROJECT_DIR --out bundle
node lceda-pcb-review/scripts/audit-bundle.mjs --bundle bundle --out audit
```

## Check assembly files

Use the actual BOM and pick-and-place file (CPL) from the same board revision. The following example assumes a single board. For multiple boards, point `--sch` to the matching schematic netlist or omit it to use the board directory’s own netlist.

```bash
node lceda-pcb-review/scripts/audit-smt.mjs --board bundle/boards/01-PCB1 --sch bundle/sch-netlist.json --bom BOM.csv --cpl CPL.csv --rules rules.json
```

Use comma, semicolon or tab separators and UTF-8 or UTF-16LE with a byte order mark. BOM fields include Designator, Quantity and LCSC Part #. Quote grouped designators such as "R1,R2" in comma-separated files. CPL fields are Designator, Mid X, Mid Y (mm), Layer and Rotation (degrees).

Omit `--rules rules.json` for a first inventory. The [rules example](lceda-pcb-review/references/smt.md) shows how to exclude documented DNP, hand-installed and mechanical items. For each placed reference, supply independent evidence for its XY offsets, rotation sign and zero angle. The expected rotation is `sign × PCB angle + zeroDeg` modulo 360°. Never fit corrections to the file under review.

| Exit | Meaning |
| --- | --- |
| 0 | FILES_ALIGNED. Review pin 1, polarity and bottom-side orientation in the actual assembly preview before release. |
| 1 | BLOCKED. Inspect the JSON issues for conflicts or missing evidence. |
| 2 | BLOCKED. Check file paths, encoding, headers and input structure. |

### Rotation library and visual checks

Ascending groups such as R01-R03 preserve padding. Add `--checklist review.md` to create a new Markdown checklist. A vision-capable agent should open the PCB view, package drawing and assembly preview, reconcile viewing sides and record pin 1, polarity and connector orientation per reference. Missing evidence stays unverified.

Optional `--library library.json` reads a user-maintained array. Example disabled entry:

```json
[{"lcsc":"C123","footprint":"DEMO","side":"T","profile":"demo-v1","sign":1,"zeroDeg":0,"verified":false,"source":""}]
```

Set verified only after independent confirmation with a recorded source. Match the exact part, footprint, side (T/B) and process revision. Add `"profile":"demo-v1","offsets":{"U1":{"dxMm":0,"dyMm":0}}` to rules using actual board offsets. Duplicate matches require review. Explicit per-reference calibration takes priority. No factory library is bundled.

## From preview to engineering confirmation

Follow the [evidence example and official sources](lceda-pcb-review/references/placement.md). A vision agent supplies registered landmarks. The checker compares centers and pin quadrants and extracts the pin quadrant from TI-style tape rows. PREVIEW cannot teach the library. ENGINEERING needs matching design metadata, independent calibration and explicit human confirmation. Supply the matching confirmation object and complete checklist. Timeout approval and pending reviews are blocked. Optional --save creates a new file. Include --library old.json to retain previous entries.

```bash
node lceda-pcb-review/scripts/review-placement.mjs --audit audit.json --evidence evidence.json --save next.json
```

## Client and offline cross-check

In Antigravity, check `/lceda` in a blank conversation. See [update verification](lceda-pcb-review/references/engineering.en.md#verify-an-antigravity-update).

See the [client workflow](lceda-pcb-review/references/engineering.en.md). V3 pad reconstruction includes bottom mirroring and canvas origins. Three designs matched 379 pad anchors within 0.05 mil per axis. A desktop project copy exercised rollback, commit and restore. Non-SMD rows require assembly review. Missing calibration or manual approval still blocks library export. Regression suite includes 87 Node and four Python tests.

## Interactive board report

[Quick reference](lceda-pcb-review/references/engineering.en.md#interactive-review) · [Example inputs](lceda-pcb-review/references/review.example.json)

Generate a local HTML board map and JSON evidence. Review functional requirements, power scenarios, pin pulls, ratings, return vias, differential sampling and mechanical envelopes. Model inputs require engineering evidence. Results remain subject to manual review.

## Engineering review

Use the [quick reference](lceda-pcb-review/references/engineering.en.md) for V3 .epro2 imports (Python 3.9+ and Node), per-board three-source comparison, pin evidence, power paths, analog estimates, substitute screening and revision differences. Extraction needs an empty destination. Offline results cannot establish client DRC or assembly orientation. New --tx-pcb scripts must read back and assert changes, then return `{ok:true, verified:true}`. Regenerate old SMT reports with --rules. Placement export checks file hashes, MPN and explicit human approval.

Regression coverage includes a public ESP32-S3 archive, a local CD4060 capture, and PD manufacturing exports with nine fault injections. Official preview replay is a negative test. Successful receipt-based export uses synthetic fixtures only.

## Run regression tests

```bash
node --test lceda-online-edit/test/lceda-ctl.test.mjs lceda-pcb-review/test/review-pipeline.test.mjs lceda-pcb-review/test/smt.test.mjs lceda-pcb-review/test/engineering.test.mjs lceda-pcb-review/test/design-review.test.mjs
python lceda-pcb-review/test/import_epro2_test.py
```
