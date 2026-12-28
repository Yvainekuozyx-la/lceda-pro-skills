# Engineering quick reference

[中文](engineering.md)

## Schematic netlist only

```bash
node lceda-pcb-review/scripts/enet-review.mjs board.enet new-report.json
```

Use JLCEDA components / pinInfoMap JSON and a fresh output path. Exit 1 indicates duplicate references, pin conflicts or a read error. Review findings even on exit 0. Similar supplies remain separate. A candidate resistor needs an exclusive two-terminal node next to the LED. Board review also checks the pad nets. Confirm population, current, resistance and polarity separately.

## Multiple endpoint scopes

Merge these fields into spec.json after substituting actual pin numbers. The primary scope uses signals. Alternatives are numbered #1, #2 and so on. Set pair.maxSkewMm only with a documented limit.

```json
{
  "signals":[{"net":"DP","ends":["J1.A6","U1.2"]},{"net":"DN","ends":["J1.A7","U1.3"]}],
  "pairs":[{"a":"DP","b":"DN","alternates":[{"ends":[["J1.B6","U1.2"],["J1.B7","U1.3"]]}]}]
}
```

Single-signal lengths still require an unbranched net. BRANCH_ONLY follows a unique outer-layer tree path. PROJECTED records all off-center through vias on the net. A projection must be unique and within both trace half-width and via radius. Vertical lengths and lateral offsets are excluded. Loops, islands, dangling branches, pours, arcs, blind vias and uncertain anchors prevent estimates. Straight-track gaps include endpoints and crossings but exclude vias, arcs and pads. Neither measurement substitutes for DRC or impedance analysis.

## Related projects

Independent implementations inspired by the following projects. No runtime dependency.

- [easyeda/easyeda-enhanced-pcb-skill · Apache-2.0](https://github.com/easyeda/easyeda-enhanced-pcb-skill/blob/main/references/hs-tools.md) — endpoint scopes and branches
- [easyeda/easyeda-schematic-review-skill · Apache-2.0](https://github.com/easyeda/easyeda-schematic-review-skill/blob/main/scripts/lint.mjs) — pin-name boundaries and review evidence
- [Jean-Valjean-dev/lceda-review · MIT](https://github.com/Jean-Valjean-dev/lceda-review) — rail names, LED topology and public sample-board.enet

## PDF and physical evidence

Capture the board first. Both --pdf and --solver are optional. In jobs.json specify the PDF relative to the job file. Rows give one-based page, top, bottom, pin left/right and name left/right in PDF points using word origins. Verify package, variant, columns, coverage and footnotes. Text PDFs only. Keep MPN and source in spec.devices.

```bash
python -m pip install pymupdf
python lceda-pcb-review/scripts/datasheet-pins.py jobs.json pdf.json
node lceda-pcb-review/scripts/design-review.mjs --board capture/boards/01-main --sch capture/sch-netlist.json --spec spec.json --evidence pins.json --pdf pdf.json --solver solver.json --out fresh
```

`jobs.json`

```json
{"U1":{"pdf":"vendor.pdf","mpn":"EXACT-MODEL","tables":[[3,100,300,50,90,100,150]]}}
```

Coordinates are local to each page. Explicit matching labels join pages. Units require matching device and symbol, different units and disjoint pins. AUTO_NAME_REVIEW flags identical endpoints with changed generated names.

Set spec.fillScale to 1 or 10 only after verifying contour-to-mil scale against outline and holes. Two layers default to the opposite side. Otherwise map signal to adjacent reference layer IDs using signals[].referenceLayers. Sampling covers straight centerlines every 2 mil or less over flattened solid contours with holes. Check isolated islands, tracks, vias and repour state separately.

impedance.json exports stack and longest parallel overlap. Confirm actual mask and fabrication stack in the calculator. --solver reads the linked forward.request and response schema. UUID, parameter identifier, model and result validity must agree. The linked example fails identifier equality. Partial geometry agreement cannot verify impedance.

[JLCPCB calculator](https://jlcpcb.com/pcb-impedance-calculator/) · [solver example](https://github.com/c123178/easyeda-pro-production-skills/blob/main/skills/easyeda-api/references/jlc-7628-50ohm-evidence.json) · [EasyEDA units](https://github.com/easyeda/easyeda-eprj3-skill) · [copper workflow](https://github.com/easyeda/easyeda-enhanced-pcb-skill/blob/main/references/power-partition.md)


## Schematic evidence

Run the import, client capture and audit below first. Keep the same session open. Use Node 20+, Python 3 on PATH as python, the sibling lceda-online-edit skill and library download permission. For a board-specific schematic pass the same --sch to both commands.

```bash
node lceda-pcb-review/scripts/pin-evidence.mjs --dir project --board capture/boards/01-main --session SESSION_ID --out pins.json
node lceda-pcb-review/scripts/design-review.mjs --board capture/boards/01-main --sch capture/sch-netlist.json --spec spec.json --mechanical client-report/mechanical-audit.json --evidence pins.json --out review
```

Omit --session for geometry only. Choose --evidence or --static. Keep pins.json private. It records hashes and UUIDs for reproducibility. Capture hashes detect mixed inputs but do not authenticate files. Check the current library against the project revision and provide exact datasheet references. Missing libraries stay unverified.

Use manual review for detached labels, hierarchical ports and ambiguous units. Only right-angle rotations are supported. Anonymous nets require identical complete endpoint sets of two or more pins and an autogenerated client name. Review aliases. EXPLICIT_NC requires an isolated marked pin, matching SCH flag and empty PCB and pad nets for pin review. Check that the manufacturer permits it. MATCH does not establish correct operation.

## Import and comparison

```bash
python lceda-pcb-review/scripts/import-epro2.py board.epro2 --out fresh
node lceda-pcb-review/scripts/audit-bundle.mjs --bundle fresh --out report
node lceda-pcb-review/scripts/engineering.mjs --board capture/boards/01-main --sch capture/sch-netlist.json --static static.json --spec spec.json > current.json
node lceda-pcb-review/scripts/engineering.mjs --board capture/boards/01-main --sch capture/sch-netlist.json --static static.json --spec spec.json --previous current.json > next.json
```

The first pair accepts unencrypted V3 .epru or DOCHEAD-based .esch2 and .epcb2 records. Use a fresh directory. Limits are 5,000 entries and 256 MiB expanded. Inspect documents and archiveSha256 in meta.json. Offline captures reconstruct supported footprint pad anchors but lack client DRC.

For the second pair, substitute actual paths from a separate capture. Use matching board-specific sources. Only --board is required. Use UTF-8 JSON (pipe to Set-Content -Encoding utf8 in Windows PowerShell 5.1). Example static input is `[{"nets":[{"name":"VCC","pins":[{"ref":"U1","num":"16","name":"VDD"}]}]}]`. Reference, number and net are exact. Reconcile aliases, duplicate endpoints, missing pins and page scopes manually. Check datasheet, symbol, schematic and physical pads. MATCH describes supplied data only.

## Client cross-check

Use a fresh --session capture and the same board revision. Replace the sample directories. Inspect the client audit independently even when positions match. Add --rules for independently calibrated placements.

```bash
node lceda-pcb-review/scripts/check-client.mjs --offline fresh/boards/01-PCB-1 --client capture/boards/01-PCB1
node lceda-pcb-review/scripts/audit-bundle.mjs --bundle capture --out client-report
node lceda-pcb-review/scripts/audit-smt.mjs --board capture/boards/01-PCB1 --sch capture/sch-netlist.json --offline fresh/boards/01-PCB-1 --bom capture/bom.csv --cpl placement.csv
```

Match board UUID, components and pad IDs, pin numbers, nets, layers and coordinates. Compare angles modulo 360 and allow 0.05 mil per axis for displayed precision. Mirror local Y before rotation for the bottom side. Resolve direct Footprint or Device metadata. Missing mappings or pad offsets above 0.02 mil stay unresolved. These are software thresholds, not manufacturing tolerances. PLACEMENT_MATCH excludes traces, DRC and production approval. canvasCheck separates Mid/Ref residuals in mm. Confirm non-SMD rows against the assembly plan. No automatic offset learning.

## Example spec.json

```json
{
  "devices":{"U1":{"mpn":"EXAMPLE","source":"manual p.3","librarySource":"symbol rev A","datasheet":{"1":"IN","2":"OUT"},"library":{"1":"IN","2":"OUT"}}},
  "rails":[{"ref":"U1","input":"VIN","output":"3V3","kind":"LDO","vin":5,"vout":3.3,"limitA":0.5,"loads":[{"ref":"U2","amps":0.2}],"thetaJA":70,"ambientC":40,"maxC":125,"source":"example"}],
  "analog":[
    {"ref":"R1","kind":"RC","ohms":1000,"farads":1e-6,"source":"example"},
    {"ref":"U3","kind":"noninverting","rf":9000,"rg":1000,"gbwHz":1000000,"source":"example"},
    {"ref":"U2","kind":"ADC","bits":12,"vref":3.3,"inputV":2,"source":"example"},
    {"ref":"Y1","kind":"crystal","caps":["C1","C2"],"strayPf":2,"source":"example"}
  ],
  "alternatives":[{"ref":"U1","mpn":"OTHER","source":"example","footprint":"SOT","pins":{"1":"IN","2":"OUT"},"requiredV":5,"requiredA":0.5,"maxV":6,"maxA":1}]
}
```

- Groups and rail names are hints. Trace each chain and check loops and multiple drivers. Enter every load including downstream regulator inputs. No automatic efficiency or load propagation. Margin is limit minus summed loads. LDO loss is voltage drop times load. Estimated junction temperature adds loss times thermal resistance to ambient. Check dropout, quiescent current, actual cooling and transients separately.
- Single-pole RC, noninverting gain and bandwidth, and unipolar ADC estimates depend on supplied topology and values. The crystal model checks grounded pF capacitors on separate legs and adds stray capacitance to their series equivalent. Alternatives compare package, pins and ratings only. Check recommended conditions, timing, temperature and availability.
- Compare the same board and input scope. Changes cover part identity, placement and pins. Review routing, copper and changed assumptions separately. Repeat full checks before release.

## Replay sources

[ESP32-S3](https://github.com/11cookies11/esp32s3-usb-devboard) · [PD exports](https://github.com/ihsan-sa/hwde-boards/tree/74c399456bf01568d588eaf547c1cad205bb5082/PCB-0016-A_pd-trigger-lite) · [JLCPCB preview](https://github.com/JLCPCB/JLCPCB-SMT-Assembly-Components-orientation-fix) · [SMT](placement.md)

ESP32 yielded eight pages, one PCB and 45 parts. The PD KiCad conversion used LCSC and native coordinates for 11 placements and four exclusions. Six alternate LCSC Part fields differed and need procurement review. Preview landmarks do not establish real approval.

## Verify an Antigravity update

In a blank Antigravity App 2.43.1 conversation, type `/lceda` without sending. If the old description persists, save any drafts, refresh the blank window with Ctrl+R and check again. In our Windows test the lceda-pcb-review description then began with “嘉立创专业版审板、V3 焊盘与客户端比对、BOM/CPL 原点核查”. This verifies picker metadata. Existing conversation context can retain older instructions. Check [skill discovery precedence](https://antigravity.google/docs/skills/) for duplicate copies.

## Interactive review

```bash
node lceda-pcb-review/scripts/design-review.mjs --board capture/boards/01-main --sch capture/sch-netlist.json --spec spec.json --static static.json --mechanical client-report/mechanical-audit.json --out review
```

Open review/index.html locally. Filter by group or status, search, click a row to locate evidence, check reviewed items and export JSON before refreshing. Print uses the filtered list. HTML and JSON include private design data. The map only shows line segments and pad anchors. A checked row does not change its verdict.

Only --board and --out are mandatory. Use a fresh directory. Optional inputs must describe the same revision. --previous accepts a design/1 review.json from the same board. Changes in geometry array order can also trigger review. Run the main audit and assembly review separately.

Extend the existing spec with [synthetic input examples](review.example.json). Replace every example assumption. requirements binds a required feature to a pin and optional net. pinRules checks direct two-terminal pulls by exact value string, rail and reference or checks net/nc. limits compares values to supplied bounds in consistent units. loads supports resistive, mos and diode loss with duty from 0 to 1, watts, volts, amps and ohms. MOS conduction loss requires condition. modes.volts specifies assumed node voltages for each mos pin map. Body diode bias and drive are static indications only. No transient solver or automatic datasheet extraction.

signals.ends uses two ref.pin identifiers. Only simple unbranched centerlines count toward planar length. Via barrel length is excluded. pairs measures the closest same-layer straight segments across the two nets. Return via distances and clearances are projected mm. loops uses ordered pad anchors. zones are supplied board-coordinate rectangles in mil for plane voids or keepouts. bodies are already oriented axis-aligned boxes centered at the component anchor, in mm, with optional room above that side. mounts lists pads for manual inspection. No inferred plane connectivity, impedance, STEP collision or factory approval.
