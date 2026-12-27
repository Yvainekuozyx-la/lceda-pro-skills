import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  BUNDLE_SCHEMA,
  buildOnlineExtractScript,
  decodePadNetRecord,
  extractFromEprj3,
  normalizeJlcedaNetlist,
  parseV3LogDocument,
} from '../scripts/extract-bundle.mjs';
import {
  assertPathWithin,
  auditBundle,
  classifyNet,
  escapeMdCell,
  inferCopperLayerCount,
  inferCopperLayerCountInfo,
  isUsbTypeCPart,
  levenshtein,
  loadBundleFromDir,
  normalizeDiffPairs,
  parseResistanceOhms,
  renderAuditMarkdown,
  renderPinMatrixSkeleton,
  runAuditToDir,
} from '../scripts/audit-bundle.mjs';
import {
  ONLINE_RUNTIME_HELPERS,
  validateMarkers,
} from '../../lceda-online-edit/scripts/lceda-ctl.mjs';

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

// ============================================================================
// 1. Online Extraction Script: Isolation, Mid-Capture Focus Drift (R2-03),
//    Ratlines Total Drift (R2-P1-08), Partial Pad Fetch, Multi-Board Schematics
// ============================================================================

test('buildOnlineExtractScript isolates board ready failure and exposes verified focusRestore', async () => {
  const code = buildOnlineExtractScript(ONLINE_RUNTIME_HELPERS, { includeScreenshots: false });
  const fn = new AsyncFunction('eda', code);

  const focusCalls = [];
  let activeUuid = 'pcb-A';
  let drcCalls = 0;

  const mockEda = {
    dmt_Project: {
      async waitForReady() { return true; },
      async getCurrentProjectInfo() { return { uuid: 'proj-1', friendlyName: 'MultiBoard' }; },
    },
    sys_Environment: {
      isClient: () => true,
      isHalfOfflineMode: () => false,
      getEditorCurrentVersion: () => '4.1.128',
    },
    dmt_Board: {
      async getAllBoardsInfo() {
        return [
          { name: 'MainBoard', pcb: { uuid: 'pcb-A', name: 'BoardA' }, schematic: { uuid: 'sch-A', name: 'SchA', page: [] } },
          { name: 'SubBoard', pcb: { uuid: 'pcb-B', name: 'BoardB' }, schematic: { uuid: 'sch-B', name: 'SchB', page: [] } },
        ];
      },
    },
    dmt_SelectControl: {
      async getCurrentDocumentInfo() {
        return { uuid: activeUuid, tabId: `tab-${activeUuid}`, documentType: 3 };
      },
    },
    dmt_EditorControl: {
      async openDocument(uuid) {
        if (uuid === 'pcb-B') return 'tab-pcb-B'; // waitForDocumentReady returns false
        activeUuid = uuid;
        return `tab-${uuid}`;
      },
      async waitForDocumentReady(tabId) {
        return tabId !== 'tab-pcb-B';
      },
      async activateDocument(tabId) {
        focusCalls.push(tabId);
        activeUuid = tabId.replace(/^tab-/, '');
        return true;
      },
    },
    dmt_Schematic: {
      async getAllSchematicPagesInfo() { return []; },
      async getCurrentSchematicPageInfo() { return null; },
    },
    dmt_Pcb: {
      async getAllPcbsInfo() { return [{ uuid: 'pcb-A', name: 'BoardA' }, { uuid: 'pcb-B', name: 'BoardB' }]; },
      async getCurrentPcbInfo() { return { uuid: activeUuid, name: activeUuid }; },
    },
    pcb_Net: {
      async getNetlist() { return JSON.stringify({ components: {} }); },
      async getAllNets() { return []; },
    },
    pcb_Layer: {
      async getStackup() { return { layers: [{ layerId: 1, kind: 'copper' }, { layerId: 2, kind: 'copper' }] }; },
      async getAllLayers() { return [{ id: 1, type: 'SIGNAL' }, { id: 2, type: 'SIGNAL' }]; },
    },
    pcb_Drc: {
      async getCurrentRuleConfiguration() { return {}; },
      async getNetRules() { return []; },
      async getAllNetClasses() { return []; },
      async getAllDifferentialPairs() { return []; },
      async getAllEqualLengthNetGroups() { return []; },
      async checkDetailed() {
        drcCalls += 1;
        return { state: 'passed', totalCount: 0, failedItems: 0, violations: [] };
      },
    },
    pcb_Document: {
      async getRatlines() { return { items: [], hasMore: false, total: 0 }; },
    },
    pcb_PrimitiveComponent: { async getAll() { return []; }, async getAllPinsByPrimitiveId() { return []; } },
    pcb_PrimitivePad: { async getAll() { return []; } },
    pcb_PrimitiveLine: { async getAll() { return []; } },
    pcb_PrimitiveArc: { async getAll() { return []; } },
    pcb_PrimitiveVia: { async getAll() { return []; } },
    pcb_PrimitivePour: { async getAll() { return []; } },
    pcb_PrimitiveString: { async getAll() { return []; } },
    pcb_ManufactureData: { async getBomFile() { return null; } },
  };

  const result = await fn(mockEda);
  assert.equal(result.pcbBundles.length, 2);
  assert.equal(result.pcbBundles[0].status, 'COMPLETE');
  assert.equal(result.pcbBundles[0].schematicUuid, 'sch-A');
  assert.equal(result.pcbBundles[1].status, 'FAILED');
  assert.equal(result.pcbBundles[1].errorCode, 'DOCUMENT_NOT_READY');
  assert.equal(drcCalls, 1);
  assert.deepEqual(focusCalls, ['tab-pcb-A']);
  assert.equal(result.focusRestore.restored, true);
  assert.equal(result.focusRestore.method, 'activateDocument');
});

test('R2-03 & R2-P1-04/08: detects mid-capture focus drift, ratlines total drift, and partial component pad failures', async () => {
  const code = buildOnlineExtractScript(ONLINE_RUNTIME_HELPERS, { includeScreenshots: false });
  const fn = new AsyncFunction('eda', code);

  let activeUuid = 'pcb-A';
  let ratCall = 0;
  let openACount = 0;

  const mockEda = {
    dmt_Project: {
      async waitForReady() { return true; },
      async getCurrentProjectInfo() { return { uuid: 'proj-drift', friendlyName: 'DriftProj' }; },
    },
    sys_Environment: {
      isClient: () => true,
      isHalfOfflineMode: () => false,
      getEditorCurrentVersion: () => '4.1.128',
    },
    dmt_Board: { async getAllBoardsInfo() { return []; } },
    dmt_SelectControl: {
      async getCurrentDocumentInfo() {
        return { uuid: activeUuid, tabId: `tab-${activeUuid}`, documentType: 3 };
      },
    },
    dmt_EditorControl: {
      async openDocument(uuid) {
        if (uuid === 'pcb-A') {
          openACount += 1;
          if (openACount > 1) return null; // fail fallback restore too!
        }
        activeUuid = uuid;
        return `tab-${uuid}`;
      },
      async waitForDocumentReady() { return true; },
      async activateDocument() { return false; }, // simulate failed focus restore!
    },
    dmt_Schematic: { async getAllSchematicPagesInfo() { return []; } },
    dmt_Pcb: {
      async getAllPcbsInfo() {
        return [
          { uuid: 'pcb-A', name: 'BoardA_WillDrift' },
          { uuid: 'pcb-B', name: 'BoardB_RatlineDriftAndPadFail' },
        ];
      },
      async getCurrentPcbInfo() { return { uuid: activeUuid, name: activeUuid }; },
    },
    pcb_Net: {
      async getNetlist() {
        // Simulate user switching active tab mid-capture right during pcb-A netlist read!
        if (activeUuid === 'pcb-A') activeUuid = 'pcb-B';
        return JSON.stringify({ components: {} });
      },
      async getAllNets() { return []; },
    },
    pcb_Layer: {
      async getStackup() { return { layers: [{ layerId: 1, kind: 'copper' }, { layerId: 2, kind: 'copper' }] }; },
      async getAllLayers() { return []; },
    },
    pcb_Drc: {
      async getCurrentRuleConfiguration() { return {}; },
      async getNetRules() { return []; },
      async getAllNetClasses() { return []; },
      async getAllDifferentialPairs() { return []; },
      async getAllEqualLengthNetGroups() { return []; },
      async checkDetailed() { return { state: 'passed', totalCount: 0, failedItems: 0, violations: [] }; },
    },
    pcb_Document: {
      async getRatlines() {
        ratCall += 1;
        // Total changes between pages (2 -> 5): MUST mark PARTIAL!
        if (ratCall === 1) return { items: [{ net: 'A' }], hasMore: true, nextCursor: 'cursor-2', total: 2 };
        return { items: [{ net: 'B' }], hasMore: false, total: 5 };
      },
    },
    pcb_PrimitiveComponent: {
      async getAll() {
        return [
          { getState_PrimitiveId: () => 'c1', getState_Designator: () => 'U1' },
          { getState_PrimitiveId: () => 'c2', getState_Designator: () => 'U2' },
        ];
      },
      async getAllPinsByPrimitiveId(id) {
        if (id === 'c2') throw new Error('pad rpc failed');
        return [{ getState_PrimitiveId: () => 'p1', getState_PadNumber: () => '1', getState_Net: () => '3V3', getState_X: () => 10, getState_Y: () => 20 }];
      },
    },
    pcb_PrimitivePad: { async getAll() { return []; } },
    pcb_PrimitiveLine: { async getAll() { return []; } },
    pcb_PrimitiveArc: { async getAll() { return []; } },
    pcb_PrimitiveVia: { async getAll() { return []; } },
    pcb_PrimitivePour: { async getAll() { return []; } },
    pcb_PrimitiveString: { async getAll() { return []; } },
    pcb_ManufactureData: { async getBomFile() { return null; } },
  };

  const result = await fn(mockEda);
  // Board A aborted cleanly with FOCUS_DRIFT_DETECTED
  assert.equal(result.pcbBundles[0].status, 'FAILED');
  assert.equal(result.pcbBundles[0].errorCode, 'FOCUS_DRIFT_DETECTED');
  // Board B completed, but ratlines flagged PARTIAL due to total drift AND padFetchSummary tracked U2 failure
  assert.equal(result.pcbBundles[1].status, 'COMPLETE');
  assert.equal(result.pcbBundles[1].ratlines.status, 'PARTIAL');
  assert.match(result.pcbBundles[1].ratlines.error, /total changed/i);
  assert.equal(result.pcbBundles[1].padFetchSummary.success, 1);
  assert.equal(result.pcbBundles[1].padFetchSummary.failed, 1);
  assert.deepEqual(result.pcbBundles[1].padFetchSummary.failedRefs, ['U2']);
  // Focus restore failure surfaced explicitly instead of swallowed
  assert.equal(result.focusRestore.restored, false);
  assert.equal(result.focusRestore.reason, 'restore_api_returned_false');
});

// ============================================================================
// 2. Official V3 Incremental Log Decoder: Truncation (R2-14/15) & PAD_NET
// ============================================================================

test('parseV3LogDocument handles trailing `|`, ticket merge, client tie-break, deletions, DELETE_DOC, and R2-14 truncated lines', () => {
  const log = [
    '{"type":"DOCHEAD","ticket":1}||{"docType":"PCB","uuid":"pcb-uuid-1","client":"c2"}|',
    '{"type":"COMPONENT","id":"e1","ticket":1}||{"designator":"R1","x":100,"y":200}|',
    '{"type":"COMPONENT","id":"e1","ticket":5}||{"designator":"R1","x":300,"y":400}|',
    '{"type":"VIA","id":"v1","ticket":2,"client":"c2"}||{"net":"GND","x":10,"y":10,"holeDiameter":12,"diameter":24}|',
    '{"type":"VIA","id":"v1","ticket":2,"client":"c1"}||{"net":"GND","x":50,"y":50,"holeDiameter":12,"diameter":24}|',
    '{"type":"COMPONENT","id":"e_del","ticket":1}||{"designator":"R99","x":1,"y":1}|',
    '{"type":"COMPONENT","id":"e_del","ticket":3}||""|',
    '{"type":"PAD_NET","id":"[\\"PAD_NET\\",\\"e1\\",\\"1\\",\\"p1\\"]","ticket":4}||{"padNet":"3V3","padLen":10,"propagationDelay":5}|',
  ].join('\n');

  const parsed = parseV3LogDocument(log);
  assert.equal(parsed.deletedDoc, false);
  assert.equal(parsed.docUuid, 'pcb-uuid-1');
  assert.equal(parsed.parseErrorCount, 0);
  assert.equal(parsed.records.filter((r) => r.head.type === 'COMPONENT').length, 1);
  assert.equal(parsed.records.find((r) => r.head.type === 'COMPONENT').body.x, 300);
  assert.equal(parsed.records.find((r) => r.head.type === 'VIA').body.x, 50);

  const decoded = decodePadNetRecord(parsed.records.find((r) => r.head.type === 'PAD_NET'));
  assert.deepEqual(decoded, {
    componentId: 'e1',
    padNumber: '1',
    padId: 'p1',
    net: '3V3',
    padLen: 10,
    propagationDelay: 5,
    format: 'official-keyed-id',
  });

  // Real JLCEDA Pro / easyeda-eprj3 files emit `|||` (terminated empty body) for NET/RULE_SELECTOR
  const withTerminatedEmpty = `${log}\n{"type":"NET","ticket":1126,"id":"[\\"NET\\",\\"\\"]"}|||\n`;
  const parsedEmpty = parseV3LogDocument(withTerminatedEmpty);
  assert.equal(parsedEmpty.parseErrorCount, 0);

  // R2-14: Truncated trailing line (`||` with empty body and NO trailing `|`) MUST NOT delete live v1 and MUST increment parseErrorCount!
  const truncatedLog = `${log}\n{"type":"VIA","id":"v1","ticket":99}||\n`;
  const parsedTrunc = parseV3LogDocument(truncatedLog);
  assert.equal(parsedTrunc.parseErrorCount, 1);
  assert.match(parsedTrunc.parseErrors[0].reason, /Truncated/i);
  assert.equal(parsedTrunc.records.filter((r) => r.head.type === 'VIA').length, 1, 'Truncated line must NOT delete live VIA');

  // Whole-document DELETE_DOC discards all records
  const delDoc = parseV3LogDocument(`${log}\n{"type":"DELETE_DOC","ticket":99}||{}|\n`);
  assert.equal(delDoc.deletedDoc, true);
  assert.equal(delDoc.records.length, 0);
});

// ============================================================================
// 3. Netlist Normalization: Multi-part Legal Merge vs Cross-Device Dup (R2-12)
// ============================================================================

test('normalizeJlcedaNetlist merges legal multi-part op-amps cleanly while catching cross-device duplicate refdes (R2-12) & pin conflicts', () => {
  // Legal dual op-amp U1A (pins 1-3) + U1B (pins 5-7): same device, non-overlapping pins
  const legal = normalizeJlcedaNetlist({
    components: {
      uidA: { props: { Designator: 'U1', SubPartName: 'U1.1', Name: 'LM358' }, pinInfoMap: { 1: { net: 'OUT1' }, 2: { net: 'IN1N' }, 3: { net: 'IN1P' } } },
      uidB: { props: { Designator: 'U1', SubPartName: 'U1.2', Name: 'LM358' }, pinInfoMap: { 5: { net: 'IN2P' }, 6: { net: 'IN2N' }, 7: { net: 'OUT2' } } },
    },
  });
  assert.equal(legal.parts.length, 1);
  assert.equal(legal.anomalies.duplicateRefdes.length, 0);
  assert.equal(legal.anomalies.pinNetConflicts.length, 0);
  assert.equal(legal.stats.pins, 6);

  // R2-12: Two DIFFERENT devices share U1 even with non-overlapping pins (1,2 vs 3,4) -> MUST flag duplicateRefdes!
  const crossDeviceDup = normalizeJlcedaNetlist({
    components: {
      uid1: { props: { Designator: 'U1', DeviceName: 'LM358' }, pinInfoMap: { 1: { net: 'A' }, 2: { net: 'B' } } },
      uid2: { props: { Designator: 'U1', DeviceName: 'AMS1117-3.3' }, pinInfoMap: { 3: { net: '5V' }, 4: { net: '3V3' } } },
    },
  });
  assert.equal(crossDeviceDup.anomalies.duplicateRefdes.length, 1);
  assert.match(crossDeviceDup.anomalies.duplicateRefdes[0].reason, /mismatched_device_identity/);

  // Illegal duplicate designator with conflicting pin nets
  const conflict = normalizeJlcedaNetlist({
    components: {
      uid1: { props: { Designator: 'U1', Name: 'IC_A' }, pinInfoMap: { 1: { net: 'V1' } } },
      uid2: { props: { Designator: 'U1', Name: 'IC_B' }, pinInfoMap: { 1: { net: 'V2' } } },
    },
  });
  assert.equal(conflict.anomalies.duplicateRefdes.length, 1);
  assert.equal(conflict.anomalies.pinNetConflicts.length, 1);
  assert.deepEqual(conflict.anomalies.pinNetConflicts[0].nets.sort(), ['V1', 'V2']);
  const ownersOfU1Pin1 = Object.entries(conflict.nets).filter(([, eps]) => eps.includes('U1.1')).map(([n]) => n);
  assert.equal(ownersOfU1Pin1.length, 1);
});

// ============================================================================
// 4. Cross-Verified Five-State Evidence Gating (R2-04 through R2-10)
// ============================================================================

test('R2-04..R2-10: evidence gate cross-verifies real files and blocks forged COMPLETE metadata, contradictions, and pcbCount mismatch', () => {
  const baseClean = () => ({
    meta: {
      schema: BUNDLE_SCHEMA,
      projectName: 'GateTest',
      source: 'online-cli',
      totalSchematicPages: 1,
      loadedSchematicPages: 1,
      pcbCount: 1,
      evidence: { schPages: { status: 'COMPLETE' }, schNetlist: { status: 'COMPLETE' }, schDrc: { status: 'COMPLETE' } },
    },
    schNetlistFile: { exists: true, data: { parts: [{ ref: 'R1', name: '10k', lcsc: 'C1', pins: { 1: { net: '3V3' }, 2: { net: 'GND' } } }], nets: { '3V3': ['R1.1'], GND: ['R1.2'] } }, error: null },
    schNetlist: { parts: [{ ref: 'R1', name: '10k', lcsc: 'C1', pins: { 1: { net: '3V3' }, 2: { net: 'GND' } } }], nets: { '3V3': ['R1.1'], GND: ['R1.2'] } },
    schDrcFile: { exists: true, data: { ok: true, data: [] }, error: null },
    schDrc: { ok: true, data: [] },
    boards: [{
      boardMeta: {
        boardKey: '01-main', name: 'Main', uuid: 'pcb-1', status: 'COMPLETE',
        evidence: { boardReady: { status: 'COMPLETE' }, pcbNetlist: { status: 'COMPLETE' }, pcbDrc: { status: 'COMPLETE' }, ratlines: { status: 'COMPLETE' } },
      },
      pcbNetlist: { exists: true, data: { parts: [{ ref: 'R1', pins: { 1: { net: '3V3' }, 2: { net: 'GND' } } }], nets: { '3V3': ['R1.1'], GND: ['R1.2'] } }, error: null },
      pcbDrc: { exists: true, data: { status: 'COMPLETE', state: 'passed', totalCount: 0, failedItems: 0, violations: [] }, error: null },
      ratlines: { exists: true, data: { status: 'COMPLETE', items: [], total: 0, hasMore: false, truncated: false, error: null }, error: null },
      stackup: { exists: true, data: { stackup: { layers: [{ layerId: 1, kind: 'copper' }, { layerId: 2, kind: 'copper' }] }, layers: [] }, error: null },
      rules: { exists: true, data: { differentialPairs: [] }, error: null },
      pcbGeometry: { exists: true, data: { components: [{designator:"R1"}], componentPads: [], tracks: [], arcs: [], vias: [], netLengths: {} }, error: null },
    }],
  });

  for(const mutate of [
    b=>b.pcbDrc.data={state:'passed'}, b=>b.boardMeta.evidence.pcbDrc.status='FAILED',
    b=>b.ratlines.data={items:[]}, b=>delete b.pcbGeometry,
    b=>b.boardSchNetlist={exists:true,data:{parts:[]}}
  ]){ const copy=baseClean();mutate(copy.boards[0]);assert.equal(auditBundle(copy).mechanicalVerdict,'BLOCKED'); }
  // Sanity baseline passes Stage 1 cleanly
  const okRes = auditBundle(baseClean(), { scope: 'full' });
  assert.equal(okRes.counts.BLOCKER, 0);
  assert.equal(okRes.counts.P0, 0);

  // R2-04: ratlines.json missing on disk even though boardMeta says ratlines COMPLETE -> MUST BLOCK!
  const b04 = baseClean();
  b04.boards[0].ratlines = { exists: false, data: null, error: null };
  const r04 = auditBundle(b04, { scope: 'full' });
  assert.equal(r04.mechanicalVerdict, 'BLOCKED');
  assert.ok(r04.findings.some((f) => f.code === 'RATLINES_INCOMPLETE_OR_FAILED'));

  // R2-05: ratlines says COMPLETE, items=[], total=7, hasMore=true -> MUST BLOCK!
  const b05 = baseClean();
  b05.boards[0].ratlines = { exists: true, data: { status: 'COMPLETE', items: [], total: 7, hasMore: true, truncated: false }, error: null };
  const r05 = auditBundle(b05, { scope: 'full' });
  assert.equal(r05.mechanicalVerdict, 'BLOCKED');
  assert.ok(r05.findings.some((f) => f.code === 'RATLINES_INCOMPLETE_OR_FAILED'));

  // R2-06: sch-drc.json has { ok: false, error: 'timeout' } while meta claims COMPLETE -> MUST BLOCK without crashing!
  const b06 = baseClean();
  b06.schDrcFile = { exists: true, data: { ok: false, error: 'timeout' }, error: null };
  b06.schDrc = b06.schDrcFile.data;
  const r06 = auditBundle(b06, { scope: 'full' });
  assert.equal(r06.mechanicalVerdict, 'BLOCKED');
  assert.ok(r06.findings.some((f) => f.code === 'SCH_DRC_INCOMPLETE_OR_NOT_RUN'));

  // R2-07: sch-drc.json missing on disk while meta claims COMPLETE -> MUST BLOCK!
  const b07 = baseClean();
  b07.schDrcFile = { exists: false, data: null, error: null };
  b07.schDrc = null;
  const r07 = auditBundle(b07, { scope: 'full' });
  assert.equal(r07.mechanicalVerdict, 'BLOCKED');
  assert.ok(r07.findings.some((f) => f.code === 'SCH_DRC_INCOMPLETE_OR_NOT_RUN'));

  // R2-08: boardMeta.status='COMPLETE' but evidence.boardReady.status='PARTIAL' -> MUST BLOCK!
  const b08 = baseClean();
  b08.boards[0].boardMeta.evidence.boardReady = { status: 'PARTIAL', parseErrorCount: 1 };
  const r08 = auditBundle(b08, { scope: 'full' });
  assert.equal(r08.mechanicalVerdict, 'BLOCKED');
  assert.ok(r08.findings.some((f) => f.code === 'BOARD_NOT_READY'));

  // R2-09: PCB DRC self-contradiction (state='passed' yet violations non-empty) -> MUST BLOCK with PCB_DRC_INCONSISTENT!
  const b09 = baseClean();
  b09.boards[0].pcbDrc = { exists: true, data: { status: 'COMPLETE', state: 'passed', totalCount: 0, failedItems: 0, violations: [{ ruleName: 'Short', position: { x: 1, y: 2 } }] }, error: null };
  const r09 = auditBundle(b09, { scope: 'full' });
  assert.equal(r09.mechanicalVerdict, 'BLOCKED');
  assert.ok(r09.findings.some((f) => f.code === 'PCB_DRC_INCONSISTENT'));

  // R2-10: meta.pcbCount=2 while only 1 board loaded -> MUST BLOCK with PCB_COUNT_MISMATCH!
  const b10 = baseClean();
  b10.meta.pcbCount = 2;
  const r10 = auditBundle(b10, { scope: 'full' });
  assert.equal(r10.mechanicalVerdict, 'BLOCKED');
  assert.ok(r10.findings.some((f) => f.code === 'PCB_COUNT_MISMATCH'));

  // sch-only scope with valid SCH DRC never claims full tape-out pass
  const bSch = baseClean();
  bSch.boards = [];
  bSch.meta.pcbCount = 0;
  const rSchOnly = auditBundle(bSch, { scope: 'sch-only' });
  assert.equal(rSchOnly.mechanicalVerdict, 'SCH_ONLY_NOT_FOR_TAPE_OUT');
});

// ============================================================================
// 5. Copper Layer Inference (R2-18), Resistance Parsing (4m7 vs 4M7),
//    Copper ARCs (R2-17), JLCPCB 0.15/0.25mm Vias, Type-C Rules (R2-19)
// ============================================================================

test('R2-18 & R2 P2: inferCopperLayerCountInfo handles 2/4/6/8/unknown cleanly and parseResistanceOhms distinguishes 4m7 vs 4M7', () => {
  const twoLayerBoth = {
    stackup: { layers: [{ layerId: 1, kind: 'copper' }, { layerId: 101, kind: 'dielectric' }, { layerId: 2, kind: 'copper' }] },
    layers: [{ id: 1, type: 'SIGNAL', layerStatus: 1 }, { id: 2, type: 'SIGNAL', layerStatus: 1 }, { id: 3, type: 'SILKSCREEN', layerStatus: 1 }],
  };
  assert.deepEqual(inferCopperLayerCountInfo(twoLayerBoth), { copperLayers: 2, supported: true, source: 'stackup' });
  assert.equal(inferCopperLayerCount(twoLayerBoth), 2);

  // 8-layer board MUST NOT silently clamp to 6!
  const eightLayer = {
    stackup: { layers: [1, 15, 16, 17, 18, 19, 20, 2].map((id) => ({ layerId: id, kind: 'copper' })) },
  };
  assert.deepEqual(inferCopperLayerCountInfo(eightLayer), { copperLayers: 8, supported: false, source: 'stackup' });

  // Unknown stackup MUST NOT default to 2!
  assert.deepEqual(inferCopperLayerCountInfo({ stackup: null, layers: [] }), { copperLayers: null, supported: false, source: 'unknown' });
  assert.throws(() => inferCopperLayerCount(twoLayerBoth, 3), (e) => e.code === 'INVALID_LAYERS');

  // Case-sensitive resistance parsing: m = milliohm, M = megaohm
  assert.equal(parseResistanceOhms('0R'), 0);
  assert.equal(parseResistanceOhms('0Ω'), 0);
  assert.ok(Math.abs(parseResistanceOhms('4m7') - 0.0047) < 1e-9);
  assert.ok(Math.abs(parseResistanceOhms('10mΩ') - 0.01) < 1e-9);
  assert.equal(parseResistanceOhms('4M7'), 4700000);
  assert.equal(parseResistanceOhms('1M'), 1000000);
  assert.equal(parseResistanceOhms('4.7k'), 4700);
  assert.equal(parseResistanceOhms('4k7'), 4700);
  assert.equal(parseResistanceOhms('5.1k'), 5100);
  assert.equal(parseResistanceOhms('100kΩ'), 100000);
  assert.equal(parseResistanceOhms('330R'), 330);

  // Diff pairs as object (4.1.x BREAKING CHANGE)
  const dpObj = normalizeDiffPairs({ USB: { name: 'USB', positiveNet: 'USB_DP', negativeNet: 'USB_DM' } });
  assert.equal(dpObj.items.length, 1);
  assert.equal(dpObj.items[0].positiveNet, 'USB_DP');

  assert.equal(escapeMdCell('A|B\nC'), 'A\\|B C');
  assert.equal(levenshtein('I2C_SDA', 'I2C_SAD', 2), 2);
  assert.ok(levenshtein('ABCDEF', 'ZZZZZZ', 2) > 2);
});

test('R2-17/18/19 + JLCPCB 0.15/0.25mm + worst-element coord + per-board schematics + Type-C Rd value', () => {
  // Verify connector scoping for Type-C
  assert.equal(isUsbTypeCPart({ ref: 'J1', name: 'TYPE-C-16P' }), true);
  assert.equal(isUsbTypeCPart({ ref: 'U5', name: 'LED_CC_DRIVER' }), false);
  assert.equal(isUsbTypeCPart({ ref: 'U2', name: 'USB-C_PD_STUSB4500' }), false);
  assert.equal(isUsbTypeCPart({ ref: 'D1', name: 'USBC_ESD_ARRAY' }), false);

  const bundle = {
    meta: {
      schema: BUNDLE_SCHEMA,
      runId: 'run-r3-1',
      projectName: 'ComplexMultiPcbR3',
      projectUuid: 'proj-uuid-r3',
      source: 'online-cli',
      totalSchematicPages: 2,
      loadedSchematicPages: 2,
      pcbCount: 3,
      evidence: { schPages: { status: 'COMPLETE' }, schNetlist: { status: 'COMPLETE' }, schDrc: { status: 'COMPLETE' } },
    },
    schDrc: { ok: true, data: [] },
    schNetlist: {
      parts: [
        {
          ref: 'U1', name: 'STM32|F103', device: 'STM32F103C8T6', footprint: 'LQFP-48', lcsc: 'C8734',
          pins: {
            1: { net: '3V3', name: 'VDD|1', noConnected: false },
            2: { net: 'GND', name: 'VSS1', noConnected: false },
            3: { net: '', name: 'PA0', noConnected: true },
            4: { net: 'I2C_SDA', name: 'PB7', noConnected: false },
            5: { net: 'I2C_SCL', name: 'PB6', noConnected: false },
            6: { net: 'UART1_TX', name: 'PA9', noConnected: false },
            7: { net: 'UART2_TX', name: 'PA2', noConnected: false },
            8: { net: 'I2C_SAD', name: 'PB8', noConnected: false },
          },
        },
        // R2-19: Non-USB IC with CC1 & CC2 shorted together -> MUST NOT trigger TYPEC_CC_PINS_SHORTED!
        {
          ref: 'U5', name: 'LED_DRIVER_XYZ', device: 'LED_DRV', footprint: 'SOIC-8', lcsc: 'C9999',
          pins: {
            1: { net: '3V3', name: 'VDD' },
            2: { net: 'GND', name: 'GND' },
            3: { net: 'CURR_LIMIT', name: 'CC1' },
            4: { net: 'CURR_LIMIT', name: 'CC2' },
          },
        },
        // Passive USB Type-C connector with wrong 10k Rd on CC1 & proper 5.1k on CC2
        {
          ref: 'J1', name: 'TYPE-C-16P', device: 'TYPE-C-16P', footprint: 'USB-C-16P', lcsc: 'C165948',
          pins: {
            A5: { net: 'USB_CC1', name: 'CC1' },
            B5: { net: 'USB_CC2', name: 'CC2' },
          },
        },
        { ref: 'R3', name: '10k', lcsc: 'C25804', pins: { 1: { net: 'USB_CC1' }, 2: { net: 'GND' } } }, // Wrong Rd -> P1!
        { ref: 'R4', name: '5.1k', lcsc: 'C27834', pins: { 1: { net: 'USB_CC2' }, 2: { net: 'GND' } } }, // Valid Rd -> OK!
        { ref: 'C1', name: '100nF', lcsc: 'C1525', pins: { 1: { net: '3V3' }, 2: { net: 'GND' } } },
        { ref: 'R1', name: '0R', lcsc: 'C17168', pins: { 1: { net: '3V3' }, 2: { net: 'I2C_SDA' } } },
        { ref: 'R2', name: '4.7k', lcsc: 'C25900', pins: { 1: { net: '3V3' }, 2: { net: 'I2C_SCL' } } },
      ],
      nets: {
        '3V3': ['C1.1', 'R1.1', 'R2.1', 'U1.1', 'U5.1'],
        GND: ['C1.2', 'R3.2', 'R4.2', 'U1.2', 'U5.2'],
        I2C_SDA: ['R1.2', 'U1.4'],
        I2C_SCL: ['R2.2', 'U1.5'],
        UART1_TX: ['U1.6'],
        UART2_TX: ['U1.7'],
        I2C_SAD: ['U1.8'],
        CURR_LIMIT: ['U5.3', 'U5.4'],
        USB_CC1: ['J1.A5', 'R3.1'],
        USB_CC2: ['J1.B5', 'R4.1'],
      },
      anomalies: { duplicateRefdes: [], pinNetConflicts: [] },
    },
    boards: [
      // Board A: own boardSchNetlist (only U1, C1), tests 0.15/0.25mm via -> P1 NOT P0, and 1 mil copper ARC -> P0 (R2-17)
      {
        boardMeta: { boardKey: '01-boardA', name: 'BoardA', uuid: 'pcb-A', status: 'COMPLETE', evidence: { boardReady: { status: 'COMPLETE' }, pcbNetlist: { status: 'COMPLETE' }, pcbDrc:{status:'COMPLETE'}, ratlines:{status:'COMPLETE'} } },
        boardSchNetlist: {
          data: {
            parts: [
              { ref: 'U1', pins: { 1: { net: '3V3' }, 2: { net: 'GND' } } },
              { ref: 'C1', pins: { 1: { net: '3V3' }, 2: { net: 'GND' } } },
            ],
          },
        },
        pcbNetlist: {
          data: {
            parts: [
              { ref: 'U1', pins: { 1: { net: '3V3' }, 2: { net: 'GND' } } },
              { ref: 'C1', pins: { 1: { net: '3V3' }, 2: { net: 'GND' } } },
            ],
          },
        },
        pcbDrc: { data: { status: 'COMPLETE', state: 'passed', totalCount: 0, failedItems: 0, violations: [] } },
        ratlines: { data: { status: 'COMPLETE', items: [], total: 0, hasMore: false, truncated: false, error: null } },
        stackup: { data: { stackup: { layers: [{ layerId: 1, kind: 'copper' }, { layerId: 2, kind: 'copper' }] } } },
        rules: { data: { differentialPairs: [] } },
        pcbGeometry: {
          data: {
            components: [],
            componentPads: [],
            tracks: [{ net: '', layer: 3, x1: 0, y1: 0, x2: 100, y2: 0, width: 2.0 }], // silkscreen -> ignore
            arcs: [
              { net: '', layer: 3, x1: 10, y1: 10, width: 1.0 },       // silkscreen arc -> ignore
              { net: 'SIG', layer: 1, x1: 444, y1: 555, width: 1.0 },  // R2-17: copper 1 mil ARC -> P0!
            ],
            vias: [
              // 0.15/0.25 mm via (5.91 / 9.84 mil, ring 1.965 mil) -> JLC public capability -> P1 economic, NEVER P0!
              { id: 'v_015_025', net: 'GND', x: 200, y: 200, holeDiameter: 5.91, diameter: 9.84 },
            ],
            netLengths: {},
          },
        },
      },
      // Board B: worst-element coord test (worst via is 2nd entry @ (900, 950)) + PCB-side anomalies (R2-11)
      {
        boardMeta: { boardKey: '02-boardB', name: 'BoardB', uuid: 'pcb-B', status: 'COMPLETE', evidence: { boardReady: { status: 'COMPLETE' }, pcbNetlist: { status: 'COMPLETE' }, pcbDrc:{status:'COMPLETE'}, ratlines:{status:'COMPLETE'} } },
        boardSchNetlist: {
          data: {
            parts: [{ ref: 'R2', pins: { 1: { net: '3V3' }, 2: { net: 'I2C_SCL' } } }],
          },
        },
        pcbNetlist: {
          data: {
            parts: [{ ref: 'R2', pins: { 1: { net: '3V3' }, 2: { net: 'I2C_SCL' } } }],
            anomalies: {
              duplicateRefdes: [{ ref: 'R2', componentIds: ['p1', 'p2'] }],
              pinNetConflicts: [{ ref: 'R2', pin: '1', nets: ['3V3', 'GND'] }],
            },
          },
        },
        pcbDrc: { data: { status: 'COMPLETE', state: 'passed', totalCount: 0, failedItems: 0, violations: [] } },
        ratlines: { data: { status: 'COMPLETE', items: [], total: 0, hasMore: false, truncated: false, error: null } },
        stackup: { data: { stackup: { layers: [{ layerId: 1, kind: 'copper' }, { layerId: 2, kind: 'copper' }] } } },
        rules: { data: { differentialPairs: [] } },
        pcbGeometry: {
          data: {
            components: [], componentPads: [], tracks: [], arcs: [],
            vias: [
              { id: 'v_bad1', net: 'GND', x: 100, y: 100, holeDiameter: 5.0, diameter: 9.0 },
              { id: 'v_worst', net: 'GND', x: 900, y: 950, holeDiameter: 3.0, diameter: 7.0 }, // smallest!
            ],
            netLengths: {},
          },
        },
      },
      // Board C: 8-layer board -> MUST emit DFM_LAYER_COUNT_UNSUPPORTED and NOT clamp to 6L (R2-18)
      {
        boardMeta: { boardKey: '03-board8L', name: 'Board8L', uuid: 'pcb-8L', status: 'COMPLETE', evidence: { boardReady: { status: 'COMPLETE' }, pcbNetlist: { status: 'COMPLETE' }, pcbDrc:{status:'COMPLETE'}, ratlines:{status:'COMPLETE'} } },
        boardSchNetlist: { data: { parts: [{ ref: 'R2', pins: { 1: { net: '3V3' }, 2: { net: 'I2C_SCL' } } }] } },
        pcbNetlist: { data: { parts: [{ ref: 'R2', pins: { 1: { net: '3V3' }, 2: { net: 'I2C_SCL' } } }] } },
        pcbDrc: { data: { status: 'COMPLETE', state: 'passed', totalCount: 0, failedItems: 0, violations: [] } },
        ratlines: { data: { status: 'COMPLETE', items: [], total: 0, hasMore: false, truncated: false, error: null } },
        stackup: { data: { stackup: { layers: [1, 15, 16, 17, 18, 19, 20, 2].map((id) => ({ layerId: id, kind: 'copper' })) } } },
        rules: { data: { differentialPairs: [] } },
        pcbGeometry: { data: { components: [], componentPads: [], tracks: [], arcs: [], vias: [{ id: 'v', net: 'GND', x: 10, y: 10, holeDiameter: 4, diameter: 8 }], netLengths: {} } },
      },
    ],
  };

  const report = auditBundle(bundle, { scope: 'full', profile: 'jlc-basic' });

  // R2-19: Non-USB U5 CC1/CC2 short did NOT trigger TYPEC_CC_PINS_SHORTED; J1 R3=10k triggered TYPEC_CC_RD_VALUE_MISMATCH
  assert.equal(report.findings.some((f) => f.code === 'TYPEC_CC_PINS_SHORTED'), false);
  assert.ok(report.findings.some((f) => f.code === 'TYPEC_CC_RD_VALUE_MISMATCH' && f.title.includes('J1.CC1')));
  assert.equal(report.findings.some((f) => f.code === 'TYPEC_CC_RD_VALUE_MISMATCH' && f.title.includes('J1.CC2')), false);

  // Per-board schematics eliminated cross-board PART_MISSING_ON_PCB false positives!
  assert.equal(report.findings.some((f) => f.code === 'PART_MISSING_ON_PCB'), false);

  // Board A: 0.15/0.25mm via is P1 economic, NOT P0 capability; copper 1 mil ARC is P0 @ (444, 555)
  const boardAFindings = report.findings.filter((f) => f.boardUuid === 'pcb-A');
  assert.equal(boardAFindings.some((f) => f.code === 'JLC_VIA_DRILL_BELOW_CAPABILITY'), false);
  assert.equal(boardAFindings.some((f) => f.code === 'JLC_VIA_OUTER_BELOW_CAPABILITY'), false);
  assert.equal(boardAFindings.some((f) => f.code === 'JLC_VIA_ANNULAR_RING_BELOW_CAPABILITY'), false);
  assert.ok(boardAFindings.some((f) => f.code === 'JLC_VIA_DRILL_BELOW_ECONOMIC'));
  const arcFinding = boardAFindings.find((f) => f.code === 'JLC_TRACK_WIDTH_BELOW_CAPABILITY');
  assert.ok(arcFinding && arcFinding.severity === 'P0');
  assert.deepEqual(arcFinding.coord, { x: 444, y: 555, space: 'pcb' });

  // Board B: worst-element coord MUST point to (900, 950), NOT (100, 100); PCB anomalies surfaced as P0!
  const boardBFindings = report.findings.filter((f) => f.boardUuid === 'pcb-B');
  const worstDrill = boardBFindings.find((f) => f.code === 'JLC_VIA_DRILL_BELOW_CAPABILITY');
  assert.ok(worstDrill);
  assert.deepEqual(worstDrill.coord, { x: 900, y: 950, space: 'pcb' });
  assert.ok(boardBFindings.some((f) => f.code === 'PCB_DUPLICATE_REFDES' && f.severity === 'P0'));
  assert.ok(boardBFindings.some((f) => f.code === 'PCB_PIN_NET_CONFLICT' && f.severity === 'P0'));

  // Board C (8L): copperLayers === 8, dfmSupported === false, emits DFM_LAYER_COUNT_UNSUPPORTED and no fake 6L via error
  const board8L = report.boardReports.find((b) => b.boardUuid === 'pcb-8L');
  assert.equal(board8L.copperLayers, 8);
  assert.equal(board8L.dfmSupported, false);
  assert.ok(report.findings.some((f) => f.boardUuid === 'pcb-8L' && f.code === 'DFM_LAYER_COUNT_UNSUPPORTED'));
  assert.equal(report.findings.some((f) => f.boardUuid === 'pcb-8L' && f.code === 'JLC_VIA_DRILL_BELOW_CAPABILITY'), false);

  assert.ok(report.keyIcs.some(ic=>ic.boardKey==='01-boardA' && ic.ref==='U1'));
  // Exercise escaping on the actual board-specific matrix.
  report.keyIcs[0].pins[0].schPinName='VDD|1';
  const pinMd = renderPinMatrixSkeleton(report);
  assert.match(pinMd, /VDD\\\|1/);
  const auditMd = renderAuditMarkdown(report);
  assert.match(auditMd, /Board8L/);
});

// ============================================================================
// 6. Real V3 Offline .eprj3 End-to-End: Multi-Pad Conflict (R2-P0-04/R2-11),
//    Truncated Log Degradation (R2-15), Schema Guard, Path Traversal (R2-24),
//    Stale Marker Cleanup & Stale tabId Removal
// ============================================================================

test('offline .eprj3 V3 multi-pad conflict, truncated log PARTIAL gate, path traversal guard (R2-24), stale marker cleanup', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lceda-review-r3-'));
  try {
    const projDir = path.join(tmpRoot, 'DualBoardProj');
    const bundleDir = path.join(tmpRoot, 'bundle');
    const auditDir = path.join(tmpRoot, 'audit');
    const fakeSnapDir = path.join(tmpRoot, 'snapshot');
    const missingSchemaDir = path.join(tmpRoot, 'missing-schema');
    const traversalDir = path.join(tmpRoot, 'traversal');
    fs.mkdirSync(projDir, { recursive: true });
    fs.mkdirSync(fakeSnapDir, { recursive: true });
    fs.mkdirSync(missingSchemaDir, { recursive: true });
    fs.mkdirSync(traversalDir, { recursive: true });

    // Guard 1: Snapshot directory rejected
    fs.writeFileSync(path.join(fakeSnapDir, 'manifest.json'), JSON.stringify({ schema: 'lceda-online-snapshot/1' }), 'utf8');
    assert.throws(() => loadBundleFromDir(fakeSnapDir), (e) => e.code === 'INVALID_BUNDLE_SCHEMA');

    // Guard 2: Missing meta.schema rejected strictly (R2-P1-12)
    fs.writeFileSync(path.join(missingSchemaDir, 'meta.json'), JSON.stringify({ projectName: 'NoSchema' }), 'utf8');
    assert.throws(() => loadBundleFromDir(missingSchemaDir), (e) => e.code === 'INVALID_BUNDLE_SCHEMA');

    // Guard 3: Path traversal via board.dir rejected (R2-24)
    fs.writeFileSync(path.join(traversalDir, 'meta.json'), JSON.stringify({
      schema: BUNDLE_SCHEMA,
      boards: [{ boardKey: '01-evil', dir: '../../outside' }],
    }), 'utf8');
    assert.throws(() => loadBundleFromDir(traversalDir), (e) => e.code === 'PATH_TRAVERSAL_REJECTED');
    assert.throws(() => assertPathWithin(tmpRoot, path.join(tmpRoot, '../escape.json')), (e) => e.code === 'PATH_TRAVERSAL_REJECTED');

    // Construct V3 .eprj3 with:
    // - board_main: multi-pad same padNumber ("1") on different physical padIds (pad1a->GND, pad1b->5V) -> R2-P0-04!
    // - board_corrupt: truncated trailing record (`||`) -> R2-14/R2-15!
    fs.writeFileSync(path.join(projDir, 'DualBoardProj.eprj3'), '{"type":"PROJECT"}|\n', 'utf8');
    fs.writeFileSync(path.join(projDir, 'sheet1.esch2'), [
      '{"type":"DOCHEAD","ticket":1}||{"docType":"SCH_PAGE","client":"c1"}|',
      '{"type":"COMPONENT","id":"s1","ticket":1}||{"designator":"U1","name":"AMS1117-3.3"}|',
    ].join('\n'), 'utf8');
    fs.writeFileSync(path.join(projDir, 'board_main.epcb2'), [
      '{"type":"DOCHEAD","ticket":1}||{"docType":"PCB","uuid":"uuid-main","client":"c1"}|',
      '{"type":"COMPONENT","id":"p1","ticket":1}||{"designator":"U1","x":500,"y":500,"layerId":1}|',
      '{"type":"PAD_NET","id":"[\\"PAD_NET\\",\\"p1\\",\\"1\\",\\"pad1a\\"]","ticket":1}||{"padNet":"GND"}|',
      '{"type":"PAD_NET","id":"[\\"PAD_NET\\",\\"p1\\",\\"1\\",\\"pad1b\\"]","ticket":2}||{"padNet":"5V"}|',
      '{"type":"PAD_NET","id":"[\\"PAD_NET\\",\\"p1\\",\\"2\\",\\"pad2\\"]","ticket":1}||{"padNet":"3V3"}|',
      '{"type":"PAD_NET","id":"[\\"PAD_NET\\",\\"p1\\",\\"3\\",\\"pad3\\"]","ticket":1}||{"padNet":"5V"}|',
      '{"type":"VIA","id":"v_bad","ticket":1}||{"net":"GND","x":520,"y":520,"holeDiameter":4,"diameter":8}|',
    ].join('\n'), 'utf8');
    fs.writeFileSync(path.join(projDir, 'board_corrupt.epcb2'), [
      '{"type":"DOCHEAD","ticket":1}||{"docType":"PCB","uuid":"uuid-corrupt","client":"c1"}|',
      '{"type":"COMPONENT","id":"p1","ticket":1}||{"designator":"U1","x":800,"y":800,"layerId":1}|',
      '{"type":"PAD_NET","id":"[\\"PAD_NET\\",\\"p1\\",\\"1\\",\\"pad1\\"]","ticket":1}||{"padNet":"GND"}|',
      '{"type":"VIA","id":"v_keep","ticket":1}||{"net":"GND","x":810,"y":820,"holeDiameter":12,"diameter":24}|',
      '{"type":"VIA","id":"v_keep","ticket":9}||', // Truncated corrupt line!
    ].join('\n'), 'utf8');
    fs.writeFileSync(path.join(projDir, 'netlist.json'), JSON.stringify({
      parts: [{ ref: 'U1', name: 'AMS1117-3.3', footprint: 'SOT-223', lcsc: 'C6186', pins: { 1: 'GND', 2: '3V3', 3: '5V' } }],
      nets: { GND: ['U1.1'], '3V3': ['U1.2'], '5V': ['U1.3'] },
    }, null, 2), 'utf8');

    const extracted = extractFromEprj3(projDir, bundleDir);
    assert.equal(extracted.meta.schema, BUNDLE_SCHEMA);
    assert.equal(extracted.meta.pcbCount, 2);

    // R2-15: board_corrupt MUST degrade to PARTIAL with parseErrorCount === 1
    const corruptMeta = extracted.meta.boards.find((b) => b.uuid === 'uuid-corrupt');
    assert.equal(corruptMeta.status, 'PARTIAL');
    assert.equal(corruptMeta.evidence.boardReady.status, 'PARTIAL');
    assert.equal(corruptMeta.evidence.boardReady.parseErrorCount, 1);

    // R2-P0-04: board_main preserved BOTH physical pads on pin 1 and logged pinNetConflict!
    const mainMeta = extracted.meta.boards.find((b) => b.uuid === 'uuid-main');
    const mainNet = JSON.parse(fs.readFileSync(path.join(bundleDir, mainMeta.dir, 'pcb-netlist.json'), 'utf8'));
    assert.equal(mainNet.anomalies.pinNetConflicts.length, 1);
    assert.equal(mainNet.parts[0].pins['1'].physicalPads.length, 2);

    const audited = runAuditToDir(bundleDir, auditDir, { layers: 2, profile: 'jlc-basic' });
    assert.equal(audited.report.boardReports.length, 2);
    // R2-11: PCB_PIN_NET_CONFLICT emitted as P0 on board_main!
    assert.ok(audited.report.findings.some((f) => f.boardUuid === 'uuid-main' && f.code === 'PCB_PIN_NET_CONFLICT' && f.severity === 'P0'));
    // R2-15: BOARD_NOT_READY BLOCKER emitted on board_corrupt!
    assert.ok(audited.report.findings.some((f) => f.boardUuid === 'uuid-corrupt' && f.code === 'BOARD_NOT_READY' && f.severity === 'BLOCKER'));

    // Marker payload has documentUuid and NO stale tabId, passes validateMarkers()
    const mainMarker = audited.markerFiles.find((m) => m.count > 0);
    assert.ok(mainMarker);
    const payload = JSON.parse(fs.readFileSync(mainMarker.shapePath, 'utf8'));
    assert.equal(payload.schema, 'lceda-markers/1');
    assert.equal(payload.target.documentUuid, 'uuid-main');
    assert.equal('tabId' in payload.target, false);
    assert.doesNotThrow(() => validateMarkers(payload));

    // Stale marker cleanup when reusing same auditDir with --scope sch-only (R2 P2)
    const markersBefore = fs.readdirSync(path.join(auditDir, 'markers')).filter((f) => f.endsWith('.json'));
    assert.ok(markersBefore.length >= 2);
    fs.writeFileSync(path.join(auditDir,'markers','keep.json'),JSON.stringify({...payload,runId:'other'}));
    runAuditToDir(bundleDir, auditDir, { scope: 'sch-only' });
    const markersAfter = fs.readdirSync(path.join(auditDir, 'markers')).filter((f) => f.endsWith('.json'));
    assert.deepEqual(markersAfter,['keep.json']);

    // Invalid profile / scope must fail loudly
    assert.throws(() => runAuditToDir(bundleDir, auditDir, { profile: 'unknown-fab' }), (e) => e.code === 'INVALID_PROFILE');
    assert.throws(() => runAuditToDir(bundleDir, auditDir, { scope: 'invalid-scope' }), (e) => e.code === 'INVALID_SCOPE');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('clean dual-IC board with pad-level decoupling produces zero BLOCKER/P0/P1 false positives & no top-level static online-edit import', () => {
  const clean = {
    meta: {
      schema: BUNDLE_SCHEMA,
      runId: 'run-clean-1',
      projectName: 'CleanDualIC',
      projectUuid: 'proj-clean',
      source: 'online-cli',
      totalSchematicPages: 1,
      loadedSchematicPages: 1,
      pcbCount: 1,
      evidence: { schPages: { status: 'COMPLETE' }, schNetlist: { status: 'COMPLETE' }, schDrc: { status: 'COMPLETE' } },
    },
    schDrc: { ok: true, data: [] },
    schNetlist: {
      parts: [
        { ref: 'U1', name: 'STM32F103', device: 'STM32F103C8T6', lcsc: 'C8734', pins: { 1: { net: '3V3' }, 2: { net: 'GND' }, 3: { net: 'I2C_SDA' }, 4: { net: 'I2C_SCL' } } },
        { ref: 'U2', name: 'BMP280', device: 'BMP280', lcsc: 'C83291', pins: { 1: { net: '3V3' }, 2: { net: 'GND' }, 3: { net: 'I2C_SDA' }, 4: { net: 'I2C_SCL' } } },
        { ref: 'C1', name: '100nF', lcsc: 'C1525', pins: { 1: { net: '3V3' }, 2: { net: 'GND' } } },
        { ref: 'C2', name: '100nF', lcsc: 'C1525', pins: { 1: { net: '3V3' }, 2: { net: 'GND' } } },
        { ref: 'R1', name: '4.7k', lcsc: 'C25900', pins: { 1: { net: '3V3' }, 2: { net: 'I2C_SDA' } } },
        { ref: 'R2', name: '4.7k', lcsc: 'C25900', pins: { 1: { net: '3V3' }, 2: { net: 'I2C_SCL' } } },
      ],
      nets: {
        '3V3': ['C1.1', 'C2.1', 'R1.1', 'R2.1', 'U1.1', 'U2.1'],
        GND: ['C1.2', 'C2.2', 'U1.2', 'U2.2'],
        I2C_SDA: ['R1.2', 'U1.3', 'U2.3'],
        I2C_SCL: ['R2.2', 'U1.4', 'U2.4'],
      },
      anomalies: { duplicateRefdes: [], pinNetConflicts: [] },
    },
    boards: [{
      boardMeta: { boardKey: '01-main', name: 'Main', uuid: 'pcb-clean', status: 'COMPLETE', evidence: { boardReady: { status: 'COMPLETE' }, pcbNetlist: { status: 'COMPLETE' }, pcbDrc:{status:'COMPLETE'}, ratlines:{status:'COMPLETE'} } },
      pcbNetlist: {
        data: {
          parts: [
            { ref: 'U1', pins: { 1: { net: '3V3' }, 2: { net: 'GND' }, 3: { net: 'I2C_SDA' }, 4: { net: 'I2C_SCL' } } },
            { ref: 'U2', pins: { 1: { net: '3V3' }, 2: { net: 'GND' }, 3: { net: 'I2C_SDA' }, 4: { net: 'I2C_SCL' } } },
            { ref: 'C1', pins: { 1: { net: '3V3' }, 2: { net: 'GND' } } },
            { ref: 'C2', pins: { 1: { net: '3V3' }, 2: { net: 'GND' } } },
            { ref: 'R1', pins: { 1: { net: '3V3' }, 2: { net: 'I2C_SDA' } } },
            { ref: 'R2', pins: { 1: { net: '3V3' }, 2: { net: 'I2C_SCL' } } },
          ],
        },
      },
      pcbDrc: { data: { status: 'COMPLETE', state: 'passed', totalCount: 0, failedItems: 0, violations: [] } },
      ratlines: { data: { status: 'COMPLETE', items: [], total: 0, hasMore: false, truncated: false, error: null } },
      stackup: { data: { stackup: { layers: [{ layerId: 1, kind: 'copper' }, { layerId: 2, kind: 'copper' }] } } },
      rules: { data: { differentialPairs: [] } },
      pcbGeometry: {
        data: {
          components: [{ designator: 'U1', x: 1000, y: 1000 }, { designator: 'U2', x: 2000, y: 1000 }],
          componentPads: [
            { designator: 'U1', padNumber: '1', net: '3V3', x: 1000, y: 1000 },
            { designator: 'C1', padNumber: '1', net: '3V3', x: 1080, y: 1000 },
            { designator: 'U2', padNumber: '1', net: '3V3', x: 2000, y: 1000 },
            { designator: 'C2', padNumber: '1', net: '3V3', x: 2090, y: 1000 },
          ],
          tracks: [{ net: '3V3', layer: 1, x1: 1000, y1: 1000, x2: 2000, y2: 1000, width: 20 }],
          arcs: [],
          vias: [{ id: 'v1', net: 'GND', x: 1050, y: 1050, holeDiameter: 12, diameter: 24 }],
          netLengths: {},
        },
      },
    }],
  };

  const report = auditBundle(clean, { scope: 'full', profile: 'jlc-basic' });
  assert.equal(report.counts.BLOCKER, 0, JSON.stringify(report.findings));
  assert.equal(report.counts.P0, 0, JSON.stringify(report.findings));
  assert.equal(report.counts.P1, 0, JSON.stringify(report.findings));
  assert.equal(report.mechanicalVerdict, 'CONDITIONAL_PENDING_STAGE2_STAGE3');

  for (const breakEvidence of [
    b=>delete b.pcbDrc.data.totalCount,
    b=>delete b.boardMeta.evidence.ratlines,
    b=>b.pcbGeometry.data.components=[],
    b=>b.boardSchNetlist={data:{parts:[]},exists:true},
  ]) {
    const bad=structuredClone(clean);
    breakEvidence(bad.boards[0]);
    assert.equal(auditBundle(bad,{scope:'full'}).mechanicalVerdict,'BLOCKED',String(breakEvidence));
  }
  // Ensure offline extract-bundle.mjs has NO static top-level import of lceda-ctl.mjs
  const src = fs.readFileSync(path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '../scripts/extract-bundle.mjs'), 'utf8');
  assert.doesNotMatch(src, /^import\b[^;]*?from\s+['"][^'"]*lceda-ctl\.mjs['"]/m);
});

test('normally closed contact and BOM flags do not prove DNP',async()=>{
  const {isDnpPart}=await import('../scripts/audit-bundle.mjs');
  assert.equal(isDnpPart({ref:'SW1',name:'NC contact'}),false);
  assert.equal(isDnpPart({ref:'U1',addIntoBom:false}),false);
});
