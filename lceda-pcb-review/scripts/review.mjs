#!/usr/bin/env node
/**
 * review.mjs — Unified orchestration CLI for lceda-pcb-review.
 *
 * Subcommands:
 *   run             Orchestrate extract/import -> audit-bundle -> audit-smt -> design-review
 *   init-spec       Generate a starter spec.json scaffold from a review bundle
 *   init-smt-rules  Generate a starter audit-smt rules.json scaffold (never auto-approves)
 *   demo            Generate a 100% synthetic, privacy-free DemoPowerMcu bundle + full HTML report
 *
 * Zero external dependencies. Never downgrades BLOCKED/CONFLICT verdicts to passing.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { EXPECTED_BUNDLE_SCHEMA, isKeyIcPart, isTestPointRef, loadBundleFromDir } from './audit-bundle.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS = {
  extract: path.join(SCRIPT_DIR, 'extract-bundle.mjs'),
  importEpro2: path.join(SCRIPT_DIR, 'import-epro2.py'),
  enet: path.join(SCRIPT_DIR, 'enet-review.mjs'),
  auditBundle: path.join(SCRIPT_DIR, 'audit-bundle.mjs'),
  auditSmt: path.join(SCRIPT_DIR, 'audit-smt.mjs'),
  designReview: path.join(SCRIPT_DIR, 'design-review.mjs'),
};

function fail(code, message) {
  const err = new Error(message);
  err.code = code;
  throw err;
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
}

function writeJsonExclusive(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(obj, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
}

function assertFreshOrEmptyDir(dirPath) {
  const abs = path.resolve(dirPath);
  if (fs.existsSync(abs)) {
    const stat = fs.statSync(abs);
    if (!stat.isDirectory()) fail('OUT_NOT_DIRECTORY', `Output path is not a directory: ${abs}`);
    if (fs.readdirSync(abs).length > 0) {
      fail('NON_EMPTY_OUT_DIR', `Output directory must be missing or empty: ${abs}`);
    }
  } else {
    fs.mkdirSync(abs, { recursive: true });
  }
  return abs;
}

function runNode(scriptPath, args) {
  const res = spawnSync(process.execPath, [scriptPath, ...args], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  return {
    status: res.status ?? (res.error ? 2 : 1),
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    error: res.error || null,
  };
}

function runPython(scriptPath, args) {
  const candidates = process.platform === 'win32' ? ['python', 'py', 'python3'] : ['python3', 'python'];
  let last = null;
  for (const cmd of candidates) {
    const res = spawnSync(cmd, [scriptPath, ...args], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
    });
    if (res.error && res.error.code === 'ENOENT') {
      last = res;
      continue;
    }
    return {
      status: res.status ?? (res.error ? 2 : 1),
      stdout: res.stdout || '',
      stderr: res.stderr || '',
      error: res.error || null,
      cmd,
    };
  }
  fail('PYTHON_NOT_FOUND', `Python interpreter not found (${candidates.join(', ')}): ${last?.error?.message || ''}`);
}

function resolveTargetBoard(bundle, selector) {
  const boards = Array.isArray(bundle.boards) ? bundle.boards : [];
  if (boards.length === 0) fail('NO_BOARDS', 'Bundle contains no PCB boards');
  if (!selector) return boards[0];
  const sel = String(selector);
  const found = boards.find((b) => {
    const bm = b.boardMeta || {};
    return bm.uuid === sel || bm.name === sel || bm.boardKey === sel;
  });
  if (!found) fail('BOARD_NOT_FOUND', `Board "${sel}" not found in bundle`);
  return found;
}

export function buildSpecScaffold(bundle, board) {
  const bm = board.boardMeta || {};
  const pcbParts = board.pcbNetlist?.data?.parts || [];
  const schParts = (board.boardSchNetlist?.exists && board.boardSchNetlist.data?.parts)
    ? board.boardSchNetlist.data.parts
    : (bundle.schNetlist?.parts || []);
  const schByRef = new Map(schParts.map((p) => [p.ref, p]));
  const compByRef = new Map((board.pcbGeometry?.data?.components || []).map((c) => [c.designator, c]));

  const devices = {};
  const mounts = [];
  for (const p of pcbParts) {
    const sp = schByRef.get(p.ref);
    const merged = { ...p, ...(sp || {}), pins: { ...(p.pins || {}), ...(sp?.pins || {}) } };
    if (/^(J|P|USB|CN|CON)\d*/i.test(p.ref)) mounts.push(p.ref);
    if (!isKeyIcPart(merged)) continue;
    const pinSkeleton = {};
    const pinKeys = Object.keys(merged.pins || {}).sort((a, b) => {
      const na = Number(a);
      const nb = Number(b);
      if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
      return String(a).localeCompare(String(b));
    });
    for (const k of pinKeys) pinSkeleton[k] = '';
    const comp = compByRef.get(p.ref);
    devices[p.ref] = {
      mpn: merged.mpn || comp?.manufacturerId || merged.device || merged.name || '',
      source: '',
      datasheet: pinSkeleton,
    };
  }

  const powerNets = Object.keys(board.pcbNetlist?.data?.nets || {})
    .filter((n) => /^(V(?:CC|DD|IN|OUT|BAT|BUS|REF)|[+-]?\d+(?:\.\d+)?V\d*)/i.test(n));

  return {
    _instructions: [
      '请对照原厂 Datasheet 逐项补全 source、mpn 和各引脚名称。严禁凭经验猜测或用网名反推电压。',
      'Fill in exact mpn, datasheet source, and pin names from manufacturer PDFs. Do not guess values.',
    ],
    _board: {
      boardKey: bm.boardKey || null,
      name: bm.name || null,
      uuid: bm.uuid || null,
      detectedPowerNets: powerNets,
    },
    devices,
    requirements: [],
    pinRules: [],
    rails: [],
    limits: [],
    loads: [],
    mos: [],
    modes: [],
    signals: [],
    pairs: [],
    loops: [],
    zones: [],
    clearances: [],
    bodies: [],
    mounts: [...new Set(mounts)],
  };
}

export function buildSmtRulesScaffold(bundle, board) {
  const bm = board.boardMeta || {};
  const pcbParts = board.pcbNetlist?.data?.parts || [];
  const schParts = (board.boardSchNetlist?.exists && board.boardSchNetlist.data?.parts)
    ? board.boardSchNetlist.data.parts
    : (bundle.schNetlist?.parts || []);
  const schByRef = new Map(schParts.map((p) => [p.ref, p]));
  const comps = board.pcbGeometry?.data?.components || [];

  const refs = new Set([
    ...pcbParts.map((p) => p.ref),
    ...comps.map((c) => c.designator),
  ].filter(Boolean));

  const excludeCandidates = [];
  const calibration = {};
  for (const ref of [...refs].sort()) {
    const sp = schByRef.get(ref);
    const cp = comps.find((c) => c.designator === ref);
    const upper = String(ref).toUpperCase();
    if (isTestPointRef(upper)) {
      excludeCandidates.push({ ref: upper, suggestedReason: 'MECHANICAL_OR_TESTPOINT (verify manually)' });
      continue;
    }
    if (sp?.addIntoBom === false || cp?.addIntoBom === false) {
      excludeCandidates.push({ ref: upper, suggestedReason: 'addIntoBom=false (NOT auto-treated as DNP; verify assembly list)' });
    }
    calibration[upper] = {
      dxMm: 0,
      dyMm: 0,
      sign: 1,
      zeroDeg: 0,
      source: '',
    };
  }

  return {
    _instructions: [
      'exclude 默认留空；仅在核对装配清单后手动填入 DNP / HAND / MECHANICAL。',
      'calibration.source 留空时 audit-smt.mjs 会严格保持 UNVERIFIED 阻塞，禁止用实测差倒填。',
    ],
    _board: {
      boardKey: bm.boardKey || null,
      name: bm.name || null,
      uuid: bm.uuid || null,
    },
    _candidates: excludeCandidates,
    mmTol: 0.01,
    degTol: 0.1,
    exclude: {},
    calibration,
  };
}

export function cmdInitSpec(values) {
  if (!values.bundle || !values.out) fail('INVALID_ARGS', 'Usage: review.mjs init-spec --bundle <bundleDir> [--board <id>] --out <spec.json>');
  const bundle = loadBundleFromDir(values.bundle);
  const board = resolveTargetBoard(bundle, values.board);
  const scaffold = buildSpecScaffold(bundle, board);
  const outPath = path.resolve(values.out);
  writeJsonExclusive(outPath, scaffold);
  return { ok: true, outPath, boardKey: board.boardMeta?.boardKey || null, deviceCount: Object.keys(scaffold.devices).length };
}

export function cmdInitSmtRules(values) {
  if (!values.bundle || !values.out) fail('INVALID_ARGS', 'Usage: review.mjs init-smt-rules --bundle <bundleDir> [--board <id>] --out <rules.json>');
  const bundle = loadBundleFromDir(values.bundle);
  const board = resolveTargetBoard(bundle, values.board);
  const scaffold = buildSmtRulesScaffold(bundle, board);
  const outPath = path.resolve(values.out);
  writeJsonExclusive(outPath, scaffold);
  return {
    ok: true,
    outPath,
    boardKey: board.boardMeta?.boardKey || null,
    calibrationEntries: Object.keys(scaffold.calibration).length,
    excludeCandidates: scaffold._candidates.length,
  };
}

export function cmdRun(values) {
  if (!values.out) fail('INVALID_ARGS', 'Missing required --out <freshDir>');
  const sources = ['session', 'eprj3', 'epro2', 'enet', 'bundle'].filter((k) => Boolean(values[k]));
  if (sources.length !== 1) {
    fail('INVALID_ARGS', 'Provide exactly one input flag: --session | --eprj3 | --epro2 | --enet | --bundle');
  }
  if ((values.bom && !values.cpl) || (!values.bom && values.cpl)) {
    fail('INVALID_ARGS', 'Provide both --bom and --cpl together for SMT checks');
  }

  const outDir = assertFreshOrEmptyDir(values.out);
  const sourceKind = sources[0];

  if (sourceKind === 'enet') {
    const enetOut = path.join(outDir, 'enet-review.json');
    const enetRes = runNode(SCRIPTS.enet, [path.resolve(values.enet), enetOut]);
    if (!fs.existsSync(enetOut)) {
      fail('ENET_REVIEW_FAILED', enetRes.stderr || enetRes.stdout || 'enet-review.mjs failed');
    }
    const enetReport = readJson(enetOut);
    const summary = {
      schema: 'lceda-review-run/1',
      mode: 'enet',
      overallStatus: enetReport.status || 'MANUAL_REVIEW',
      scope: enetReport.scope || 'SCH_ONLY',
      refs: enetReport.refs ?? 0,
      nets: enetReport.nets ?? 0,
      observations: Array.isArray(enetReport.rows) ? enetReport.rows.length : 0,
      artifacts: { enetReview: enetOut },
    };
    const summaryPath = path.join(outDir, 'summary.json');
    fs.writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
    return { exitCode: enetRes.status === 0 ? 0 : 1, summary };
  }

  let bundleDir;
  if (sourceKind === 'bundle') {
    bundleDir = path.resolve(values.bundle);
  } else {
    bundleDir = path.join(outDir, 'bundle');
    if (sourceKind === 'session') {
      const args = ['--session', values.session, '--out', bundleDir];
      if (values['no-screenshots']) args.push('--no-screenshots');
      const r = runNode(SCRIPTS.extract, args);
      if (r.status !== 0) fail('EXTRACT_FAILED', r.stderr || r.stdout || 'Online extraction failed');
    } else if (sourceKind === 'eprj3') {
      const r = runNode(SCRIPTS.extract, ['--eprj3', path.resolve(values.eprj3), '--out', bundleDir]);
      if (r.status !== 0) fail('EXTRACT_FAILED', r.stderr || r.stdout || 'Offline .eprj3 extraction failed');
    } else if (sourceKind === 'epro2') {
      const r = runPython(SCRIPTS.importEpro2, [path.resolve(values.epro2), '--out', bundleDir]);
      if (r.status !== 0) fail('IMPORT_EPRO2_FAILED', r.stderr || r.stdout || 'import-epro2.py failed');
    }
  }

  const auditDir = path.join(outDir, 'audit');
  const auditArgs = ['--bundle', bundleDir, '--out', auditDir];
  if (values.scope) auditArgs.push('--scope', values.scope);
  if (values.layers) auditArgs.push('--layers', values.layers);
  if (values.profile) auditArgs.push('--profile', values.profile);
  if (values.board) auditArgs.push('--board', values.board);

  const auditRes = runNode(SCRIPTS.auditBundle, auditArgs);
  const mechanicalPath = path.join(auditDir, 'mechanical-audit.json');
  if (auditRes.status !== 0 || !fs.existsSync(mechanicalPath)) {
    fail('AUDIT_BUNDLE_FAILED', auditRes.stderr || auditRes.stdout || 'audit-bundle.mjs failed');
  }
  const mechanical = readJson(mechanicalPath);
  const meta = readJson(path.join(bundleDir, 'meta.json'));
  const rootSchPath = path.join(bundleDir, 'sch-netlist.json');
  const hasRootSch = fs.existsSync(rootSchPath);

  const auditedKeys = new Set((mechanical.boardReports || []).map((b) => b.boardKey));
  const targetBoards = (meta.boards || []).filter((b) => auditedKeys.has(b.boardKey));

  const smtResults = [];
  if (values.bom && values.cpl) {
    const smtDir = path.join(outDir, 'smt');
    fs.mkdirSync(smtDir, { recursive: true });
    for (const bMeta of targetBoards) {
      const boardDir = path.join(bundleDir, bMeta.dir || path.join('boards', bMeta.boardKey));
      const boardSchPath = path.join(boardDir, 'sch-netlist.json');
      const args = ['--board', boardDir, '--bom', path.resolve(values.bom), '--cpl', path.resolve(values.cpl)];
      if (fs.existsSync(boardSchPath)) {
        args.push('--sch', boardSchPath);
      } else if (hasRootSch && (meta.boards || []).length === 1) {
        args.push('--sch', rootSchPath);
      }
      if (values['smt-rules']) args.push('--rules', path.resolve(values['smt-rules']));
      if (values['smt-library']) args.push('--library', path.resolve(values['smt-library']));
      const r = runNode(SCRIPTS.auditSmt, args);
      const reportPath = path.join(smtDir, `${bMeta.boardKey}-smt-audit.json`);
      fs.writeFileSync(reportPath, r.stdout || JSON.stringify({ status: 'BLOCKED', error: r.stderr }), 'utf8');
      let parsed = { status: 'BLOCKED' };
      try { parsed = JSON.parse(r.stdout); } catch (_) {}
      smtResults.push({
        boardKey: bMeta.boardKey,
        status: parsed.status || 'BLOCKED',
        exitCode: r.status,
        issueCount: Array.isArray(parsed.issues) ? parsed.issues.length : null,
        reportPath,
      });
    }
  }

  const interactiveReports = [];
  for (const bMeta of targetBoards) {
    const boardDir = path.join(bundleDir, bMeta.dir || path.join('boards', bMeta.boardKey));
    const pcbNetPath = path.join(boardDir, 'pcb-netlist.json');
    const pcbGeomPath = path.join(boardDir, 'pcb-geometry.json');
    const boardMetaPath = path.join(boardDir, 'board-meta.json');
    if (!fs.existsSync(pcbNetPath) || !fs.existsSync(pcbGeomPath) || !fs.existsSync(boardMetaPath)) {
      interactiveReports.push({ boardKey: bMeta.boardKey, status: 'SKIPPED', reason: 'Missing PCB netlist, geometry, or board-meta.json' });
      continue;
    }
    const pcbNet = readJson(pcbNetPath);
    const boardMeta = readJson(boardMetaPath);
    if (!Array.isArray(pcbNet.parts) || pcbNet.parts.length === 0 || !boardMeta.uuid) {
      interactiveReports.push({ boardKey: bMeta.boardKey, status: 'SKIPPED', reason: 'Empty PCB netlist or missing board UUID' });
      continue;
    }
    const boardOut = path.join(outDir, 'report', bMeta.boardKey);
    const boardSchPath = path.join(boardDir, 'sch-netlist.json');
    const args = ['--board', boardDir, '--mechanical', mechanicalPath, '--out', boardOut];
    if (fs.existsSync(boardSchPath)) args.push('--sch', boardSchPath);
    else if (hasRootSch) args.push('--sch', rootSchPath);
    if (values.spec) args.push('--spec', path.resolve(values.spec));
    if (values.evidence) args.push('--evidence', path.resolve(values.evidence));
    if (values.pdf) args.push('--pdf', path.resolve(values.pdf));
    if (values.solver) args.push('--solver', path.resolve(values.solver));
    if (values.previous) args.push('--previous', path.resolve(values.previous));

    const r = runNode(SCRIPTS.designReview, args);
    if (r.status !== 0) {
      interactiveReports.push({
        boardKey: bMeta.boardKey,
        status: 'FAILED',
        error: (r.stderr || r.stdout || 'design-review.mjs failed').trim(),
      });
      continue;
    }
    interactiveReports.push({
      boardKey: bMeta.boardKey,
      status: 'GENERATED',
      htmlPath: path.join(boardOut, 'index.html'),
      jsonPath: path.join(boardOut, 'review.json'),
      impedancePath: path.join(boardOut, 'impedance.json'),
    });
  }

  const smtBlocked = smtResults.some((s) => s.status !== 'FILES_ALIGNED' || s.exitCode !== 0);
  const reportFailed = interactiveReports.some((r) => r.status === 'FAILED');
  const blocked = mechanical.mechanicalVerdict === 'BLOCKED' || smtBlocked || reportFailed;
  const overallStatus = blocked ? 'BLOCKED' : mechanical.mechanicalVerdict;

  const summary = {
    schema: 'lceda-review-run/1',
    mode: sourceKind,
    overallStatus,
    mechanicalVerdict: mechanical.mechanicalVerdict,
    counts: mechanical.counts,
    artifacts: {
      bundleDir,
      auditDir,
      mechanicalAuditJson: mechanicalPath,
      mechanicalAuditMd: path.join(auditDir, 'mechanical-audit.md'),
      pinMatrixSkeleton: path.join(auditDir, 'datasheet-pin-matrix-skeleton.md'),
      smtResults,
      interactiveReports,
    },
  };
  const summaryPath = path.join(outDir, 'summary.json');
  fs.writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  return { exitCode: blocked ? 1 : 0, summary };
}

function buildSyntheticDemoBundle(bundleDir) {
  const runId = 'demo-run-0001-synthetic';
  const boardKey = '01-DemoBoard';
  const boardDir = path.join(bundleDir, 'boards', boardKey);
  fs.mkdirSync(boardDir, { recursive: true });

  const parts = [
    {
      ref: 'U1', name: 'MCU_DEMO_32', device: 'MCU_DEMO_32', mpn: 'MCU-DEMO-32', footprint: 'QFN-24', lcsc: 'C100001',
      addIntoBom: true, addIntoPcb: true,
      pins: {
        1: { net: '3V3', name: 'VDD', noConnected: false },
        2: { net: 'GND', name: 'VSS', noConnected: false },
        3: { net: 'I2C_SDA', name: 'SDA', noConnected: false },
        4: { net: 'I2C_SCL', name: 'SCL', noConnected: false },
        5: { net: 'LED_CTRL', name: 'PA1', noConnected: false },
        6: { net: 'USB_DP', name: 'DP', noConnected: false },
        7: { net: 'USB_DM', name: 'DM', noConnected: false },
        8: { net: '', name: 'RSV', noConnected: true },
      },
    },
    {
      ref: 'U2', name: 'LDO_DEMO_3V3', device: 'LDO_DEMO_3V3', mpn: 'LDO-DEMO-33', footprint: 'SOT-23-5', lcsc: 'C100002',
      addIntoBom: true, addIntoPcb: true,
      pins: {
        1: { net: '5V_USB', name: 'VIN', noConnected: false },
        2: { net: 'GND', name: 'GND', noConnected: false },
        3: { net: '5V_USB', name: 'EN', noConnected: false },
        4: { net: '3V3', name: 'VOUT', noConnected: false },
      },
    },
    {
      ref: 'J1', name: 'USB-C-16P', device: 'TYPE-C-16P', mpn: 'USBC-DEMO-16P', footprint: 'USB-C-16P', lcsc: 'C100003',
      addIntoBom: true, addIntoPcb: true,
      pins: {
        A4: { net: '5V_USB', name: 'VBUS', noConnected: false },
        A5: { net: 'CC1', name: 'CC1', noConnected: false },
        B5: { net: 'CC2', name: 'CC2', noConnected: false },
        A6: { net: 'USB_DP', name: 'DP1', noConnected: false },
        A7: { net: 'USB_DM', name: 'DN1', noConnected: false },
        A12: { net: 'GND', name: 'GND', noConnected: false },
      },
    },
    { ref: 'C1', name: '100nF', mpn: 'CAP-100N', footprint: 'C0402', lcsc: 'C100010', addIntoBom: true, addIntoPcb: true, pins: { 1: { net: '3V3', name: '1' }, 2: { net: 'GND', name: '2' } } },
    { ref: 'C2', name: '10uF', mpn: 'CAP-10U', footprint: 'C0603', lcsc: 'C100011', addIntoBom: true, addIntoPcb: true, pins: { 1: { net: '5V_USB', name: '1' }, 2: { net: 'GND', name: '2' } } },
    { ref: 'R1', name: '4.7k', mpn: 'RES-4K7', footprint: 'R0402', lcsc: 'C100020', addIntoBom: true, addIntoPcb: true, pins: { 1: { net: '3V3', name: '1' }, 2: { net: 'I2C_SDA', name: '2' } } },
    { ref: 'R2', name: '4.7k', mpn: 'RES-4K7', footprint: 'R0402', lcsc: 'C100020', addIntoBom: true, addIntoPcb: true, pins: { 1: { net: '3V3', name: '1' }, 2: { net: 'I2C_SCL', name: '2' } } },
    { ref: 'R3', name: '5.1k', mpn: 'RES-5K1', footprint: 'R0402', lcsc: 'C100021', addIntoBom: true, addIntoPcb: true, pins: { 1: { net: 'CC1', name: '1' }, 2: { net: 'GND', name: '2' } } },
    { ref: 'R4', name: '5.1k', mpn: 'RES-5K1', footprint: 'R0402', lcsc: 'C100021', addIntoBom: true, addIntoPcb: true, pins: { 1: { net: 'CC2', name: '1' }, 2: { net: 'GND', name: '2' } } },
    { ref: 'R5', name: '330R', mpn: 'RES-330R', footprint: 'R0402', lcsc: 'C100022', addIntoBom: true, addIntoPcb: true, pins: { 1: { net: 'LED_CTRL', name: '1' }, 2: { net: 'LED_A', name: '2' } } },
    { ref: 'LED1', name: 'LED_GREEN', mpn: 'LED-DEMO-G', footprint: 'LED0603', lcsc: 'C100030', addIntoBom: true, addIntoPcb: true, pins: { 1: { net: 'LED_A', name: 'A' }, 2: { net: 'GND', name: 'K' } } },
  ];

  const netsMap = new Map();
  for (const p of parts) {
    for (const [pin, info] of Object.entries(p.pins)) {
      if (!info.net) continue;
      if (!netsMap.has(info.net)) netsMap.set(info.net, []);
      netsMap.get(info.net).push(`${p.ref}.${pin}`);
    }
  }
  const nets = Object.fromEntries([...netsMap.keys()].sort().map((k) => [k, netsMap.get(k).sort()]));
  const netlist = {
    projectId: 'synthetic-demo-proj',
    parts,
    nets,
    anomalies: { duplicateRefdes: [], pinNetConflicts: [] },
    stats: { parts: parts.length, nets: Object.keys(nets).length, duplicateRefdesCount: 0, pinNetConflictCount: 0 },
  };

  const components = [
    { id: 'c_j1', designator: 'J1', name: 'USB-C-16P', layer: 1, x: 200, y: 500, rotation: 0, supplierId: 'C100003', manufacturerId: 'USBC-DEMO-16P', addIntoBom: true },
    { id: 'c_u2', designator: 'U2', name: 'LDO_DEMO_3V3', layer: 1, x: 750, y: 500, rotation: 0, supplierId: 'C100002', manufacturerId: 'LDO-DEMO-33', addIntoBom: true },
    { id: 'c_u1', designator: 'U1', name: 'MCU_DEMO_32', layer: 1, x: 1450, y: 500, rotation: 0, supplierId: 'C100001', manufacturerId: 'MCU-DEMO-32', addIntoBom: true },
    { id: 'c_c1', designator: 'C1', name: '100nF', layer: 1, x: 1920, y: 780, rotation: 0, supplierId: 'C100010', manufacturerId: 'CAP-100N', addIntoBom: true }, // Intentionally far from U1.1
    { id: 'c_c2', designator: 'C2', name: '10uF', layer: 1, x: 640, y: 650, rotation: 0, supplierId: 'C100011', manufacturerId: 'CAP-10U', addIntoBom: true },
    { id: 'c_r1', designator: 'R1', name: '4.7k', layer: 1, x: 1450, y: 820, rotation: 0, supplierId: 'C100020', manufacturerId: 'RES-4K7', addIntoBom: true },
    { id: 'c_r2', designator: 'R2', name: '4.7k', layer: 1, x: 1620, y: 820, rotation: 0, supplierId: 'C100020', manufacturerId: 'RES-4K7', addIntoBom: true },
    { id: 'c_r3', designator: 'R3', name: '5.1k', layer: 1, x: 420, y: 310, rotation: 0, supplierId: 'C100021', manufacturerId: 'RES-5K1', addIntoBom: true },
    { id: 'c_r4', designator: 'R4', name: '5.1k', layer: 1, x: 420, y: 700, rotation: 0, supplierId: 'C100021', manufacturerId: 'RES-5K1', addIntoBom: true },
    { id: 'c_r5', designator: 'R5', name: '330R', layer: 1, x: 1850, y: 360, rotation: 0, supplierId: 'C100022', manufacturerId: 'RES-330R', addIntoBom: true },
    { id: 'c_led1', designator: 'LED1', name: 'LED_GREEN', layer: 1, x: 2050, y: 360, rotation: 0, supplierId: 'C100030', manufacturerId: 'LED-DEMO-G', addIntoBom: true },
  ];

  const componentPads = [
    { designator: 'J1', padNumber: 'A4', net: '5V_USB', layer: 1, x: 260, y: 580 },
    { designator: 'J1', padNumber: 'A5', net: 'CC1', layer: 1, x: 260, y: 420 },
    { designator: 'J1', padNumber: 'B5', net: 'CC2', layer: 1, x: 260, y: 620 },
    { designator: 'J1', padNumber: 'A6', net: 'USB_DP', layer: 1, x: 260, y: 520 },
    { designator: 'J1', padNumber: 'A7', net: 'USB_DM', layer: 1, x: 260, y: 480 },
    { designator: 'J1', padNumber: 'A12', net: 'GND', layer: 1, x: 260, y: 350 },
    { designator: 'U2', padNumber: '1', net: '5V_USB', layer: 1, x: 700, y: 560 },
    { designator: 'U2', padNumber: '2', net: 'GND', layer: 1, x: 700, y: 440 },
    { designator: 'U2', padNumber: '3', net: '5V_USB', layer: 1, x: 750, y: 560 },
    { designator: 'U2', padNumber: '4', net: '3V3', layer: 1, x: 800, y: 500 },
    { designator: 'U1', padNumber: '1', net: '3V3', layer: 1, x: 1360, y: 580 },
    { designator: 'U1', padNumber: '2', net: 'GND', layer: 1, x: 1360, y: 420 },
    { designator: 'U1', padNumber: '3', net: 'I2C_SDA', layer: 1, x: 1450, y: 620 },
    { designator: 'U1', padNumber: '4', net: 'I2C_SCL', layer: 1, x: 1520, y: 620 },
    { designator: 'U1', padNumber: '5', net: 'LED_CTRL', layer: 1, x: 1560, y: 440 },
    { designator: 'U1', padNumber: '6', net: 'USB_DP', layer: 1, x: 1360, y: 520 },
    { designator: 'U1', padNumber: '7', net: 'USB_DM', layer: 1, x: 1360, y: 480 },
    { designator: 'U1', padNumber: '8', net: '', layer: 1, x: 1560, y: 560 },
    { designator: 'C1', padNumber: '1', net: '3V3', layer: 1, x: 1920, y: 780 },
    { designator: 'C1', padNumber: '2', net: 'GND', layer: 1, x: 1980, y: 780 },
    { designator: 'C2', padNumber: '1', net: '5V_USB', layer: 1, x: 640, y: 620 },
    { designator: 'C2', padNumber: '2', net: 'GND', layer: 1, x: 640, y: 690 },
    { designator: 'R1', padNumber: '1', net: '3V3', layer: 1, x: 1450, y: 850 },
    { designator: 'R1', padNumber: '2', net: 'I2C_SDA', layer: 1, x: 1450, y: 780 },
    { designator: 'R2', padNumber: '1', net: '3V3', layer: 1, x: 1620, y: 850 },
    { designator: 'R2', padNumber: '2', net: 'I2C_SCL', layer: 1, x: 1620, y: 780 },
    { designator: 'R3', padNumber: '1', net: 'CC1', layer: 1, x: 380, y: 310 },
    { designator: 'R3', padNumber: '2', net: 'GND', layer: 1, x: 460, y: 310 },
    { designator: 'R4', padNumber: '1', net: 'CC2', layer: 1, x: 380, y: 700 },
    { designator: 'R4', padNumber: '2', net: 'GND', layer: 1, x: 460, y: 700 },
    { designator: 'R5', padNumber: '1', net: 'LED_CTRL', layer: 1, x: 1810, y: 360 },
    { designator: 'R5', padNumber: '2', net: 'LED_A', layer: 1, x: 1890, y: 360 },
    { designator: 'LED1', padNumber: '1', net: 'LED_A', layer: 1, x: 2010, y: 360 },
    { designator: 'LED1', padNumber: '2', net: 'GND', layer: 1, x: 2090, y: 360 },
  ];

  const tracks = [
    { net: '5V_USB', layer: 1, x1: 260, y1: 580, x2: 700, y2: 560, width: 20 },
    { net: '3V3', layer: 1, x1: 800, y1: 500, x2: 1360, y2: 580, width: 16 },
    { net: '3V3', layer: 1, x1: 1360, y1: 580, x2: 1920, y2: 780, width: 12 },
    { net: 'USB_DP', layer: 1, x1: 260, y1: 520, x2: 1360, y2: 520, width: 8 },
    { net: 'USB_DM', layer: 1, x1: 260, y1: 480, x2: 1360, y2: 480, width: 8 },
    { net: 'I2C_SDA', layer: 1, x1: 1450, y1: 620, x2: 1450, y2: 780, width: 8 },
    { net: 'I2C_SCL', layer: 1, x1: 1520, y1: 620, x2: 1620, y2: 780, width: 8 },
    { net: 'CC1', layer: 1, x1: 260, y1: 420, x2: 380, y2: 310, width: 8 },
    { net: 'CC2', layer: 1, x1: 260, y1: 620, x2: 380, y2: 700, width: 8 },
    { net: 'LED_CTRL', layer: 1, x1: 1560, y1: 440, x2: 1810, y2: 360, width: 8 },
    { net: 'LED_A', layer: 1, x1: 1890, y1: 360, x2: 2010, y2: 360, width: 8 },
    { net: 'GND', layer: 2, x1: 260, y1: 350, x2: 1360, y2: 420, width: 24 },
    { net: 'GND', layer: 2, x1: 1360, y1: 420, x2: 2090, y2: 360, width: 24 },
  ];

  const vias = [
    { id: 'v_gnd1', net: 'GND', x: 700, y: 400, holeDiameter: 12, diameter: 24, viaType: 0 },
    { id: 'v_gnd2', net: 'GND', x: 1360, y: 380, holeDiameter: 12, diameter: 24, viaType: 0 },
    { id: 'v_econ', net: 'GND', x: 1980, y: 740, holeDiameter: 8, diameter: 16, viaType: 0 },   // P1 economic
    { id: 'v_tiny', net: '3V3', x: 1120, y: 540, holeDiameter: 4, diameter: 8, viaType: 0 },    // P0 below capability
  ];

  const boardMeta = {
    boardKey,
    dir: `boards/${boardKey}`,
    name: 'DemoBoard',
    uuid: 'demo-pcb-uuid-0001',
    schematicUuid: 'demo-sch-uuid-0001',
    status: 'COMPLETE',
    evidence: {
      boardReady: { status: 'COMPLETE' },
      pcbNetlist: { status: 'COMPLETE', parts: parts.length },
      pcbDrc: { status: 'COMPLETE', state: 'passed', failedItems: 0, totalCount: 0 },
      ratlines: { status: 'COMPLETE', count: 0, total: 0, truncated: false, error: null },
      componentPads: { status: 'COMPLETE', count: componentPads.length, failedComponents: 0, failedRefs: [] },
    },
  };

  const meta = {
    schema: EXPECTED_BUNDLE_SCHEMA,
    runId,
    source: 'synthetic-demo',
    extractedAt: new Date().toISOString(),
    projectName: 'DemoPowerMcu',
    projectUuid: 'synthetic-demo-proj',
    editorVersion: '4.1.128',
    totalSchematicPages: 1,
    loadedSchematicPages: 1,
    pcbCount: 1,
    boards: [boardMeta],
    evidence: {
      schPages: { status: 'COMPLETE', loaded: 1, total: 1 },
      schConsistent: { status: 'COMPLETE' },
      schNetlist: { status: 'COMPLETE', parts: parts.length },
      schDrc: { status: 'COMPLETE', count: 0 },
    },
  };

  const write = (fp, data) => fs.writeFileSync(fp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  write(path.join(bundleDir, 'meta.json'), meta);
  write(path.join(bundleDir, 'sch-netlist.json'), netlist);
  write(path.join(bundleDir, 'sch-drc.json'), { ok: true, data: [] });
  write(path.join(boardDir, 'board-meta.json'), boardMeta);
  write(path.join(boardDir, 'pcb-netlist.json'), netlist);
  write(path.join(boardDir, 'pcb-drc.json'), { status: 'COMPLETE', state: 'passed', totalCount: 0, failedItems: 0, violations: [] });
  write(path.join(boardDir, 'ratlines.json'), { status: 'COMPLETE', items: [], total: 0, hasMore: false, truncated: false, error: null });
  write(path.join(boardDir, 'stackup.json'), { stackup: { layers: [{ layerId: 1, kind: 'copper' }, { layerId: 2, kind: 'copper' }] }, layers: [] });
  write(path.join(boardDir, 'rules.json'), { differentialPairs: [{ name: 'USB_FS', positiveNet: 'USB_DP', negativeNet: 'USB_DM' }] });
  write(path.join(boardDir, 'pcb-geometry.json'), {
    components,
    componentPads,
    pads: [],
    tracks,
    arcs: [],
    boardOutline: [],
    vias,
    pours: [],
    strings: [],
    netLengths: { USB_DP: 1100, USB_DM: 1100 },
  });

  const demoSpec = {
    rails: [
      {
        ref: 'U2',
        kind: 'LDO',
        input: '5V_USB',
        output: '3V3',
        vin: 5.0,
        vout: 3.3,
        limitA: 0.5,
        thetaJA: 200,
        ambientC: 25,
        maxC: 125,
        loads: [{ ref: 'U1', amps: 0.12 }],
        source: 'synthetic-demo-spec',
      },
    ],
    pairs: [
      { a: 'USB_DP', b: 'USB_DM', maxSkewMm: 1.0 },
    ],
    signals: [
      { net: 'USB_DP', ends: ['J1.A6', 'U1.6'], returnNet: 'GND', maxMm: 2.0 },
      { net: 'USB_DM', ends: ['J1.A7', 'U1.7'], returnNet: 'GND', maxMm: 2.0 },
    ],
    loads: [
      { ref: 'R5', mpn: 'RES-330R', kind: 'resistive', volts: 3.3, ohms: 330, duty: 1, watts: 0.0625, condition: 'LED on', source: 'synthetic-demo-spec' },
    ],
    mounts: ['J1'],
  };

  return demoSpec;
}

export function cmdDemo(values) {
  if (!values.out) fail('INVALID_ARGS', 'Usage: review.mjs demo --out <freshDir>');
  const rootOut = assertFreshOrEmptyDir(values.out);
  const bundleDir = path.join(rootOut, 'bundle');
  const specPath = path.join(rootOut, 'demo-spec.json');
  const resultDir = path.join(rootOut, 'result');

  const demoSpec = buildSyntheticDemoBundle(bundleDir);
  fs.writeFileSync(specPath, `${JSON.stringify(demoSpec, null, 2)}\n`, 'utf8');

  const runRes = cmdRun({
    bundle: bundleDir,
    spec: specPath,
    out: resultDir,
    layers: '2',
    profile: 'jlc-basic',
  });
  return {
    ok: true,
    outDir: rootOut,
    bundleDir,
    specPath,
    resultDir,
    overallStatus: runRes.summary.overallStatus,
    htmlReport: runRes.summary.artifacts.interactiveReports[0]?.htmlPath || null,
    mechanicalAuditMd: runRes.summary.artifacts.mechanicalAuditMd,
    summaryPath: path.join(resultDir, 'summary.json'),
  };
}

function printUsage() {
  console.log([
    'Usage:',
    '  node review.mjs run (--session <id> | --eprj3 <dir> | --epro2 <file> | --enet <file> | --bundle <dir>) --out <freshDir> [options]',
    '  node review.mjs init-spec --bundle <bundleDir> [--board <uuid|name>] --out <spec.json>',
    '  node review.mjs init-smt-rules --bundle <bundleDir> [--board <uuid|name>] --out <rules.json>',
    '  node review.mjs demo --out <freshDir>',
    '',
    'Run options:',
    '  --scope full|sch-only   --layers 2|4|6   --profile jlc-basic|jlc-advanced   --board <uuid|name>',
    '  --bom <csv> --cpl <csv> [--smt-rules <json>] [--smt-library <json>]',
    '  --spec <json> --evidence <json> --pdf <json> --solver <json> --previous <json>',
    '  --no-screenshots',
  ].join('\n'));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  if (!cmd || cmd === '--help' || cmd === '-h') {
    printUsage();
    process.exit(0);
  }
  try {
    const { values } = parseArgs({
      args: argv.slice(1),
      options: {
        session: { type: 'string' },
        eprj3: { type: 'string' },
        epro2: { type: 'string' },
        enet: { type: 'string' },
        bundle: { type: 'string' },
        out: { type: 'string' },
        scope: { type: 'string' },
        layers: { type: 'string' },
        profile: { type: 'string' },
        board: { type: 'string' },
        bom: { type: 'string' },
        cpl: { type: 'string' },
        'smt-rules': { type: 'string' },
        'smt-library': { type: 'string' },
        spec: { type: 'string' },
        evidence: { type: 'string' },
        pdf: { type: 'string' },
        solver: { type: 'string' },
        previous: { type: 'string' },
        'no-screenshots': { type: 'boolean', default: false },
      },
    });
    if (cmd === 'run') {
      const res = cmdRun(values);
      console.log(JSON.stringify(res.summary, null, 2));
      process.exitCode = res.exitCode;
    } else if (cmd === 'init-spec') {
      console.log(JSON.stringify(cmdInitSpec(values), null, 2));
    } else if (cmd === 'init-smt-rules') {
      console.log(JSON.stringify(cmdInitSmtRules(values), null, 2));
    } else if (cmd === 'demo') {
      console.log(JSON.stringify(cmdDemo(values), null, 2));
    } else {
      fail('UNKNOWN_COMMAND', `Unknown subcommand "${cmd}"`);
    }
  } catch (err) {
    console.log(JSON.stringify({ ok: false, error: { code: err.code || 'REVIEW_CLI_ERROR', message: err.message } }, null, 2));
    process.exitCode = 2;
  }
}
