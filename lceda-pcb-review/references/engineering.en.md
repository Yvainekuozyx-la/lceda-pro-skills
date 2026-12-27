# Engineering quick reference

[中文](engineering.md)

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

signals.ends uses two ref.pin identifiers. Only simple unbranched centerlines count toward planar length. Via barrel length is excluded. pairs samples same-layer edge gaps at segment midpoints. Return via distances and clearances are projected mm. loops uses ordered pad anchors. zones are supplied board-coordinate rectangles in mil for plane voids or keepouts. bodies are already oriented axis-aligned boxes centered at the component anchor, in mm, with optional room above that side. mounts lists pads for manual inspection. No inferred plane connectivity, impedance, STEP collision or factory approval.
