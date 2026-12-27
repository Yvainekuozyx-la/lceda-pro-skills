#!/usr/bin/env node
/**
 * audit-bundle.mjs — Deterministic hardware mechanical audit engine (schema: lceda-review-bundle/2).
 *
 * Round 3 production hardening:
 * - Strict schema requirement (`meta.schema === 'lceda-review-bundle/2'`; rejects missing schema & snapshots)
 * - Strict path-containment guard for board directories and marker output files (blocks `..` traversal)
 * - Cross-verified five-state evidence gating (never trusts meta.evidence blindly: checks actual file
 *   existence, parse integrity, structure validity, DRC state/count/violations consistency, ratlines
 *   hasMore/total/items consistency, and meta.pcbCount vs actual boards count)
 * - Audits PCB-side `anomalies.duplicateRefdes` & `anomalies.pinNetConflicts` as P0
 * - Per-board schematic netlist binding (`boardSchNetlist`) for multi-board split designs
 * - Unsupported / unknown copper layer counts (>6L or 0L) flagged UNVERIFIED instead of silently clamped
 * - Copper-layer ARC geometry included alongside copper TRACK geometry in DFM checks
 * - JLCPCB thresholds aligned with public capabilities (0.15/0.25 mm via -> P1 economic option, not P0 unbuildable)
 * - Connector-restricted Type-C CC rules + passive Sink Rd 5.1k value check
 * - Case-sensitive resistance parsing (`4m7` -> 4.7 mOhm vs `4M7` -> 4.7 MOhm)
 * - Violation coordinate always matches the exact worst-case (minimum dimension) offending primitive
 * - Cleans stale marker files in `markers/` before writing new run artifacts
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const EXPECTED_BUNDLE_SCHEMA = 'lceda-review-bundle/2';

/**
 * JLCPCB three-tier capability / economic / recommended baselines (standard FR4 1 oz,
 * verified 2026-12 against https://jlcpcb.com/capabilities/pcb-capabilities).
 * Public min via capability supports 0.15 mm (5.9 mil) drill / 0.25 mm (9.84 mil) outer
 * (~1.97 mil annular ring) subject to stackup/finish options.
 */
export const JLC_PROFILES = Object.freeze({
  'jlc-basic': {
    meta: { source: 'JLCPCB public capabilities (standard FR4 1oz)', verifiedDate: '2026-12' },
    2: {
      capabilityMinTrackMil: 3.5,
      economicMinTrackMil: 5.0,
      recTrackMil: 6.0,
      minPowerTrackMil: 12.0,
      capabilityMinViaDrillMil: 5.9,    // 0.15 mm public min capability
      economicMinViaDrillMil: 11.8,     // 0.30 mm standard/economic no-surcharge
      capabilityMinViaOuterMil: 9.8,    // 0.25 mm public min capability (0.15/0.25 mm)
      economicMinViaOuterMil: 17.7,     // 0.45 mm economic
      recViaOuterMil: 19.7,             // 0.50 mm recommended
      capabilityMinAnnularRingMil: 1.95,// ~0.05 mm min ring at 0.15/0.25 mm
      economicMinAnnularRingMil: 3.0,   // ~0.076 mm standard floor
      recAnnularRingMil: 4.0,           // ~0.10 mm recommended
      maxDecouplingDistMil: 350,
      diffPairSkewWarnMil: 50,
    },
    4: {
      capabilityMinTrackMil: 3.5,
      economicMinTrackMil: 3.5,
      recTrackMil: 5.0,
      minPowerTrackMil: 10.0,
      capabilityMinViaDrillMil: 5.9,
      economicMinViaDrillMil: 7.87,     // 0.20 mm standard 4L
      capabilityMinViaOuterMil: 9.8,
      economicMinViaOuterMil: 13.78,    // 0.35 mm
      recViaOuterMil: 17.7,
      capabilityMinAnnularRingMil: 1.95,
      economicMinAnnularRingMil: 3.0,
      recAnnularRingMil: 4.0,
      maxDecouplingDistMil: 300,
      diffPairSkewWarnMil: 50,
    },
    6: {
      capabilityMinTrackMil: 3.5,
      economicMinTrackMil: 3.5,
      recTrackMil: 5.0,
      minPowerTrackMil: 10.0,
      capabilityMinViaDrillMil: 5.9,
      economicMinViaDrillMil: 7.87,
      capabilityMinViaOuterMil: 9.8,
      economicMinViaOuterMil: 13.78,
      recViaOuterMil: 17.7,
      capabilityMinAnnularRingMil: 1.95,
      economicMinAnnularRingMil: 3.0,
      recAnnularRingMil: 4.0,
      maxDecouplingDistMil: 300,
      diffPairSkewWarnMil: 50,
    },
  },
  'jlc-advanced': {
    meta: { source: 'JLCPCB public capabilities (advanced option FR4 1oz)', verifiedDate: '2026-12' },
    2: {
      capabilityMinTrackMil: 3.5,
      economicMinTrackMil: 3.5,
      recTrackMil: 5.0,
      minPowerTrackMil: 10.0,
      capabilityMinViaDrillMil: 5.9,
      economicMinViaDrillMil: 7.87,
      capabilityMinViaOuterMil: 9.8,
      economicMinViaOuterMil: 13.78,
      recViaOuterMil: 17.7,
      capabilityMinAnnularRingMil: 1.95,
      economicMinAnnularRingMil: 2.95,
      recAnnularRingMil: 3.5,
      maxDecouplingDistMil: 350,
      diffPairSkewWarnMil: 50,
    },
    4: {
      capabilityMinTrackMil: 3.5,
      economicMinTrackMil: 3.5,
      recTrackMil: 4.0,
      minPowerTrackMil: 10.0,
      capabilityMinViaDrillMil: 5.9,
      economicMinViaDrillMil: 5.9,
      capabilityMinViaOuterMil: 9.8,
      economicMinViaOuterMil: 9.8,
      recViaOuterMil: 15.7,
      capabilityMinAnnularRingMil: 1.95,
      economicMinAnnularRingMil: 1.95,
      recAnnularRingMil: 3.5,
      maxDecouplingDistMil: 300,
      diffPairSkewWarnMil: 30,
    },
    6: {
      capabilityMinTrackMil: 3.5,
      economicMinTrackMil: 3.5,
      recTrackMil: 4.0,
      minPowerTrackMil: 10.0,
      capabilityMinViaDrillMil: 5.9,
      economicMinViaDrillMil: 5.9,
      capabilityMinViaOuterMil: 9.8,
      economicMinViaOuterMil: 9.8,
      recViaOuterMil: 15.7,
      capabilityMinAnnularRingMil: 1.95,
      economicMinAnnularRingMil: 1.95,
      recAnnularRingMil: 3.5,
      maxDecouplingDistMil: 300,
      diffPairSkewWarnMil: 30,
    },
  },
});

const PD_CONTROLLER_RE = /\b(STUSB4500|FUSB302|CH224[A-Z]?|TPS257\d+|TUSB320|CYPD\d+|IP2721|IP2726|LDR6328|HUSB238|TCPC|PD[_-]?CTRL)\b/i;
const USB_TYPEC_PART_RE = /USB[-_ ]?C|TYPE[-_ ]?C|USBC/i;

export function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const eq = a.indexOf('=');
    if (eq > 2) { out[a.slice(2, eq)] = a.slice(eq + 1); continue; }
    const k = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) { out[k] = true; continue; }
    out[k] = next;
    i += 1;
  }
  return out;
}

export function assertPathWithin(baseDir, targetPath, label = 'path') {
  const base = path.resolve(baseDir);
  const resolved = path.resolve(targetPath);
  const rel = path.relative(base, resolved);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw Object.assign(
      new Error(`Path traversal rejected for ${label}: "${targetPath}" escapes "${base}"`),
      { code: 'PATH_TRAVERSAL_REJECTED' },
    );
  }
  return resolved;
}

export function levenshtein(a, b, maxDist = Infinity) {
  const s = String(a || '').toUpperCase();
  const t = String(b || '').toUpperCase();
  const m = s.length;
  const n = t.length;
  if (Math.abs(m - n) > maxDist) return maxDist + 1;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Array(n + 1);
  let curr = new Array(n + 1);
  for (let j = 0; j <= n; j += 1) prev[j] = j;
  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    let rowMin = curr[0];
    for (let j = 1; j <= n; j += 1) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      const val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n];
}

export function normalizeNumberSlots(netName) {
  return String(netName || '').toUpperCase().replace(/\d+/g, '#');
}

export function escapeMdCell(value) {
  return String(value ?? '').replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim();
}

export function classifyNet(netName) {
  const n = String(netName || '').trim();
  if (!n) return 'empty';
  const up = n.toUpperCase();
  if (/^(NC|DNC|NO_CONNECT)$/i.test(up)) return 'nc';
  if (/^(N\$|NET\$|\$)/i.test(n)) return 'auto';
  if (/(^|[_-])(GND|AGND|DGND|PGND|VSS|VSSA|AVSS|GNDA|GNDD|EARTH|SHIELD|PE)([_-]|$|\d)/i.test(up)) return 'ground';
  if (/^([+-]?\d+(\.\d+)?V\d*|\d+V\d+|VCC|VDD|VDDA|VDDD|AVCC|AVDD|VBUS|VBAT|VIN|VOUT|VSYS|VREF|PVDD|IOVDD|3V3|5V|12V|24V|1V8|2V5|1V2)/i.test(up)
    || /[_-](VCC|VDD|VBUS|VIN|VOUT|3V3|5V|12V|1V8|PWR)$/i.test(up)) {
    return 'power';
  }
  return 'signal';
}

/**
 * Case-sensitive resistance parser (R2 P2 fix):
 * - Lowercase `m` (`4m7`, `10mΩ`, `50mR`) = milliohms (1e-3)
 * - Uppercase `M` (`4M7`, `1M`, `1MΩ`) = megaohms (1e6)
 * - `k`/`K` (`4k7`, `4.7k`, `5.1KΩ`) = kiloohms (1e3)
 * - `r`/`R`/`Ω`/`ohm` (`0R`, `2R2`, `330Ω`) = ohms (1)
 */
export function parseResistanceOhms(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  // Compact decimal-in-unit notation: 4m7 (mOhm), 4M7 (MOhm), 4k7 (kOhm), 2R2 (Ohm)
  const compact = text.match(/(?:^|\s)(\d+)([rRΩkKmM])(\d+)(?=$|\s|[,;Ω]|ohm)/);
  if (compact) {
    const u = compact[2];
    const mult = u === 'm' ? 1e-3 : u === 'M' ? 1e6 : (u === 'k' || u === 'K') ? 1e3 : 1;
    const val = Number(`${compact[1]}.${compact[3]}`) * mult;
    return Number.isFinite(val) ? val : null;
  }
  const standard = text.match(/(?:^|\s)(\d+(?:\.\d+)?)\s*(mΩ|mR|mOhm|MΩ|MR|MOhm|M|kΩ|KΩ|kR|KR|k|K|Ω|ohm|R|r)?(?=$|\s|[,;])/);
  if (standard) {
    const base = Number(standard[1]);
    if (!Number.isFinite(base)) return null;
    const unit = (standard[2] || '').trim();
    if (unit === 'mΩ' || unit === 'mR' || unit === 'mOhm') return base * 1e-3;
    if (unit === 'M' || unit === 'MΩ' || unit === 'MR' || unit === 'MOhm') return base * 1e6;
    if (unit.startsWith('k') || unit.startsWith('K')) return base * 1e3;
    return base;
  }
  return null;
}

export function isDnpPart(part) {
  if (!part) return false;
  if (part.dnp === true) return true;
  const text = `${part.name || ''} ${part.device || ''} ${part.mpn || ''}`;
  return /\b(DNP|NM|NO[_-]?POP|NOT[_-]?MOUNTED|DO[_-]?NOT[_-]?POPULATE)\b/i.test(text);
}

export function isResistorRef(ref) { return /^R\d+/i.test(String(ref || '')); }
export function isCapacitorRef(ref) { return /^C\d+/i.test(String(ref || '')); }
export function isDiodeLikeRef(ref) { return /^(D|LED|TVS|ZD)\d+/i.test(String(ref || '')); }
export function isTestPointRef(ref) { return /^(TP|H|MH|FID)\d*/i.test(String(ref || '')); }
export function isConnectorRef(ref) { return /^(J|P|USB|CN|CON)\d*/i.test(String(ref || '')); }
export function isUsbTypeCPart(part) {
  if (!part) return false;
  const ref = String(part.ref || '');
  const text = `${part.name || ''} ${part.device || ''} ${part.footprint || ''} ${part.mpn || ''}`;
  if (PD_CONTROLLER_RE.test(text)) return false;
  if (isConnectorRef(ref)) {
    return USB_TYPEC_PART_RE.test(text) || /USB/i.test(text);
  }
  if (/^(U|IC|D|TVS|ESD|R|C|L|Q|M)\d*/i.test(ref)) return false;
  return USB_TYPEC_PART_RE.test(text);
}

export function isCopperLayerId(layerId) {
  const id = Number(layerId);
  return id === 1 || id === 2 || (id >= 15 && id <= 44);
}

export function needsIcDecoupling(p) {
  if (!isKeyIcPart(p) || isConnectorRef(p.ref) || /^(Y|X|Q|M)\d+/i.test(p.ref) || isDnpPart(p)) return false;
  if (/^(?:CONN|LED)-(?:TH|SMD)(?:_|$)/i.test(p.footprint??'')) return false;
  const names=Object.values(p.pins??{}).map(pin=>String(pin?.name??'').trim().toUpperCase()).sort();
  return names.join(',')!=='D,G,S';
}

export function isKeyIcPart(part) {
  const ref = String(part.ref || '');
  const pinCount = Object.keys(part.pins || {}).length;
  const label = `${part.name || ''} ${part.device || ''} ${part.mpn || ''}`;
  if (/^(U|IC)\d+/i.test(ref)) return true;
  if (/^(Y|X)\d+/i.test(ref)) return true;
  if (/^(Q|M)\d+/i.test(ref) && pinCount >= 3) return true;
  if (isConnectorRef(ref) && /USB|TYPE[-_ ]?C|HDMI|ETH|RJ45|SD|TF|CAN|RS485/i.test(label)) return true;
  if (pinCount >= 6 && !isTestPointRef(ref) && !/^RN\d+/i.test(ref)) return true;
  return false;
}

/**
 * Infer copper layer count honestly without silently clamping 8L -> 6L or unknown -> 2L (R2-P1-05).
 * Returns `{ copperLayers: number|null, supported: boolean, source: string }`.
 */
export function inferCopperLayerCountInfo(stackupData, explicitLayers) {
  if (explicitLayers !== undefined && explicitLayers !== null && explicitLayers !== '') {
    const n = Number(explicitLayers);
    if (![2, 4, 6].includes(n)) {
      throw Object.assign(new Error(`Invalid --layers "${explicitLayers}" (supported values: 2, 4, 6)`), { code: 'INVALID_LAYERS' });
    }
    return { copperLayers: n, supported: true, source: 'explicit-flag' };
  }

  const stackupLayers = stackupData && stackupData.stackup && Array.isArray(stackupData.stackup.layers)
    ? stackupData.stackup.layers
    : (stackupData && Array.isArray(stackupData.layers) && stackupData.layers.some((l) => l && 'kind' in l) ? stackupData.layers : []);

  if (stackupLayers.length > 0) {
    const copperIds = new Set();
    let unnamedCopper = 0;
    for (const l of stackupLayers) {
      if (!l) continue;
      if (String(l.kind || '').toLowerCase() === 'copper') {
        if (l.layerId !== undefined && l.layerId !== null) copperIds.add(Number(l.layerId));
        else unnamedCopper += 1;
      }
    }
    const count = copperIds.size + unnamedCopper;
    if (count > 0) {
      return { copperLayers: count, supported: [2, 4, 6].includes(count), source: 'stackup' };
    }
  }

  const rawLayers = (stackupData && Array.isArray(stackupData.layers)) ? stackupData.layers : [];
  const ids = new Set();
  for (const l of rawLayers) {
    if (!l || l.layerStatus === 0) continue;
    const id = Number(l.id ?? l.layerId);
    const t = String(l.type || '').toUpperCase();
    if (isCopperLayerId(id) && (t === '' || t === 'SIGNAL' || t === 'PLANE')) ids.add(id);
  }
  if (ids.size > 0) {
    return { copperLayers: ids.size, supported: [2, 4, 6].includes(ids.size), source: 'layers' };
  }
  return { copperLayers: null, supported: false, source: 'unknown' };
}

export function inferCopperLayerCount(stackupData, explicitLayers) {
  return inferCopperLayerCountInfo(stackupData, explicitLayers).copperLayers;
}

export function normalizeDiffPairs(raw) {
  if (!raw) return { items: [], unparsed: [] };
  if (Array.isArray(raw)) {
    const items = [];
    const unparsed = [];
    for (const x of raw) {
      if (x && typeof x === 'object' && x.positiveNet && x.negativeNet) {
        items.push({ name: x.name || `${x.positiveNet}/${x.negativeNet}`, positiveNet: String(x.positiveNet), negativeNet: String(x.negativeNet) });
      } else {
        unparsed.push(x);
      }
    }
    return { items, unparsed };
  }
  if (typeof raw === 'object') {
    const items = [];
    const unparsed = [];
    for (const [k, v] of Object.entries(raw)) {
      if (v && typeof v === 'object' && v.positiveNet && v.negativeNet) {
        items.push({ name: v.name || k, positiveNet: String(v.positiveNet), negativeNet: String(v.negativeNet) });
      } else if (Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && typeof v[1] === 'string') {
        items.push({ name: k, positiveNet: v[0], negativeNet: v[1] });
      } else {
        unparsed.push({ key: k, value: v });
      }
    }
    return { items, unparsed };
  }
  return { items: [], unparsed: [raw] };
}

function extractViolationCoord(v) {
  if (!v || typeof v !== 'object') return null;
  if (v.position && Number.isFinite(Number(v.position.x)) && Number.isFinite(Number(v.position.y))) {
    return { x: Number(v.position.x), y: Number(v.position.y), space: 'pcb' };
  }
  if (Number.isFinite(Number(v.x)) && Number.isFinite(Number(v.y))) {
    return { x: Number(v.x), y: Number(v.y), space: 'pcb' };
  }
  return null;
}

function readJsonStrictOptional(filePath) {
  if (!fs.existsSync(filePath)) return { exists: false, data: null, error: null };
  try {
    const txt = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    return { exists: true, data: JSON.parse(txt), error: null };
  } catch (err) {
    return { exists: true, data: null, error: err.message };
  }
}

export function loadBundleFromDir(bundleDir) {
  const abs = path.resolve(bundleDir);
  if (!fs.existsSync(abs)) {
    throw Object.assign(new Error(`Bundle directory not found: ${abs}`), { code: 'BUNDLE_NOT_FOUND' });
  }
  const snapManifest = readJsonStrictOptional(path.join(abs, 'manifest.json'));
  if (snapManifest.exists && snapManifest.data && String(snapManifest.data.schema || '').startsWith('lceda-online-snapshot/')) {
    throw Object.assign(
      new Error(`Directory "${abs}" is an online-edit snapshot (${snapManifest.data.schema}), not a review bundle (${EXPECTED_BUNDLE_SCHEMA}).`),
      { code: 'INVALID_BUNDLE_SCHEMA' },
    );
  }

  const metaRes = readJsonStrictOptional(path.join(abs, 'meta.json'));
  if (!metaRes.exists || !metaRes.data) {
    throw Object.assign(new Error(`Missing or invalid meta.json in bundle directory: ${abs}`), { code: 'INVALID_BUNDLE_SCHEMA' });
  }
  const meta = metaRes.data;
  // R2-P1-12: strictly require schema === 'lceda-review-bundle/2' (missing schema is rejected!)
  if (meta.schema !== EXPECTED_BUNDLE_SCHEMA) {
    throw Object.assign(
      new Error(`Missing or unsupported bundle schema "${meta.schema ?? ''}" (strictly requires "${EXPECTED_BUNDLE_SCHEMA}")`),
      { code: 'INVALID_BUNDLE_SCHEMA' },
    );
  }

  const schNetRes = readJsonStrictOptional(path.join(abs, 'sch-netlist.json'));
  const schDrcRes = readJsonStrictOptional(path.join(abs, 'sch-drc.json'));

  const boards = [];
  for (const bMeta of (Array.isArray(meta.boards) ? meta.boards : [])) {
    const relDir = bMeta.dir || path.join('boards', bMeta.boardKey || '01-pcb');
    // R2-P1-11: enforce directory containment
    const bDir = assertPathWithin(abs, path.join(abs, relDir), `board.dir (${relDir})`);
    const boardMetaRes = readJsonStrictOptional(path.join(bDir, 'board-meta.json'));
    const boardSchNetRes = readJsonStrictOptional(path.join(bDir, 'sch-netlist.json'));
    boards.push({
      boardMeta: boardMetaRes.data || bMeta,
      boardSchNetlist: boardSchNetRes,
      pcbNetlist: readJsonStrictOptional(path.join(bDir, 'pcb-netlist.json')),
      pcbDrc: readJsonStrictOptional(path.join(bDir, 'pcb-drc.json')),
      ratlines: readJsonStrictOptional(path.join(bDir, 'ratlines.json')),
      stackup: readJsonStrictOptional(path.join(bDir, 'stackup.json')),
      rules: readJsonStrictOptional(path.join(bDir, 'rules.json')),
      pcbGeometry: readJsonStrictOptional(path.join(bDir, 'pcb-geometry.json')),
    });
  }

  return {
    meta,
    schNetlistFile: schNetRes,
    schNetlist: schNetRes.data,
    schDrcFile: schDrcRes,
    schDrc: schDrcRes.data,
    boards,
  };
}

function pickWorstBy(items, metricFn) {
  let worst = null;
  let worstVal = Infinity;
  for (const item of items) {
    const val = metricFn(item);
    if (Number.isFinite(val) && val < worstVal) {
      worstVal = val;
      worst = item;
    }
  }
  return { worst, worstVal };
}

function normalizeFileEntry(entry) {
  if (!entry || typeof entry !== 'object') return { exists: false, data: null, error: null };
  const exists = 'exists' in entry ? Boolean(entry.exists) : (entry.data !== undefined && entry.data !== null);
  return { exists, data: entry.data ?? null, error: entry.error || null };
}

export function auditBundle(bundle, opts = {}) {
  const scope = opts.scope || 'full';
  if (!['full', 'sch-only'].includes(scope)) {
    throw Object.assign(new Error(`Invalid --scope "${scope}" (expected full|sch-only)`), { code: 'INVALID_SCOPE' });
  }
  const profileName = opts.profile || 'jlc-basic';
  if (!JLC_PROFILES[profileName]) {
    throw Object.assign(new Error(`Invalid --profile "${profileName}" (supported: ${Object.keys(JLC_PROFILES).join(', ')})`), { code: 'INVALID_PROFILE' });
  }
  if (opts.layers !== undefined && opts.layers !== null && opts.layers !== '') {
    inferCopperLayerCountInfo(null, opts.layers);
  }

  const meta = bundle.meta || {};
  const evidence = meta.evidence || {};
  const schNetlistFile = bundle.schNetlistFile || { exists: bundle.schNetlist !== undefined && bundle.schNetlist !== null, data: bundle.schNetlist, error: null };
  const schNetlist = schNetlistFile.data || null;
  const schDrcFile = bundle.schDrcFile || { exists: bundle.schDrc !== undefined && bundle.schDrc !== null, data: bundle.schDrc, error: null };
  const schDrc = schDrcFile.data || null;
  const rawBoards = Array.isArray(bundle.boards) ? bundle.boards : [];

  let targetBoards = rawBoards;
  const excludedBoards = [];
  if (opts.board) {
    const sel = String(opts.board);
    targetBoards = [];
    for (const b of rawBoards) {
      const bm = b.boardMeta || {};
      if (bm.uuid === sel || bm.name === sel || bm.boardKey === sel) targetBoards.push(b);
      else excludedBoards.push({ name: bm.name || bm.boardKey, uuid: bm.uuid || null });
    }
    if (targetBoards.length === 0) {
      throw Object.assign(new Error(`--board "${sel}" matched none of the ${rawBoards.length} boards in bundle`), { code: 'BOARD_NOT_FOUND' });
    }
  }

  const findings = [];
  let seq = 1;
  const addFinding = ({ severity, category, code, title, evidence: ev, detail, fix, boardKey = null, boardUuid = null, confidence = 'HIGH', coord = null }) => {
    const prefix = severity === 'BLOCKER' ? 'BLK' : severity;
    findings.push({
      id: `${prefix}-${String(seq).padStart(2, '0')}`,
      severity, category, code, boardKey, boardUuid, confidence, title, evidence: ev, detail, fix, coord,
    });
    seq += 1;
  };

  // =========================================================================
  // 1. CROSS-VERIFIED SCH EVIDENCE COMPLETENESS GATE (R2-P0-03)
  // =========================================================================
  const pageReports = Array.isArray(meta.pageReports) ? meta.pageReports : [];
  const hasFailedPageReport = pageReports.some((p) => p && p.status !== 'COMPLETE');
  const schPagesCountValid = Number(meta.totalSchematicPages) > 0 && Number(meta.loadedSchematicPages) === Number(meta.totalSchematicPages);
  const schPagesStatus = evidence.schPages?.status;
  if (!schPagesCountValid || hasFailedPageReport || (schPagesStatus && schPagesStatus !== 'COMPLETE')) {
    addFinding({
      severity: 'BLOCKER',
      category: 'COMPLETENESS',
      code: 'SCH_PAGES_INCOMPLETE',
      title: `原理图页证据不完整（status=${schPagesStatus || 'unknown'}, loaded=${meta.loadedSchematicPages ?? 0}/${meta.totalSchematicPages ?? 0}）`,
      evidence: `meta.evidence.schPages=${JSON.stringify(evidence.schPages || null)}, failedPageReports=${hasFailedPageReport}`,
      detail: '多页原理图未全量加载或存在失败页会导致器件与跨页网络漏检。',
      fix: '在桌面客户端打开全部原理图页后重新运行 extract-bundle.mjs。',
    });
  }

  if (evidence.schConsistent && evidence.schConsistent.status !== 'COMPLETE' && evidence.schConsistent.status !== 'NOT_APPLICABLE') {
    addFinding({
      severity: 'BLOCKER',
      category: 'COMPLETENESS',
      code: 'SCH_CONSISTENCY_FAILED',
      title: `原理图一致性屏障未通过（status=${evidence.schConsistent.status}）`,
      evidence: `meta.evidence.schConsistent=${JSON.stringify(evidence.schConsistent)}`,
      detail: '画布与网表重建未落稳，可能存在脏数据。',
      fix: '等待编辑器重建稳定后重新提取。',
    });
  }

  const schNetMetaStatus = evidence.schNetlist?.status;
  const schNetContentValid = Boolean(schNetlistFile.exists && !schNetlistFile.error && schNetlist && Array.isArray(schNetlist.parts) && schNetlist.parts.length > 0);
  if (!schNetContentValid || (schNetMetaStatus && schNetMetaStatus !== 'COMPLETE')) {
    addFinding({
      severity: 'BLOCKER',
      category: 'COMPLETENESS',
      code: 'SCH_NETLIST_UNAVAILABLE',
      title: `缺少可靠的结构化原理图网表（metaStatus=${schNetMetaStatus || 'missing'}, exists=${schNetlistFile.exists}）`,
      evidence: `evidence.schNetlist=${JSON.stringify(evidence.schNetlist || null)}, loadError=${schNetlistFile.error || 'none'}`,
      detail: '没有完整结构化原理图网表时无法执行确定性电气核对。',
      fix: '通过在线 extract-bundle.mjs 导出网表，或先提供完整 netlist.json。',
    });
  }

  // Cross-verify SCH DRC: MUST exist, no load error, ok === true AND data is Array (never blindly trust meta.evidence!) (R2-06/R2-07)
  const schDrcMetaStatus = evidence.schDrc?.status;
  const schDrcRawList = Array.isArray(schDrc)
    ? schDrc
    : (schDrc && schDrc.ok === true && Array.isArray(schDrc.data) ? schDrc.data : null);
  const schDrcActuallyValid = Boolean(
    schDrcFile.exists
    && !schDrcFile.error
    && schDrcRawList !== null
    && (!schDrc || typeof schDrc !== 'object' || Array.isArray(schDrc) || (
      schDrc.ok === true
      && !['notChecked', 'checking', 'incomplete'].includes(schDrc.state)
      && !['FAILED', 'NOT_RUN', 'PARTIAL'].includes(schDrc.status)
    )),
  );
  if (!schDrcActuallyValid || (schDrcMetaStatus && schDrcMetaStatus !== 'COMPLETE')) {
    addFinding({
      severity: 'BLOCKER',
      category: 'SCH_DRC',
      code: 'SCH_DRC_INCOMPLETE_OR_NOT_RUN',
      title: `客户端原理图 DRC 证据缺失或未通过校验（metaStatus=${schDrcMetaStatus || 'missing'}, exists=${schDrcFile.exists}）`,
      evidence: `sch-drc.json: loadError=${schDrcFile.error || 'none'}, payload=${JSON.stringify(schDrc ? { ok: schDrc.ok, status: schDrc.status, state: schDrc.state, error: schDrc.error } : null)}`,
      detail: '原理图 DRC 文件缺失、解析失败、未运行或 ok!==true，不得跳过。',
      fix: '在嘉立创 EDA 桌面客户端运行完整原理图 DRC 并重新提取审查包。',
    });
  } else {
    const errs = schDrcRawList.filter((v) => /fatal|error/i.test(String(v.type || v.level || v.severity || 'error')));
    const warns = schDrcRawList.filter((v) => !errs.includes(v));
    if (errs.length > 0) {
      addFinding({
        severity: 'P0',
        category: 'SCH_DRC',
        code: 'SCH_DRC_ERRORS',
        title: `原理图 DRC 存在 ${errs.length} 项错误`,
        evidence: errs.slice(0, 6).map((e) => e.rule || e.message || e.type || JSON.stringify(e).slice(0, 60)).join('; '),
        detail: '客户端原理图 DRC 报出致命或错误级违规。',
        fix: '逐条修正 sch-drc.json 中错误项并复跑 SCH DRC 确认清零。',
      });
    }
    if (warns.length > 0) {
      addFinding({
        severity: 'P2',
        category: 'SCH_DRC',
        code: 'SCH_DRC_WARNINGS',
        title: `原理图 DRC 存在 ${warns.length} 项警告`,
        evidence: warns.slice(0, 6).map((w) => w.rule || w.message || w.type || JSON.stringify(w).slice(0, 60)).join('; '),
        detail: '需人工确认每条警告属于有意设计而非漏接。',
        fix: '对有意悬空的引脚显式放置 NC 标记。',
      });
    }
  }

  // Check focus restoration warning
  if (meta.focusRestore && meta.focusRestore.restored === false) {
    addFinding({
      severity: 'INFO',
      category: 'COMPLETENESS',
      code: 'FOCUS_RESTORE_FAILED',
      title: `在线采集结束后未能自动恢复用户原始焦点标签页（${meta.focusRestore.reason || 'unknown'}）`,
      evidence: JSON.stringify(meta.focusRestore),
      detail: '不影响已通过完整性校验的数据本身，但用户需在客户端手动切回原标签页。',
      fix: '在客户端切换回原编辑页面即可。',
    });
  }

  // =========================================================================
  // 2. SCH NETLIST CHECKS
  // =========================================================================
  const parts = (schNetlist && Array.isArray(schNetlist.parts)) ? schNetlist.parts : [];
  const nets = (schNetlist && schNetlist.nets && typeof schNetlist.nets === 'object') ? schNetlist.nets : {};
  const anomalies = (schNetlist && schNetlist.anomalies) || { duplicateRefdes: [], pinNetConflicts: [] };
  const allNetNames = Object.keys(nets);
  const partByRef = new Map();

  if (Array.isArray(anomalies.duplicateRefdes) && anomalies.duplicateRefdes.length > 0) {
    addFinding({
      severity: 'P0',
      category: 'SCH_NETLIST',
      code: 'DUPLICATE_REFDES',
      title: `原理图网表检测到 ${anomalies.duplicateRefdes.length} 处重复位号冲突`,
      evidence: anomalies.duplicateRefdes.slice(0, 8).map((d) => `${d.ref}(${d.reason || (d.overlappingPins || []).join(',')})`).join('; '),
      detail: '多个独立器件共用同一位号会导致网表覆盖、PCB 同步混乱与 SMT 错件。',
      fix: '在原理图中为冲突器件重新编号，确保独立器件位号全局唯一。',
    });
  }
  if (Array.isArray(anomalies.pinNetConflicts) && anomalies.pinNetConflicts.length > 0) {
    addFinding({
      severity: 'P0',
      category: 'SCH_NETLIST',
      code: 'PIN_NET_CONFLICT',
      title: `原理图网表检测到 ${anomalies.pinNetConflicts.length} 处同位号同引脚连接到多个冲突网络`,
      evidence: anomalies.pinNetConflicts.slice(0, 8).map((c) => `${c.ref}.${c.pin} -> [${c.nets.join(' vs ')}]`).join('; '),
      detail: '单个物理引脚同时属于两个不同有效网络属于致命冲突。',
      fix: '消除重复位号并重新导出纯净网表复核。',
    });
  }

  const endpointToNet = new Map();
  const multiNetEndpoints = [];
  for (const [netName, eps] of Object.entries(nets)) {
    for (const ep of (eps || [])) {
      if (endpointToNet.has(ep) && endpointToNet.get(ep) !== netName) {
        multiNetEndpoints.push(`${ep}: ${endpointToNet.get(ep)} vs ${netName}`);
      } else {
        endpointToNet.set(ep, netName);
      }
    }
  }
  if (multiNetEndpoints.length > 0) {
    addFinding({
      severity: 'P0',
      category: 'SCH_NETLIST',
      code: 'NETLIST_INTERNAL_INCONSISTENCY',
      title: `原理图网表存在 ${multiNetEndpoints.length} 处端点同时归属多个网络的内部冲突`,
      evidence: multiNetEndpoints.slice(0, 8).join('; '),
      detail: '同一物理引脚端点不能同时属于两个不同电气网络。',
      fix: '修正原理图重复位号或重新导出规范网表。',
    });
  }

  const inlineDupRefs = [];
  const missingLcsc = [];
  const floatingPins = [];
  const selfShortedParts = [];

  for (const p of parts) {
    if (!p || !p.ref) continue;
    if (partByRef.has(p.ref)) inlineDupRefs.push(p.ref);
    partByRef.set(p.ref, p);

    if (!isDnpPart(p) && !isTestPointRef(p.ref) && !p.lcsc) missingLcsc.push(p.ref);

    const pinEntries = Object.entries(p.pins || {});
    const connectedNets = new Set();
    for (const [pinNum, pinInfo] of pinEntries) {
      const net = typeof pinInfo === 'string' ? pinInfo.trim() : String((pinInfo && pinInfo.net) || '').trim();
      const noConn = typeof pinInfo === 'object' && pinInfo
        ? Boolean(pinInfo.noConnected || pinInfo.namedNc || /^(NC|DNC)$/i.test(net))
        : /^(NC|DNC)$/i.test(net);
      if (!net && !noConn) {
        floatingPins.push({ ref: p.ref, pin: pinNum, name: (pinInfo && pinInfo.name) || '', isIc: isKeyIcPart(p) });
      }
      if (net && classifyNet(net) !== 'nc') connectedNets.add(net);
    }

    if (pinEntries.length === 2 && connectedNets.size === 1 && !isDnpPart(p)) {
      const onlyNet = [...connectedNets][0];
      const bothConnected = pinEntries.every(([, info]) => (typeof info === 'string' ? info.trim() : String((info && info.net) || '').trim()) === onlyNet);
      if (bothConnected && (isResistorRef(p.ref) || isCapacitorRef(p.ref) || isDiodeLikeRef(p.ref))) {
        selfShortedParts.push({ ref: p.ref, net: onlyNet });
      }
    }
  }

  if (inlineDupRefs.length > 0) {
    addFinding({
      severity: 'P0',
      category: 'SCH_NETLIST',
      code: 'DUPLICATE_REFDES',
      title: `器件列表存在重复位号：${[...new Set(inlineDupRefs)].join(', ')}`,
      evidence: `parts duplicates=[${[...new Set(inlineDupRefs)].join(', ')}]`,
      detail: '重复位号会导致 SCH↔PCB 映射错乱与贴片异常。',
      fix: '重新编号使位号全局唯一。',
    });
  }

  if (floatingPins.length > 0) {
    const icFloats = floatingPins.filter((x) => x.isIc);
    addFinding({
      severity: icFloats.length > 0 ? 'P1' : 'P2',
      category: 'SCH_NETLIST',
      code: 'FLOATING_PINS_UNMARKED',
      title: `发现 ${floatingPins.length} 个未连线且未标 NC 的悬空引脚（其中关键器件 ${icFloats.length} 个）`,
      evidence: floatingPins.slice(0, 10).map((x) => `${x.ref}.${x.pin}${x.name ? `(${x.name})` : ''}`).join(', '),
      detail: '未标非连接标记（NC）的悬空脚无法区分有意不接与画图漏接。',
      fix: '逐脚核对原厂 Datasheet：需上下拉的补电阻，确需悬空的放置 NC 标记。',
    });
  }

  for (const s of selfShortedParts) {
    addFinding({
      severity: 'P0',
      category: 'SCH_NETLIST',
      code: 'PART_SELF_SHORTED',
      title: `二端器件 ${s.ref} 两引脚短接在同一网络 ${s.net}`,
      evidence: `sch-netlist.json: ${s.ref} both pins -> ${s.net}`,
      detail: '阻容或二极管两端接到同一网络会导致器件失效。',
      fix: `核对 ${s.ref} 两端连接并修正其中一端网络。`,
    });
  }

  const singlePinNets = [];
  const autoNamedNets = [];
  for (const [netName, endpoints] of Object.entries(nets)) {
    const kind = classifyNet(netName);
    if (kind === 'nc') continue;
    if (kind === 'auto') autoNamedNets.push({ net: netName, count: endpoints.length, endpoints });
    if (endpoints.length === 1 && kind !== 'power' && kind !== 'ground') {
      const ep = endpoints[0];
      const ref = ep.split('.')[0];
      if (!isTestPointRef(ref)) {
        const maxD = netName.length >= 5 ? 2 : 1;
        const normSelf = normalizeNumberSlots(netName);
        const suggestions = allNetNames
          .filter((other) => {
            if (other === netName || (nets[other] || []).length < 2) return false;
            if (Math.abs(other.length - netName.length) > maxD) return false;
            if (normalizeNumberSlots(other) === normSelf) return false;
            return true;
          })
          .map((other) => ({ other, dist: levenshtein(netName, other, maxD) }))
          .filter((x) => x.dist <= maxD)
          .sort((a, b) => a.dist - b.dist)
          .slice(0, 3);
        singlePinNets.push({ net: netName, endpoint: ep, suggestions });
      }
    }
  }

  const typoSuspects = singlePinNets.filter((s) => s.suggestions.length > 0);
  if (typoSuspects.length > 0) {
    addFinding({
      severity: 'P1',
      category: 'SCH_NETLIST',
      code: 'SINGLE_PIN_NET_SUSPECT_TYPO',
      confidence: 'MEDIUM',
      title: `发现 ${typoSuspects.length} 个疑似拼写错误的单端网络（待人工核实）`,
      evidence: typoSuspects.slice(0, 8).map((s) => `${s.net}@${s.endpoint} (相近网络: ${s.suggestions.map((x) => x.other).join('/')})`).join('; '),
      detail: '单端网络与现有多端网络仅差 1~2 字符（已排除纯编号递增通道），高度疑似跨页网络标号拼写错误；如确认为应连通而断开须升级 P0。',
      fix: '核对原理图跨页网络标号拼写，若属笔误请统一网络名。',
    });
  }
  const otherSingleNets = singlePinNets.filter((s) => s.suggestions.length === 0);
  if (otherSingleNets.length > 0) {
    addFinding({
      severity: 'P1',
      category: 'SCH_NETLIST',
      code: 'SINGLE_PIN_NET',
      confidence: 'MEDIUM',
      title: `发现 ${otherSingleNets.length} 个孤立单端网络`,
      evidence: otherSingleNets.slice(0, 10).map((s) => `${s.net}@${s.endpoint}`).join(', '),
      detail: '网络仅连 1 个非测试点引脚，可能是漏接对端器件或残留废标号。',
      fix: '补全对端连接，或移除无用标号并对未用脚打 NC 标记。',
    });
  }

  if (autoNamedNets.length > 0) {
    addFinding({
      severity: 'P2',
      category: 'SCH_NETLIST',
      code: 'AUTO_NAMED_NETS',
      title: `存在 ${autoNamedNets.length} 个自动命名网络（如 ${autoNamedNets.slice(0, 4).map((a) => a.net).join(', ')}）`,
      evidence: autoNamedNets.slice(0, 8).map((a) => `${a.net}(${a.endpoints.slice(0, 3).join(',')})`).join('; '),
      detail: '关键信号/电源使用自动网络名不利于 PCB 约束与复查。',
      fix: '为关键总线与电源节点补充语义化网络名。',
    });
  }

  if (missingLcsc.length > 0) {
    addFinding({
      severity: 'INFO',
      category: 'SMT_BOM',
      code: 'MISSING_LCSC_PART',
      title: `${missingLcsc.length} 个拟贴装 BOM 器件缺少 LCSC 料号`,
      evidence: missingLcsc.slice(0, 15).join(', ') + (missingLcsc.length > 15 ? ` ... (+${missingLcsc.length - 15})` : ''),
      detail: '若走嘉立创 SMT 贴片，缺失 LCSC 编号会导致配单无法自动匹配。',
      fix: '为 SMT 器件补齐立创编号（Cxxxxxx），不贴片器件请设为不纳入 BOM / DNP。',
    });
  }

  // Power & Decoupling map
  const powerNets = allNetNames.filter((n) => classifyNet(n) === 'power');
  const groundNets = allNetNames.filter((n) => classifyNet(n) === 'ground');
  const groundSet = new Set(groundNets);
  const capsOnPower = new Map();
  for (const p of parts) {
    if (!isCapacitorRef(p.ref) || isDnpPart(p)) continue;
    const pinNets = Object.values(p.pins || {}).map((x) => (typeof x === 'string' ? x.trim() : String((x && x.net) || '').trim())).filter(Boolean);
    if (!pinNets.some((n) => groundSet.has(n))) continue;
    for (const n of pinNets) {
      if (classifyNet(n) === 'power') {
        if (!capsOnPower.has(n)) capsOnPower.set(n, []);
        capsOnPower.get(n).push(p.ref);
      }
    }
  }

  for (const p of parts) {
    if (!needsIcDecoupling(p)) continue;
    const icPowerNets = new Set();
    for (const info of Object.values(p.pins || {})) {
      const net = typeof info === 'string' ? info.trim() : String((info && info.net) || '').trim();
      if (classifyNet(net) === 'power') icPowerNets.add(net);
    }
    for (const pNet of icPowerNets) {
      if ((capsOnPower.get(pNet) || []).length === 0) {
        addFinding({
          severity: 'P1',
          category: 'POWER_PI',
          code: 'MISSING_DECOUPLING_CAP',
          title: `核心器件 ${p.ref} 的供电轨 ${pNet} 未检测到有效贴装的对地去耦电容`,
          evidence: `sch-netlist.json: ${p.ref} connects to ${pNet}, 0 mounted capacitors bridge ${pNet}<->GND`,
          detail: '缺少高频去耦电容易造成电源纹波、数字开关噪声或随机复位。',
          fix: `对照 ${p.ref} 原厂手册在 ${pNet} 电源引脚就近补齐去耦电容并核对地回流。`,
        });
      }
    }
  }

  // Strictly USB/Type-C connector-scoped CC1/CC2 check + passive Sink Rd 5.1k value check (R2-P1-07 / R2-19)
  const isPdControllerAttached = (netName) => (nets[netName] || []).some((ep) => {
    const p = partByRef.get(ep.split('.')[0]);
    if (!p || isDnpPart(p)) return false;
    return PD_CONTROLLER_RE.test(`${p.name || ''} ${p.device || ''} ${p.mpn || ''}`);
  });
  const findGroundedResistors = (netName) => (nets[netName] || [])
    .map((ep) => partByRef.get(ep.split('.')[0]))
    .filter((p) => p && isResistorRef(p.ref) && !isDnpPart(p)
      && Object.values(p.pins || {}).some((x) => groundSet.has(typeof x === 'string' ? x.trim() : String((x && x.net) || '').trim())));

  for (const p of parts) {
    if (!isUsbTypeCPart(p)) continue; // Non-USB chips with CC1/CC2 pins MUST NOT trigger Type-C P0! (R2-19)
    const pinList = Object.entries(p.pins || {});
    const pCC1 = pinList.find(([, info]) => /^CC1$/i.test(String((info && info.name) || '')));
    const pCC2 = pinList.find(([, info]) => /^CC2$/i.test(String((info && info.name) || '')));
    if (!pCC1 && !pCC2) continue;
    const n1 = pCC1 ? String(pCC1[1].net || '').trim() : '';
    const n2 = pCC2 ? String(pCC2[1].net || '').trim() : '';
    if (pCC1 && pCC2 && n1 && n1 === n2) {
      addFinding({
        severity: 'P0',
        category: 'USB_TYPEC',
        code: 'TYPEC_CC_PINS_SHORTED',
        title: `USB Type-C 连接器 ${p.ref} 的 CC1 与 CC2 引脚短接在同一网络 ${n1}`,
        evidence: `sch-netlist.json: ${p.ref}.${pCC1[0]}(CC1)=${n1}, ${p.ref}.${pCC2[0]}(CC2)=${n2}`,
        detail: 'USB Type-C 规范要求 CC1 与 CC2 各自独立；短接共用 Rd 会在带 E-Marker 的 C-to-C 线上触发 Ra 误判导致拒绝供电 5V。',
        fix: `断开 ${p.ref} 的 CC1 与 CC2 短接，分别接独立 5.1 kΩ 下拉电阻或独立接入 PD 控制器。`,
      });
      continue;
    }
    for (const [pinLabel, netName] of [['CC1', n1], ['CC2', n2]]) {
      if (!netName) continue;
      if (isPdControllerAttached(netName)) {
        addFinding({
          severity: 'INFO',
          category: 'USB_TYPEC',
          code: 'TYPEC_CC_CONTROLLER_MANAGED',
          title: `Type-C 端口 ${p.ref}.${pinLabel}（${netName}）已连接 PD/Type-C 控制器，请按控制器手册核对内部 Rd/Rp`,
          evidence: `sch-netlist.json: ${netName} -> ${(nets[netName] || []).join(', ')}`,
          detail: '集成控制器通常自带内部 Rd/Rp 终端，不机械要求外加两颗 5.1 kΩ。',
          fix: '在 Stage 2 按控制器原厂手册核对 Dead-Battery 与外部保护电阻。',
        });
      } else {
        const rList = findGroundedResistors(netName);
        if (rList.length === 0) {
          addFinding({
            severity: 'P1',
            category: 'USB_TYPEC',
            code: 'TYPEC_CC_NO_PULLDOWN',
            confidence: 'MEDIUM',
            title: `Type-C 端口 ${p.ref}.${pinLabel}（${netName}）未检测到对地下拉电阻或 PD 控制器`,
            evidence: `sch-netlist.json: ${netName} -> ${(nets[netName] || []).join(', ')}`,
            detail: '若作为无源 Sink 受电口，缺少独立 5.1 kΩ 下拉电阻会导致 C-to-C 线不供 5V。',
            fix: `核实端口角色；若为无源 Sink 口，为 ${netName} 增加独立 5.1 kΩ 下拉电阻到 GND。`,
          });
        } else {
          // Verify Rd value if parseable (~5.1 kOhm +/- 20% window: 4.0k..6.2k)
          const parsedVals = rList.map((r) => ({ ref: r.ref, ohms: parseResistanceOhms(`${r.name || ''} ${r.device || ''}`) })).filter((x) => Number.isFinite(x.ohms));
          if (parsedVals.length > 0 && !parsedVals.some((x) => x.ohms >= 4000 && x.ohms <= 6200)) {
            addFinding({
              severity: 'P1',
              category: 'USB_TYPEC',
              code: 'TYPEC_CC_RD_VALUE_MISMATCH',
              confidence: 'MEDIUM',
              title: `Type-C 端口 ${p.ref}.${pinLabel}（${netName}）对地电阻阻值偏离标准 Rd 5.1 kΩ`,
              evidence: parsedVals.map((x) => `${x.ref}=${x.ohms}Ω`).join(', '),
              detail: 'USB Type-C 无源 Sink 口规范要求每根 CC 线独立接 5.1 kΩ (±1% 推荐) 下拉电阻。',
              fix: `核实 ${parsedVals.map((x) => x.ref).join('/')} 阻值并确认端口角色。`,
            });
          }
        }
      }
    }
  }

  // I2C pull-up check (0 ohm -> P0, parallel Req out of range -> P1, DNP ignored)
  const i2cNets = allNetNames.filter((n) => /(^|[_-])(I2C\d*[_-]?)?(SDA|SCL)(\d*)$/i.test(n) && (nets[n] || []).length >= 2);
  for (const i2cNet of i2cNets) {
    const eps = nets[i2cNet] || [];
    const pullupResistors = [];
    for (const ep of eps) {
      const rPart = partByRef.get(ep.split('.')[0]);
      if (!rPart || !isResistorRef(rPart.ref) || isDnpPart(rPart)) continue;
      const rNets = Object.values(rPart.pins || {}).map((x) => (typeof x === 'string' ? x.trim() : String((x && x.net) || '').trim()));
      const rail = rNets.find((rn) => classifyNet(rn) === 'power');
      if (rail) {
        pullupResistors.push({ ref: rPart.ref, rail, ohms: parseResistanceOhms(`${rPart.name || ''} ${rPart.device || ''}`), label: rPart.name || rPart.device || '' });
      }
    }
    if (pullupResistors.length === 0) {
      addFinding({
        severity: 'P1',
        category: 'BUS_I2C',
        code: 'I2C_NO_PULLUP',
        confidence: 'MEDIUM',
        title: `I2C 总线网络 ${i2cNet} 未检测到有效贴装的上拉电阻`,
        evidence: `sch-netlist.json: ${i2cNet} -> ${eps.join(', ')}`,
        detail: 'I2C 为开漏总线，若板内外均无上拉会导致无法拉高。',
        fix: `按目标器件手册计算 Rp,min / Rp,max 并补齐上拉电阻至匹配电压域。`,
      });
    } else {
      const zeroOhm = pullupResistors.find((r) => r.ohms === 0);
      if (zeroOhm) {
        addFinding({
          severity: 'P0',
          category: 'BUS_I2C',
          code: 'I2C_PULLUP_ZERO_OHM_SHORT',
          title: `I2C 总线 ${i2cNet} 通过 0 Ω 电阻 ${zeroOhm.ref} 直接短接到电源 ${zeroOhm.rail}`,
          evidence: `sch-netlist.json: ${zeroOhm.ref} (${zeroOhm.label}) bridges ${i2cNet} <-> ${zeroOhm.rail}`,
          detail: '开漏 I2C 线直连电源会在总线拉低时造成大电流短路烧毁 I/O。',
          fix: `将 ${zeroOhm.ref} 更换为合适阻值（典型 2.2 kΩ–4.7 kΩ）。`,
        });
      } else {
        const known = pullupResistors.filter((r) => Number.isFinite(r.ohms) && r.ohms > 0);
        if (known.length > 0) {
          const req = 1 / known.reduce((acc, r) => acc + (1 / r.ohms), 0);
          if (req < 470 || req > 50000) {
            addFinding({
              severity: 'P1',
              category: 'BUS_I2C',
              code: 'I2C_PULLUP_VALUE_OUT_OF_RANGE',
              confidence: 'MEDIUM',
              title: `I2C 总线 ${i2cNet} 等效上拉阻值异常（Req ≈ ${req >= 1000 ? `${(req / 1000).toFixed(2)} kΩ` : `${req.toFixed(1)} Ω`}）`,
              evidence: known.map((r) => `${r.ref}=${r.ohms}Ω->${r.rail}`).join(', '),
              detail: '过小可能超过器件 IOL 灌电流能力，过大可能导致上升沿超标。',
              fix: `按手册核算 Rp,min=(VDD-VOL,max)/IOL 与 Rp,max=tr/(0.8473*Cb) 调整阻值。`,
            });
          }
        }
      }
    }
  }

  // =========================================================================
  // 3. PER-BOARD ISOLATED PCB AUDIT (scope === 'full')
  // =========================================================================
  const boardReports = [];
  const boardParts=[];
  if (scope === 'full') {
    // R2-10: verify declared meta.pcbCount matches actual loaded boards
    if (Number.isFinite(Number(meta.pcbCount)) && Number(meta.pcbCount) !== rawBoards.length) {
      addFinding({
        severity: 'BLOCKER',
        category: 'COMPLETENESS',
        code: 'PCB_COUNT_MISMATCH',
        title: `元数据声明包含 ${meta.pcbCount} 块 PCB，但审查包实际仅加载 ${rawBoards.length} 块`,
        evidence: `meta.pcbCount=${meta.pcbCount}, boards.length=${rawBoards.length}`,
        detail: '存在漏采或缺失的 PCB 板卡，不得签发整工程放行结论。',
        fix: '重新运行 extract-bundle.mjs 确保全部 PCB 完整导出。',
      });
    }

    if (targetBoards.length === 0) {
      addFinding({
        severity: 'BLOCKER',
        category: 'COMPLETENESS',
        code: 'NO_PCB_IN_FULL_SCOPE',
        title: '整板审查范围（--scope full）下未找到任何 PCB 板卡数据',
        evidence: `meta.pcbCount=${meta.pcbCount ?? 0}, boards.length=${rawBoards.length}`,
        detail: '缺少 PCB 数据无法签发整板投产评估；如仅审原理图请使用 --scope sch-only。',
        fix: '在客户端打开完整工程重新提取，或使用 --scope sch-only。',
      });
    }

    for (const b of targetBoards) {
      const bm = b.boardMeta || {};
      const boardKey = bm.boardKey || bm.name || 'board';
      const boardUuid = bm.uuid || null;
      const boardName = bm.name || boardKey;
      const bEv = bm.evidence || {};
      const boardStartIdx = findings.length;
      const addBoardFinding = (f) => addFinding({ ...f, boardKey, boardUuid });

      // R2-08: BOTH bm.status AND bEv.boardReady.status MUST be explicitly COMPLETE!
      const boardReadyStatus = bEv.boardReady?.status || 'NOT_RUN';
      if (bm.status !== 'COMPLETE' || boardReadyStatus !== 'COMPLETE') {
        addBoardFinding({
          severity: 'BLOCKER',
          category: 'COMPLETENESS',
          code: 'BOARD_NOT_READY',
          title: `板卡 ${boardName} 采集不完整或失败（status=${bm.status || 'missing'}, boardReady=${boardReadyStatus}）`,
          evidence: `board-meta.json: error=${bm.error || bEv.boardReady?.error || 'none'}, parseErrorCount=${bEv.boardReady?.parseErrorCount ?? 0}`,
          detail: '未能干净完整地读取该板数据（如激活失败、焦点漂移或离线日志损坏），拒绝基于残缺数据放行。',
          fix: '修复文件损坏或在客户端无干扰情况下重新运行 extract-bundle.mjs。',
        });
        if (bm.status === 'FAILED' || boardReadyStatus === 'FAILED') {
          boardReports.push({
            boardKey, boardName, boardUuid, tabId: bm.tabId || null,
            status: 'FAILED', copperLayers: null, verdict: 'BLOCKED',
            findingsCount: { BLOCKER: 1, P0: 0, P1: 0, P2: 0, INFO: 0 },
            markers: [],
          });
          continue;
        }
      }

      const pcbNetFile = normalizeFileEntry(b.pcbNetlist);
      const pcbDrcFile = normalizeFileEntry(b.pcbDrc);
      const ratFile = normalizeFileEntry(b.ratlines);
      const pcbNetlist = pcbNetFile.data;
      const pcbDrc = pcbDrcFile.data;
      const ratlines = ratFile.data;
      const stackup = (b.stackup && b.stackup.data) || {};
      const rules = (b.rules && b.rules.data) || {};
      const geom = (b.pcbGeometry && b.pcbGeometry.data) || {};

      // Select board-scoped schematic netlist when multi-board project captured distinct schematics (R2-P1-03)
      const boardSchNetFile = normalizeFileEntry(b.boardSchNetlist);
      const boardSchNet = (boardSchNetFile.exists && !boardSchNetFile.error && boardSchNetFile.data) ? boardSchNetFile.data : null;
      const mapped = bm.hasBoardSchNetlist !== false && Array.isArray(boardSchNet?.parts) && boardSchNet.parts.length>0;
      const block=(code,detail)=>addBoardFinding({severity:'BLOCKER',category:'COMPLETENESS',code,title:detail,evidence:boardKey,detail,fix:'重新采集该板到新目录',confidence:'HIGH'});
      if(!mapped && (boardSchNetFile.exists || boardSchNetFile.error || bm.hasBoardSchNetlist || rawBoards.length>1))
        block('BOARD_SCH_INVALID','板级网表为空、未映射或与元数据冲突');
      if(!Array.isArray(geom.components)||!geom.components.length||!['tracks','vias','componentPads'].every(k=>Array.isArray(geom[k])))
        block('GEOMETRY_INCOMPLETE','几何数据不完整');
      const effectiveSchParts = mapped ? boardSchNet.parts : parts;
      for(const p of effectiveSchParts) boardParts.push({...p,boardKey});
      if(new Set(effectiveSchParts.map(p=>p.ref)).size!==effectiveSchParts.length || boardSchNet?.anomalies?.duplicateRefdes?.length || boardSchNet?.anomalies?.pinNetConflicts?.length)
        block('BOARD_SCH_CONFLICT','板级位号或引脚存在歧义');
      const effectiveSchByRef = new Map(effectiveSchParts.map((p) => [p.ref, p]));
      const multiBoardSharedUnmappedSch = rawBoards.length > 1 && !boardSchNet;

      const layerInfo = inferCopperLayerCountInfo(stackup, opts.layers);
      const copperLayers = layerInfo.copperLayers;
      const limits = layerInfo.supported ? JLC_PROFILES[profileName][copperLayers] : null;
      if (!layerInfo.supported) {
        addBoardFinding({
          severity: 'INFO',
          category: 'PCB_DFM_JLC',
          code: 'DFM_LAYER_COUNT_UNSUPPORTED',
          confidence: 'HIGH',
          title: `[${boardName}] 检测到铜层数为 ${copperLayers === null ? '未知' : `${copperLayers} 层`}（当前内置嘉立创工艺基线仅覆盖 2/4/6 层），DFM 阈值未自动套用`,
          evidence: `stackup.json: copperLayers=${copperLayers}, source=${layerInfo.source}`,
          detail: '拒绝将 8+ 层板静默降级为 6 层或将未知叠层默认按 2 层判标，避免工艺误报。',
          fix: '请按目标层数对照嘉立创官网多层板工艺能力表人工核验，或显式传入 --layers 2|4|6（仅当板卡确为该层数）。',
        });
      }

      // 3a. PCB Netlist strict check + PCB anomalies (R2-11 / R2-P0-04) + Bidirectional SCH <-> PCB diff
      const pcbNetMetaStatus = bEv.pcbNetlist?.status;
      const pcbNetValid = Boolean(pcbNetFile.exists && !pcbNetFile.error && pcbNetlist && Array.isArray(pcbNetlist.parts) && pcbNetlist.parts.length > 0);
      if (!pcbNetValid || (pcbNetMetaStatus && pcbNetMetaStatus !== 'COMPLETE')) {
        addBoardFinding({
          severity: 'BLOCKER',
          category: 'COMPLETENESS',
          code: 'PCB_NETLIST_UNAVAILABLE',
          title: `[${boardName}] 缺少完整 PCB 网表（metaStatus=${pcbNetMetaStatus || 'missing'}, exists=${pcbNetFile.exists}）`,
          evidence: `pcb-netlist.json: error=${pcbNetFile.error || 'none'}, parts=${pcbNetlist?.parts?.length ?? 0}`,
          detail: '缺少完整 PCB 网表无法核验 SCH↔PCB 电气一致性。',
          fix: '在客户端打开该 PCB 后重新执行 extract-bundle.mjs。',
        });
      } else {
        // R2-11 / R2-P0-04: Always audit PCB-side anomalies!
        const pcbAnom = pcbNetlist.anomalies || { duplicateRefdes: [], pinNetConflicts: [] };
        if (Array.isArray(pcbAnom.duplicateRefdes) && pcbAnom.duplicateRefdes.length > 0) {
          addBoardFinding({
            severity: 'P0',
            category: 'PCB_NETLIST',
            code: 'PCB_DUPLICATE_REFDES',
            title: `[${boardName}] PCB 网表存在 ${pcbAnom.duplicateRefdes.length} 处重复位号`,
            evidence: pcbAnom.duplicateRefdes.slice(0, 8).map((d) => d.ref || JSON.stringify(d)).join(', '),
            detail: 'PCB 存在重复位号会导致网表对照失效与贴片坐标冲突。',
            fix: '在 PCB 与原理图中消除重复位号并重新同步。',
          });
        }
        if (Array.isArray(pcbAnom.pinNetConflicts) && pcbAnom.pinNetConflicts.length > 0) {
          addBoardFinding({
            severity: 'P0',
            category: 'PCB_NETLIST',
            code: 'PCB_PIN_NET_CONFLICT',
            title: `[${boardName}] PCB 检测到 ${pcbAnom.pinNetConflicts.length} 处同器件同编号多焊盘绑定不同网络`,
            evidence: pcbAnom.pinNetConflicts.slice(0, 8).map((c) => `${c.ref}.${c.pin} -> [${(c.nets || []).join(' vs ')}]`).join('; '),
            detail: '同一逻辑引脚号对应多个物理焊盘却接入了不同网络，极易造成复合封装/散热焊盘隐性短路或错连。',
            fix: '核查封装焊盘编号与 PAD_NET 映射，确保同编号焊盘网络一致或拆分为独立焊盘编号。',
          });
        }

        if (effectiveSchParts.length > 0) {
          const pcbByRef = new Map(pcbNetlist.parts.map((p) => [p.ref, p]));
          const missingOnPcb = [];
          const pinNetMismatches = [];
          const schNcConnectedOnPcb = [];
          const pcbExtraConnections = [];

          for (const sp of effectiveSchParts) {
            if (sp.addIntoPcb === false) continue;
            const pp = pcbByRef.get(sp.ref);
            if (!pp) {
              missingOnPcb.push(sp.ref);
              continue;
            }
            for (const [pinNum, sPin] of Object.entries(sp.pins || {})) {
              const sNet = typeof sPin === 'string' ? sPin.trim() : String((sPin && sPin.net) || '').trim();
              const sIsNc = typeof sPin === 'object' && sPin
                ? Boolean(sPin.noConnected || sPin.namedNc || /^(NC|DNC)$/i.test(sNet))
                : /^(NC|DNC)$/i.test(sNet);
              const pPin = pp.pins && pp.pins[pinNum];
              const pNet = typeof pPin === 'string' ? pPin.trim() : String((pPin && pPin.net) || '').trim();
              const pHasLiveNet = Boolean(pNet) && classifyNet(pNet) !== 'nc';

              if (sIsNc) {
                if (pHasLiveNet) schNcConnectedOnPcb.push({ ref: sp.ref, pin: pinNum, pcbNet: pNet });
                continue;
              }
              if (!sNet) {
                if (pHasLiveNet) pcbExtraConnections.push({ ref: sp.ref, pin: pinNum, pcbNet: pNet });
                continue;
              }
              if (sNet !== pNet) {
                pinNetMismatches.push({ ref: sp.ref, pin: pinNum, schNet: sNet, pcbNet: pNet || '(无网络)' });
              }
            }
          }

          const extraOnPcb = [];
          for (const pp of pcbNetlist.parts) {
            const sp = effectiveSchByRef.get(pp.ref);
            if (!sp) {
              if (!isTestPointRef(pp.ref)) extraOnPcb.push(pp.ref);
              continue;
            }
            for (const [pinNum, pPin] of Object.entries(pp.pins || {})) {
              const pNet = typeof pPin === 'string' ? pPin.trim() : String((pPin && pPin.net) || '').trim();
              if (!pNet || classifyNet(pNet) === 'nc') continue;
              if (!sp.pins || !(pinNum in sp.pins)) {
                pcbExtraConnections.push({ ref: pp.ref, pin: pinNum, pcbNet: pNet });
              }
            }
          }

          if (missingOnPcb.length > 0) {
            addBoardFinding({
              severity: multiBoardSharedUnmappedSch ? 'P1' : 'P0',
              category: 'SCH_PCB_SYNC',
              code: multiBoardSharedUnmappedSch ? 'MULTI_BOARD_SCH_PART_NOT_ON_THIS_PCB' : 'PART_MISSING_ON_PCB',
              confidence: multiBoardSharedUnmappedSch ? 'MEDIUM' : 'HIGH',
              title: multiBoardSharedUnmappedSch
                ? `[${boardName}] 多板工程共用聚合原理图：有 ${missingOnPcb.length} 个器件不在此板上（请核对板级归属）`
                : `[${boardName}] 原理图中有 ${missingOnPcb.length} 个器件未同步到 PCB`,
              evidence: missingOnPcb.slice(0, 15).join(', '),
              detail: multiBoardSharedUnmappedSch
                ? '未获取到该板专属子原理图网表，以下器件可能位于工程的其他子板上，请确认全部器件在各子板合集中无遗漏。'
                : '单板/已绑定原理图存在器件未同步到 PCB，投板必缺电路。',
              fix: multiBoardSharedUnmappedSch
                ? '在桌面客户端通过在线提取建立 Board->Schematic 归属映射，或人工核对各板器件合集。'
                : '在客户端执行“更新/转换原理图到 PCB”并复核网表。',
            });
          }
          if (pinNetMismatches.length > 0) {
            addBoardFinding({
              severity: 'P0',
              category: 'SCH_PCB_SYNC',
              code: 'SCH_PCB_NET_MISMATCH',
              title: `[${boardName}] 发现 ${pinNetMismatches.length} 处 SCH 与 PCB 引脚网络不一致`,
              evidence: pinNetMismatches.slice(0, 8).map((m) => `${m.ref}.${m.pin}: SCH=${m.schNet} vs PCB=${m.pcbNet}`).join('; '),
              detail: '原理图与 PCB 电气连接脱节，直接投板必废。',
              fix: '立即同步原理图变更到 PCB 并重跑 DRC。',
            });
          }
          if (schNcConnectedOnPcb.length > 0) {
            addBoardFinding({
              severity: 'P0',
              category: 'SCH_PCB_SYNC',
              code: 'SCH_NC_CONNECTED_ON_PCB',
              title: `[${boardName}] 发现 ${schNcConnectedOnPcb.length} 个原理图标为 NC 的引脚在 PCB 上意外连入电气网络`,
              evidence: schNcConnectedOnPcb.slice(0, 8).map((m) => `${m.ref}.${m.pin}: SCH=NC vs PCB=${m.pcbNet}`).join('; '),
              detail: '原理图声明悬空/NC 的引脚在 PCB 上连到了真实网络，极易造成短路或芯片损坏。',
              fix: '核对原理图与 PCB 焊盘网络，清除错误连接或同步原理图。',
            });
          }
          if (pcbExtraConnections.length > 0) {
            addBoardFinding({
              severity: 'P0',
              category: 'SCH_PCB_SYNC',
              code: 'PCB_EXTRA_NET_CONNECTION',
              title: `[${boardName}] 发现 ${pcbExtraConnections.length} 处 PCB 焊盘接入了原理图未连接的网络`,
              evidence: pcbExtraConnections.slice(0, 8).map((m) => `${m.ref}.${m.pin}: SCH=(空/无) vs PCB=${m.pcbNet}`).join('; '),
              detail: 'PCB 存在原理图未声明的电气连接。',
              fix: '同步原理图与 PCB 网表消除双向差异。',
            });
          }
          if (extraOnPcb.length > 0) {
            addBoardFinding({
              severity: 'P1',
              category: 'SCH_PCB_SYNC',
              code: 'EXTRA_PART_ON_PCB',
              title: `[${boardName}] PCB 存在 ${extraOnPcb.length} 个原理图未定义的器件`,
              evidence: extraOnPcb.slice(0, 15).join(', '),
              detail: '可能是旧版残留封装或手动放置的机械件。',
              fix: '确认其为纯结构件（关闭 BOM）或删除多余残留器件。',
            });
          }
        }
      }

      // 3b. Cross-verified PCB DRC check (R2-09: rejects state="passed" with non-empty violations!)
      const drcState = (pcbDrc && pcbDrc.state) || 'notChecked';
      const drcStatus = (pcbDrc && pcbDrc.status) || bEv.pcbDrc?.status || (drcState === 'notChecked' ? 'NOT_RUN' : 'COMPLETE');
      const drcFailedItems = Number((pcbDrc && pcbDrc.failedItems) || 0);
      const drcViolations = (pcbDrc && Array.isArray(pcbDrc.violations)) ? pcbDrc.violations : [];
      const drcTotal = Number((pcbDrc && pcbDrc.totalCount !== undefined) ? pcbDrc.totalCount : drcViolations.length);
      const drcContradictory = (drcState === 'passed' && (drcTotal > 0 || drcViolations.length > 0))
        || (pcbDrc && pcbDrc.totalCount !== undefined && drcViolations.length > drcTotal);

      if (bEv.pcbDrc?.status!=='COMPLETE' || pcbDrc?.status!=='COMPLETE' ||
          !Number.isSafeInteger(pcbDrc?.totalCount) || drcTotal<0 || pcbDrc?.failedItems!==0 ||
          !Array.isArray(pcbDrc?.violations) || pcbDrc.error || !pcbDrcFile.exists || pcbDrcFile.error || !pcbDrc || drcStatus !== 'COMPLETE' || drcState === 'incomplete' || drcState === 'checking' || drcState === 'notChecked' || drcFailedItems > 0 || (drcState !== 'passed' && drcState !== 'failed') || drcContradictory) {
        addBoardFinding({
          severity: 'BLOCKER',
          category: 'PCB_DRC',
          code: drcContradictory ? 'PCB_DRC_INCONSISTENT' : 'PCB_DRC_NOT_COMPLETE',
          title: drcContradictory
            ? `[${boardName}] PCB DRC 报告自相矛盾（state=${drcState}, totalCount=${drcTotal}, violations=${drcViolations.length}）`
            : `[${boardName}] PCB DRC 未完整完成（exists=${pcbDrcFile.exists}, status=${drcStatus}, state=${drcState}, failedItems=${drcFailedItems}）`,
          evidence: `pcb-drc.json: loadError=${pcbDrcFile.error || 'none'}, errorCode=${pcbDrc?.errorCode || 'none'}, error=${pcbDrc?.error || pcbDrc?.incompleteError || 'none'}`,
          detail: '仅当 PCB DRC 文件存在、状态完整、failedItems=0、state="passed"、totalCount=0 且 violations=[] 时方可放行。',
          fix: '在客户端重跑完整 PCB DRC 并重新提取审查包。',
        });
      } else if (drcState === 'failed' || drcTotal > 0 || drcViolations.length > 0) {
        const firstV = drcViolations[0] || null;
        addBoardFinding({
          severity: 'P0',
          category: 'PCB_DRC',
          code: 'PCB_DRC_VIOLATIONS',
          title: `[${boardName}] PCB DRC 存在 ${Math.max(drcTotal, drcViolations.length)} 项违规`,
          evidence: `pcb-drc.json: totalCount=${drcTotal}, violations=${drcViolations.length}, groups=${JSON.stringify((pcbDrc.groups || []).slice(0, 6))}`,
          detail: 'PCB 设计规则检查未通过，存在间距、短路、开路或工艺违规。',
          fix: '逐条修复违规并在客户端重跑 checkDetailed 确认清零。',
          coord: extractViolationCoord(firstV),
        });
      }

      // 3c. Cross-verified Ratlines check (R2-04 missing file & R2-05 total/hasMore mismatch!)
      const ratItems = (ratlines && Array.isArray(ratlines.items)) ? ratlines.items : null;
      const ratMetaStatus = bEv.ratlines?.status;
      const ratObjStatus = (ratlines && ratlines.status) || null;
      const ratTotalMismatch = Boolean(ratlines && typeof ratlines.total === 'number' && ratItems && ratItems.length !== ratlines.total);
      const ratIncomplete = Boolean(
        !ratFile.exists
        || ratFile.error
        || !ratlines
        || !ratItems
        || ratMetaStatus !== 'COMPLETE' || ratObjStatus !== 'COMPLETE'
        || !Number.isSafeInteger(ratlines.total) || ratlines.truncated!==false || ratlines.hasMore!==false
        || (ratObjStatus && ratObjStatus !== 'COMPLETE')
        || ratlines.hasMore === true
        || ratlines.truncated === true
        || Boolean(ratlines.error)
        || ratTotalMismatch,
      );

      if (ratIncomplete) {
        addBoardFinding({
          severity: 'BLOCKER',
          category: 'RATLINES',
          code: 'RATLINES_INCOMPLETE_OR_FAILED',
          title: `[${boardName}] 飞线证据缺失、截断或计数矛盾（exists=${ratFile.exists}, status=${ratObjStatus || ratMetaStatus || 'missing'}）`,
          evidence: `ratlines.json: loadError=${ratFile.error || 'none'}, error=${ratlines?.error || 'none'}, items=${ratItems ? ratItems.length : 'null'}, total=${ratlines?.total ?? 'null'}, hasMore=${Boolean(ratlines?.hasMore)}, truncated=${Boolean(ratlines?.truncated)}`,
          detail: '无法证明板卡飞线已完整读取且数量为 0，拒绝放行。',
          fix: '在客户端完成飞线重算并重新提取全部飞线分页。',
        });
      } else if (ratItems.length > 0) {
        const byNet = new Map();
        for (const r of ratItems) {
          const n = r.net || '(unnamed)';
          if (!byNet.has(n)) byNet.set(n, []);
          byNet.get(n).push(r);
        }
        const sample = ratItems[0];
        addBoardFinding({
          severity: 'P0',
          category: 'RATLINES',
          code: 'UNROUTED_RATLINES',
          title: `[${boardName}] PCB 存在 ${ratItems.length} 条未布通飞线（涉及 ${byNet.size} 个网络）`,
          evidence: [...byNet.entries()].slice(0, 8).map(([n, arr]) => `${n}(${arr.length}条)`).join(', '),
          detail: '未布通飞线意味着电路物理断路。',
          fix: '补全全部未连走线或重建铺铜，直至飞线数为 0。',
          coord: sample && sample.start && Number.isFinite(sample.start.x) && Number.isFinite(sample.start.y)
            ? { x: sample.start.x, y: sample.start.y, space: 'pcb' }
            : null,
        });
      }

      // 3d. Decoupling pad distance check (tracks partial componentPads evidence)
      if (bEv.componentPads && bEv.componentPads.status === 'PARTIAL' && bEv.componentPads.failedComponents > 0) {
        addBoardFinding({
          severity: 'INFO',
          category: 'POWER_PI',
          code: 'COMPONENT_PADS_PARTIAL',
          confidence: 'MEDIUM',
          title: `[${boardName}] 有 ${bEv.componentPads.failedComponents} 个器件的封装焊盘坐标采集失败，去耦距离核验不完整`,
          evidence: `failedRefs=${JSON.stringify((bEv.componentPads.failedRefs || []).slice(0, 10))}`,
          detail: '部分器件缺失焊盘坐标，Stage 3 需结合 PCB 截图人工核对这些器件的去耦布局。',
          fix: '结合 PCB 高清截图复查上述器件的电源引脚去耦回路。',
        });
      }

      if (limits) {
        const capsOnPower=new Map();
        for(const c of effectiveSchParts.filter(p=>isCapacitorRef(p.ref)&&!isDnpPart(p))){
          const names=Object.values(c.pins||{}).map(pin=>String(pin?.net??pin).trim());
          if(!names.some(n=>classifyNet(n)==='ground')) continue;
          for(const n of names.filter(n=>classifyNet(n)==='power'))
            capsOnPower.set(n,[...(capsOnPower.get(n)||[]),c.ref]);
        }
        const compPads = Array.isArray(geom.componentPads) ? geom.componentPads : [];
        const pcbCompByRef = new Map((geom.components || []).filter((c) => c && c.designator).map((c) => [c.designator, c]));
        const padsByRef = new Map();
        for (const cp of compPads) {
          if (!cp || !cp.designator) continue;
          if (!padsByRef.has(cp.designator)) padsByRef.set(cp.designator, []);
          padsByRef.get(cp.designator).push(cp);
        }

        let decouplingFallbackWarned = false;
        for (const p of effectiveSchParts) {
          if (!needsIcDecoupling(p)) continue;
          const icPowerEntries = Object.entries(p.pins || {})
            .map(([pinNum, info]) => ({ pinNum, net: typeof info === 'string' ? info.trim() : String((info && info.net) || '').trim() }))
            .filter((x) => classifyNet(x.net) === 'power');
          const icPads = padsByRef.get(p.ref) || [];
          if (icPads.length > 0) {
            for (const { pinNum, net: pNet } of icPowerEntries) {
              const caps = capsOnPower.get(pNet) || [];
              if (caps.length === 0) continue;
              const icPad = icPads.find((cp) => String(cp.padNumber) === String(pinNum) && Number.isFinite(cp.x) && Number.isFinite(cp.y));
              if (!icPad) continue;
              let minDist = Infinity;
              let nearestCap = null;
              for (const cRef of caps) {
                const cPads = (padsByRef.get(cRef) || []).filter((cp) => cp.net === pNet && Number.isFinite(cp.x) && Number.isFinite(cp.y));
                for (const cPad of cPads) {
                  const d = Math.hypot(icPad.x - cPad.x, icPad.y - cPad.y);
                  if (d < minDist) { minDist = d; nearestCap = cRef; }
                }
              }
              if (Number.isFinite(minDist) && minDist > limits.maxDecouplingDistMil) {
                addBoardFinding({
                  severity: 'P1',
                  category: 'POWER_PI',
                  code: 'DECOUPLING_CAP_TOO_FAR',
                  title: `[${boardName}] ${p.ref}.${pinNum}(${pNet}) 焊盘距最近去耦电容 ${nearestCap} 偏远（${minDist.toFixed(0)} mil ≈ ${(minDist * 0.0254).toFixed(1)} mm）`,
                  evidence: `pad ${p.ref}.${pinNum}@(${icPad.x},${icPad.y}) -> ${nearestCap} dist=${minDist.toFixed(1)} mil (阈值 ${limits.maxDecouplingDistMil} mil)`,
                  detail: '去耦回路偏长会增加寄生电感并削弱高频退耦能力。',
                  fix: `在 ${p.ref}.${pinNum} 电源焊盘紧邻处配置/挪近 100 nF 陶瓷电容并就近打地过孔。`,
                  coord: { x: icPad.x, y: icPad.y, space: 'pcb' },
                });
              }
            }
          } else if (pcbCompByRef.has(p.ref) && icPowerEntries.length > 0) {
            if (!decouplingFallbackWarned) {
              decouplingFallbackWarned = true;
              addBoardFinding({
                severity: 'INFO',
                category: 'POWER_PI',
                code: 'DECOUPLING_NO_PAD_GEOMETRY',
                confidence: 'LOW',
                title: `[${boardName}] 缺少封装级焊盘坐标，去耦距离仅按器件中心初筛（需在 Stage 3 结合截图核验）`,
                evidence: `pcb-geometry.json: componentPads.length=0`,
                detail: '器件中心距不能替代真实焊盘到电容与地过孔的高频回路评估。',
                fix: '使用在线 extract-bundle.mjs 采集封装级 componentPads 并在 Stage 3 核查截图。',
              });
            }
            const pc = pcbCompByRef.get(p.ref);
            for (const pNet of new Set(icPowerEntries.map((x) => x.net))) {
              const caps = capsOnPower.get(pNet) || [];
              if (caps.length === 0) continue;
              let minDist = Infinity;
              let nearestCap = null;
              for (const cRef of caps) {
                const cc = pcbCompByRef.get(cRef);
                if (!cc || !Number.isFinite(cc.x) || !Number.isFinite(cc.y) || !Number.isFinite(pc.x) || !Number.isFinite(pc.y)) continue;
                const d = Math.hypot(pc.x - cc.x, pc.y - cc.y);
                if (d < minDist) { minDist = d; nearestCap = cRef; }
              }
              if (Number.isFinite(minDist) && minDist > limits.maxDecouplingDistMil) {
                addBoardFinding({
                  severity: 'P1',
                  category: 'POWER_PI',
                  code: 'DECOUPLING_CAP_TOO_FAR',
                  confidence: 'MEDIUM',
                  title: `[${boardName}] ${p.ref}(${pNet}) 距最近去耦电容 ${nearestCap} 中心距偏远（${minDist.toFixed(0)} mil ≈ ${(minDist * 0.0254).toFixed(1)} mm）`,
                  evidence: `center ${p.ref}@(${pc.x},${pc.y}) -> ${nearestCap} dist=${minDist.toFixed(1)} mil`,
                  detail: '去耦电容距离偏远，需核查焊盘与地回流路径。',
                  fix: `将 ${nearestCap} 或新增 100 nF 电容紧贴 ${p.ref} 电源焊盘放置并就近打地过孔。`,
                  coord: { x: pc.x, y: pc.y, space: 'pcb' },
                });
              }
            }
          }
        }

        // 3e. Three-tier JLCPCB DFM check (worst-element coord consistency + copper ARCs included!)
        const vias = Array.isArray(geom.vias) ? geom.vias : [];
        const capDrillVias = [];
        const econDrillVias = [];
        const capOuterVias = [];
        const econOuterVias = [];
        const capRingVias = [];
        const econRingVias = [];
        const recRingVias = [];

        for (const v of vias) {
          const drill = Number(v.holeDiameter);
          const outer = Number(v.diameter);
          if (Number.isFinite(drill) && drill > 0) {
            if (drill < limits.capabilityMinViaDrillMil - 0.05) capDrillVias.push(v);
            else if (drill < limits.economicMinViaDrillMil - 0.05) econDrillVias.push(v);
          }
          if (Number.isFinite(outer) && outer > 0) {
            if (outer < limits.capabilityMinViaOuterMil - 0.05) capOuterVias.push(v);
            else if (outer < limits.economicMinViaOuterMil - 0.05) econOuterVias.push(v);
          }
          if (Number.isFinite(drill) && Number.isFinite(outer) && drill > 0 && outer > 0) {
            const ring = (outer - drill) / 2;
            if (ring < limits.capabilityMinAnnularRingMil - 0.05) capRingVias.push({ ...v, ring });
            else if (ring < limits.economicMinAnnularRingMil - 0.05) econRingVias.push({ ...v, ring });
            else if (ring < limits.recAnnularRingMil - 0.05) recRingVias.push({ ...v, ring });
          }
        }

        if (capDrillVias.length > 0) {
          const { worst, worstVal } = pickWorstBy(capDrillVias, (v) => Number(v.holeDiameter));
          addBoardFinding({
            severity: 'P0',
            category: 'PCB_DFM_JLC',
            code: 'JLC_VIA_DRILL_BELOW_CAPABILITY',
            title: `[${boardName}] ${capDrillVias.length} 个过孔内径低于嘉立创公开制造能力下限（${limits.capabilityMinViaDrillMil} mil / 0.15 mm）`,
            evidence: `最小钻孔 ${worstVal.toFixed(2)} mil @ (${worst.x}, ${worst.y}) net=${worst.net || '(无)'}`,
            detail: '低于公开机械钻孔能力下限无法按常规 FR4 工艺制造。',
            fix: `将过孔内径增大至 >= ${limits.economicMinViaDrillMil} mil（经济档）或 >= ${limits.capabilityMinViaDrillMil} mil（对应高阶选项）。`,
            coord: Number.isFinite(worst.x) && Number.isFinite(worst.y) ? { x: worst.x, y: worst.y, space: 'pcb' } : null,
          });
        }
        if (econDrillVias.length > 0) {
          const { worst, worstVal } = pickWorstBy(econDrillVias, (v) => Number(v.holeDiameter));
          addBoardFinding({
            severity: 'P1',
            category: 'PCB_DFM_JLC',
            code: 'JLC_VIA_DRILL_BELOW_ECONOMIC',
            title: `[${boardName}] ${econDrillVias.length} 个过孔内径低于 ${copperLayers} 层 ${profileName} 经济下限（${limits.economicMinViaDrillMil} mil），可能需特殊选项/加价`,
            evidence: `最小钻孔 ${worstVal.toFixed(2)} mil @ (${worst.x}, ${worst.y})`,
            detail: '处于公开可制造区间但超出经济档免加价下限，需核对计价页工艺选项与板厚限制。',
            fix: `若走经济免费打样请放大至 >= ${limits.economicMinViaDrillMil} mil；若保留小孔请在计价页确认所选工艺与费用。`,
            coord: Number.isFinite(worst.x) && Number.isFinite(worst.y) ? { x: worst.x, y: worst.y, space: 'pcb' } : null,
          });
        }
        if (capOuterVias.length > 0) {
          const { worst, worstVal } = pickWorstBy(capOuterVias, (v) => Number(v.diameter));
          addBoardFinding({
            severity: 'P0',
            category: 'PCB_DFM_JLC',
            code: 'JLC_VIA_OUTER_BELOW_CAPABILITY',
            title: `[${boardName}] ${capOuterVias.length} 个过孔外径低于公开制造能力下限（${limits.capabilityMinViaOuterMil} mil / 0.25 mm）`,
            evidence: `最小外径 ${worstVal.toFixed(2)} mil @ (${worst.x}, ${worst.y})`,
            detail: '过孔外径低于公开最小外径，无法满足钻孔与电镀工艺。',
            fix: `增大过孔外径至 >= ${limits.recViaOuterMil} mil。`,
            coord: Number.isFinite(worst.x) && Number.isFinite(worst.y) ? { x: worst.x, y: worst.y, space: 'pcb' } : null,
          });
        }
        if (econOuterVias.length > 0) {
          const { worst, worstVal } = pickWorstBy(econOuterVias, (v) => Number(v.diameter));
          addBoardFinding({
            severity: 'P1',
            category: 'PCB_DFM_JLC',
            code: 'JLC_VIA_OUTER_BELOW_ECONOMIC',
            title: `[${boardName}] ${econOuterVias.length} 个过孔外径低于 ${copperLayers} 层 ${profileName} 经济下限（${limits.economicMinViaOuterMil} mil）`,
            evidence: `最小外径 ${worstVal.toFixed(2)} mil @ (${worst.x}, ${worst.y})`,
            detail: '外径偏小可能需选配高阶工艺或降低钻偏裕量。',
            fix: `建议放大过孔外径至 >= ${limits.recViaOuterMil} mil。`,
            coord: Number.isFinite(worst.x) && Number.isFinite(worst.y) ? { x: worst.x, y: worst.y, space: 'pcb' } : null,
          });
        }
        if (capRingVias.length > 0) {
          const { worst, worstVal } = pickWorstBy(capRingVias, (v) => v.ring);
          addBoardFinding({
            severity: 'P0',
            category: 'PCB_DFM_JLC',
            code: 'JLC_VIA_ANNULAR_RING_BELOW_CAPABILITY',
            title: `[${boardName}] ${capRingVias.length} 个过孔焊环低于公开制造底线（${limits.capabilityMinAnnularRingMil} mil）`,
            evidence: `最小焊环 ${worstVal.toFixed(2)} mil @ (${worst.x}, ${worst.y}) drill=${worst.holeDiameter}/outer=${worst.diameter}`,
            detail: '焊环过窄在钻孔公差下极易破孔断连。',
            fix: `放大过孔外径使焊环 (外径-内径)/2 >= ${limits.recAnnularRingMil} mil。`,
            coord: Number.isFinite(worst.x) && Number.isFinite(worst.y) ? { x: worst.x, y: worst.y, space: 'pcb' } : null,
          });
        }
        if (econRingVias.length > 0) {
          const { worst, worstVal } = pickWorstBy(econRingVias, (v) => v.ring);
          addBoardFinding({
            severity: 'P1',
            category: 'PCB_DFM_JLC',
            code: 'JLC_VIA_ANNULAR_RING_BELOW_ECONOMIC',
            title: `[${boardName}] ${econRingVias.length} 个过孔焊环低于经济工艺底线（${limits.economicMinAnnularRingMil} mil）`,
            evidence: `最小焊环 ${worstVal.toFixed(2)} mil @ (${worst.x}, ${worst.y}) drill=${worst.holeDiameter}/outer=${worst.diameter}`,
            detail: '0.05–0.075 mm 级窄焊环受特定板厚与高阶选项约束，经济工艺存在破孔风险。',
            fix: `放大过孔外径使焊环 >= ${limits.recAnnularRingMil} mil。`,
            coord: Number.isFinite(worst.x) && Number.isFinite(worst.y) ? { x: worst.x, y: worst.y, space: 'pcb' } : null,
          });
        }
        if (recRingVias.length > 0) {
          const { worstVal } = pickWorstBy(recRingVias, (v) => v.ring);
          addBoardFinding({
            severity: 'P2',
            category: 'PCB_DFM_JLC',
            code: 'JLC_VIA_ANNULAR_RING_TIGHT',
            title: `[${boardName}] ${recRingVias.length} 个过孔焊环低于推荐设计裕量（${limits.recAnnularRingMil} mil）`,
            evidence: `最小焊环 ${worstVal.toFixed(2)} mil`,
            detail: '满足基本工艺但设计裕量偏紧。',
            fix: `空间允许时建议将焊环加宽至 >= ${limits.recAnnularRingMil} mil。`,
          });
        }

        // Copper-only tracks + copper ARCs unified DFM check (R2-P1-06 / R2-17)
        const copperConductors = [
          ...(Array.isArray(geom.tracks) ? geom.tracks : []).map((t) => ({ ...t, kind: 'track' })),
          ...(Array.isArray(geom.arcs) ? geom.arcs : []).map((a) => ({ ...a, kind: 'arc' })),
        ].filter((t) => t && isCopperLayerId(t.layer));

        const capNarrow = [];
        const econNarrow = [];
        const thinPower = [];
        for (const t of copperConductors) {
          const w = Number(t.width);
          if (!Number.isFinite(w) || w <= 0) continue;
          if (w < limits.capabilityMinTrackMil - 0.05) capNarrow.push(t);
          else if (w < limits.economicMinTrackMil - 0.05) econNarrow.push(t);
          if (classifyNet(t.net) === 'power' && w < limits.minPowerTrackMil) thinPower.push(t);
        }

        if (capNarrow.length > 0) {
          const { worst, worstVal } = pickWorstBy(capNarrow, (t) => Number(t.width));
          addBoardFinding({
            severity: 'P0',
            category: 'PCB_DFM_JLC',
            code: 'JLC_TRACK_WIDTH_BELOW_CAPABILITY',
            title: `[${boardName}] ${capNarrow.length} 段铜走线/圆弧宽低于制造能力下限（${limits.capabilityMinTrackMil} mil）`,
            evidence: `最细铜${worst.kind === 'arc' ? '圆弧' : '走线'} ${worstVal.toFixed(2)} mil (layer=${worst.layer}, net=${worst.net || '(无)'}) @ (${worst.x1}, ${worst.y1})`,
            detail: '铜箔导体细于制造能力极限存在蚀刻断线风险。',
            fix: `将过细铜走线/圆弧加粗至 >= ${limits.recTrackMil} mil。`,
            coord: Number.isFinite(worst.x1) && Number.isFinite(worst.y1) ? { x: worst.x1, y: worst.y1, space: 'pcb' } : null,
          });
        }
        if (econNarrow.length > 0) {
          const { worst, worstVal } = pickWorstBy(econNarrow, (t) => Number(t.width));
          addBoardFinding({
            severity: 'P1',
            category: 'PCB_DFM_JLC',
            code: 'JLC_TRACK_WIDTH_BELOW_ECONOMIC',
            title: `[${boardName}] ${econNarrow.length} 段铜走线/圆弧低于 ${copperLayers} 层 ${profileName} 经济线宽（${limits.economicMinTrackMil} mil）`,
            evidence: `最细铜${worst.kind === 'arc' ? '圆弧' : '走线'} ${worstVal.toFixed(2)} mil (layer=${worst.layer}, net=${worst.net || '(无)'}) @ (${worst.x1}, ${worst.y1})`,
            detail: '细线宽可能触发工艺选配加价或降低蚀刻良率。',
            fix: `空间允许时建议加宽至 >= ${limits.recTrackMil} mil。`,
            coord: Number.isFinite(worst.x1) && Number.isFinite(worst.y1) ? { x: worst.x1, y: worst.y1, space: 'pcb' } : null,
          });
        }
        if (thinPower.length > 0) {
          const affected = [...new Set(thinPower.map((t) => t.net))];
          const { worst, worstVal } = pickWorstBy(thinPower, (t) => Number(t.width));
          addBoardFinding({
            severity: 'P1',
            category: 'POWER_PI',
            code: 'THIN_POWER_TRACKS',
            confidence: 'MEDIUM',
            title: `[${boardName}] 电源网络（${affected.slice(0, 5).join(', ')}）存在 ${thinPower.length} 段较细铜导体（< ${limits.minPowerTrackMil} mil）`,
            evidence: `最细电源铜线 ${worstVal.toFixed(2)} mil @ (${worst.x1}, ${worst.y1})`,
            detail: '需结合实际电流、铜厚与温升按 IPC-2152 核实载流与压降。',
            fix: '按各电源轨实际电流核算线宽并加宽或改用电源铜皮。',
            coord: Number.isFinite(worst.x1) && Number.isFinite(worst.y1) ? { x: worst.x1, y: worst.y1, space: 'pcb' } : null,
          });
        }

        // 3f. Differential pair check
        const diffNorm = normalizeDiffPairs(rules.differentialPairs);
        const netLengths = geom.netLengths || {};
        if (diffNorm.unparsed.length > 0) {
          addBoardFinding({
            severity: 'INFO',
            category: 'SIGNAL_SI',
            code: 'DIFF_PAIR_UNPARSED_ENTRIES',
            title: `[${boardName}] 有 ${diffNorm.unparsed.length} 条差分对规则格式未能自动解析`,
            evidence: JSON.stringify(diffNorm.unparsed.slice(0, 3)).slice(0, 200),
            detail: '不同客户端版本的差分对对象结构存在差异。',
            fix: '在客户端规则管理器中人工核验差分对等长。',
          });
        }
        for (const dp of diffNorm.items) {
          const lp = Number(netLengths[dp.positiveNet]);
          const ln = Number(netLengths[dp.negativeNet]);
          if (!Number.isFinite(lp) || !Number.isFinite(ln) || lp <= 0 || ln <= 0) {
            addBoardFinding({
              severity: 'INFO',
              category: 'SIGNAL_SI',
              code: 'DIFF_PAIR_LENGTH_UNAVAILABLE',
              title: `[${boardName}] 差分对 ${dp.name} 缺少有效网络长度数据（未验证等长）`,
              evidence: `${dp.positiveNet}=${netLengths[dp.positiveNet] ?? 'missing'}, ${dp.negativeNet}=${netLengths[dp.negativeNet] ?? 'missing'}`,
              detail: '未获取到完整线长数据，无法机械验证等长偏差。',
              fix: '确认差分对已布线并在客户端重新导出网络长度后复核。',
            });
          } else {
            const skew = Math.abs(lp - ln);
            if (skew > limits.diffPairSkewWarnMil) {
              addBoardFinding({
                severity: 'P1',
                category: 'SIGNAL_SI',
                code: 'DIFF_PAIR_LENGTH_SKEW',
                confidence: 'MEDIUM',
                title: `[${boardName}] 差分对 ${dp.name} 长度差 ${skew.toFixed(1)} mil 超出通用警戒值（${limits.diffPairSkewWarnMil} mil）`,
                evidence: `${dp.positiveNet}=${lp.toFixed(1)} mil vs ${dp.negativeNet}=${ln.toFixed(1)} mil (Δ=${skew.toFixed(1)} mil)`,
                detail: '请对照具体协议传播延迟与时序预算确认是否超标。',
                fix: '按协议允许偏斜在较短侧补偿绕线，并在换层处成对放置 GND 回流地孔。',
              });
            }
          }
        }
      }

      const boardFindings = findings.slice(boardStartIdx);
      const bCounts = { BLOCKER: 0, P0: 0, P1: 0, P2: 0, INFO: 0 };
      for (const f of boardFindings) if (bCounts[f.severity] !== undefined) bCounts[f.severity] += 1;
      const boardMarkers = boardFindings
        .filter((f) => (f.severity === 'BLOCKER' || f.severity === 'P0' || f.severity === 'P1') && f.coord && f.coord.space === 'pcb')
        .map((f) => ({
          type: 'circle',
          x: f.coord.x,
          y: f.coord.y,
          r: 80,
          _meta: { id: f.id, severity: f.severity, code: f.code, title: f.title },
        }));

      boardReports.push({
        boardKey, boardName, boardUuid, tabId: bm.tabId || null,
        schematicUuid: bm.schematicUuid || null,
        status: bm.status || 'COMPLETE',
        copperLayers,
        dfmSupported: layerInfo.supported,
        verdict: (bCounts.BLOCKER > 0 || bCounts.P0 > 0) ? 'BLOCKED' : (bCounts.P1 > 0 ? 'CONDITIONAL' : 'MECHANICAL_PASS_PENDING_STAGE2_STAGE3'),
        findingsCount: bCounts,
        markers: boardMarkers,
      });
    }
  }

  // =========================================================================
  // 4. KEY IC EXTRACTION & FINAL VERDICT
  // =========================================================================
  const keyIcs = (boardParts.length?boardParts:parts).filter(isKeyIcPart).map((p) => ({
    boardKey:p.boardKey, ref: p.ref, name: p.name, device: p.device, footprint: p.footprint, lcsc: p.lcsc, mpn: p.mpn,
    pinCount: Object.keys(p.pins || {}).length,
    pins: Object.entries(p.pins || {})
      .sort((a, b) => {
        const na = Number(a[0]);
        const nb = Number(b[0]);
        if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
        return String(a[0]).localeCompare(String(b[0]));
      })
      .map(([num, info]) => ({
        pin: num,
        schPinName: (typeof info === 'object' && info && info.name) || '',
        net: typeof info === 'string' ? info.trim() : String((info && info.net) || '').trim(),
        noConnected: typeof info === 'object' && info ? Boolean(info.noConnected || info.namedNc) : false,
      })),
  }));

  const counts = { BLOCKER: 0, P0: 0, P1: 0, P2: 0, INFO: 0 };
  for (const f of findings) if (counts[f.severity] !== undefined) counts[f.severity] += 1;

  let mechanicalVerdict;
  if (counts.BLOCKER > 0 || counts.P0 > 0) {
    mechanicalVerdict = 'BLOCKED';
  } else if (scope === 'sch-only') {
    mechanicalVerdict = 'SCH_ONLY_NOT_FOR_TAPE_OUT';
  } else if (counts.P1 > 0 || keyIcs.length > 0) {
    mechanicalVerdict = 'CONDITIONAL_PENDING_STAGE2_STAGE3';
  } else {
    mechanicalVerdict = 'MECHANICAL_PASS_PENDING_MANUAL_SIGN_OFF';
  }

  return {
    schema: 'lceda-mechanical-audit/2',
    runId: meta.runId || null,
    auditedAt: new Date().toISOString(),
    projectName: meta.projectName || 'Unknown',
    projectUuid: meta.projectUuid || null,
    editorVersion: meta.editorVersion || null,
    source: meta.source || 'unknown',
    scope,
    profile: { name: profileName, meta: JLC_PROFILES[profileName].meta },
    excludedBoards,
    stats: {
      schematicPages: `${meta.loadedSchematicPages ?? 0}/${meta.totalSchematicPages ?? 0}`,
      parts: parts.length,
      nets: allNetNames.length,
      powerNets: powerNets.length,
      groundNets: groundNets.length,
      keyIcCount: keyIcs.length,
      auditedBoards: boardReports.length,
      totalBoardsInBundle: rawBoards.length,
    },
    powerTreeSummary: { powerNets, groundNets },
    counts,
    mechanicalVerdict,
    boardReports,
    findings,
    keyIcs,
  };
}

export function renderAuditMarkdown(report) {
  const lines = [
    `# Stage 1 确定性机械审计摘要 — ${escapeMdCell(report.projectName)}`,
    '',
    `- **Run ID**：\`${report.runId || 'N/A'}\` | **来源**：\`${report.source}\` | **范围**：\`${report.scope}\` | **工艺基线**：\`${report.profile.name}\`（${report.profile.meta.source}, ${report.profile.meta.verifiedDate}）`,
    `- **统计**：原理图页 \`${report.stats.schematicPages}\` | 器件 \`${report.stats.parts}\` | 网络 \`${report.stats.nets}\` | 关键 IC \`${report.stats.keyIcCount}\` | 已审 PCB \`${report.stats.auditedBoards}/${report.stats.totalBoardsInBundle}\``,
    `- **分级计数**：\`BLOCKER: ${report.counts.BLOCKER}\` | \`P0: ${report.counts.P0}\` | \`P1: ${report.counts.P1}\` | \`P2: ${report.counts.P2}\` | \`INFO: ${report.counts.INFO}\``,
    `- **Stage 1 预检结论**：**\`${report.mechanicalVerdict}\`**`,
    '',
  ];
  if (report.excludedBoards && report.excludedBoards.length > 0) {
    lines.push(`> **未纳入本次审计的 PCB**：${report.excludedBoards.map((b) => `${b.name}(${b.uuid || 'no-uuid'})`).join(', ')}`);
    lines.push('');
  }
  if (report.boardReports.length > 0) {
    lines.push('## 各板卡独立结论', '');
    lines.push('| 板卡名称 | Board UUID | 铜层 | 状态 | BLOCKER | P0 | P1 | 结论 |');
    lines.push('| :--- | :--- | :--- | :--- | ---: | ---: | ---: | :--- |');
    for (const br of report.boardReports) {
      lines.push(`| ${escapeMdCell(br.boardName)} | \`${escapeMdCell(br.boardUuid || '-')}\` | ${br.copperLayers ?? '未知'} | ${br.status} | ${br.findingsCount.BLOCKER} | ${br.findingsCount.P0} | ${br.findingsCount.P1} | \`${br.verdict}\` |`);
    }
    lines.push('');
  }
  lines.push('## 检出问题与阻塞明细', '');
  if (report.findings.length === 0) {
    lines.push('未检出机械预检问题。请继续完成 Stage 2 原厂 Datasheet 逐脚核对与 Stage 3 Layout/SI/PI/DFM 双证据审查。');
  } else {
    for (const f of report.findings) {
      lines.push(`### [${f.id}] (${f.severity} / ${f.category} / ${f.code} / 置信度:${f.confidence}) ${f.title}`);
      if (f.boardKey) lines.push(`- **目标板卡**：${f.boardKey} (${f.boardUuid || 'no-uuid'})`);
      lines.push(`- **证据锚点**：${f.evidence}`);
      lines.push(`- **机理说明**：${f.detail}`);
      lines.push(`- **建议措施**：${f.fix}`);
      lines.push('');
    }
  }
  return `${lines.join('\n')}\n`;
}

export function renderPinMatrixSkeleton(report) {
  const lines = [
    `# Stage 2 核心器件原厂 Datasheet 逐脚核对矩阵骨架 — ${escapeMdCell(report.projectName)}`,
    '',
    '> 填写规范：逐脚对照**原厂 Datasheet**补全 `Pin Name (Datasheet)`、`Spec Requirement`、`实测连接判断` 与 `Status`（`PASS` / `FAIL` / `RISK` / `UNVERIFIED`）。无原厂手册时严禁凭经验标 `PASS`，必须保留 `UNVERIFIED`。',
    '',
  ];
  if (report.keyIcs.length === 0) {
    lines.push('_未自动识别到核心 IC，请人工复核器件清单。_');
    return `${lines.join('\n')}\n`;
  }
  for (const ic of report.keyIcs) {
    lines.push(`## ${escapeMdCell((ic.boardKey || "SCH")+" / "+ic.ref)} — \`${escapeMdCell(ic.device || ic.name || 'Unknown')}\`（LCSC: \`${escapeMdCell(ic.lcsc || '未填写')}\`，封装: \`${escapeMdCell(ic.footprint || '未填写')}\`，引脚数: ${ic.pinCount}）`);
    lines.push('- **原厂 Datasheet 来源**：`<请填入手册文件名、版本/Rev、页码与引脚表号；缺失请标明并维持 UNVERIFIED>`', '');
    lines.push('| Pin# | Pin Name (Datasheet) | Pin Name (SCH) | Connected Net | Spec Requirement | 实测连接判断 | Status |');
    lines.push('| :--- | :--- | :--- | :--- | :--- | :--- | :--- |');
    for (const pin of ic.pins) {
      const netDisplay = pin.net ? `\`${escapeMdCell(pin.net)}\`` : (pin.noConnected ? '`NC (已标)`' : '**`(悬空未标 NC)`**');
      lines.push(`| ${escapeMdCell(pin.pin)} | _待核对_ | ${escapeMdCell(pin.schPinName || '-')} | ${netDisplay} | _待填手册要求_ | _待判断_ | \`UNVERIFIED\` |`);
    }
    lines.push('');
  }
  return `${lines.join('\n')}\n`;
}

export function runAuditToDir(bundleDir, outDir, opts = {}) {
  const bundle = loadBundleFromDir(bundleDir);
  const report = auditBundle(bundle, opts);
  const absOut = path.resolve(outDir);
  fs.mkdirSync(absOut, { recursive: true });

  const lastRun=readJsonStrictOptional(path.join(absOut,'mechanical-audit.json')).data?.runId;
  fs.writeFileSync(path.join(absOut, 'mechanical-audit.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(absOut, 'mechanical-audit.md'), renderAuditMarkdown(report), 'utf8');
  fs.writeFileSync(path.join(absOut, 'datasheet-pin-matrix-skeleton.md'), renderPinMatrixSkeleton(report), 'utf8');

  // Clean stale marker artifacts from previous runs before emitting current board markers (R2 P2 fix)
  const markersDir = path.join(absOut, 'markers');
  fs.mkdirSync(markersDir, { recursive: true });
  if (fs.lstatSync(markersDir).isSymbolicLink()) throw Error('Unsafe markers directory');
  for (const f of fs.readdirSync(markersDir)) {
    if (f.endsWith('.json')) {
      const file=path.join(markersDir,f);
      if(!fs.lstatSync(file).isFile()) continue;
      const prior=readJsonStrictOptional(file).data;
      if(['lceda-markers/1','lceda-markers-detail/1'].includes(prior?.schema) && prior.runId && prior.runId===lastRun && prior.target)
        fs.unlinkSync(file);
    }
  }

  const markerFiles = [];
  for (const br of report.boardReports) {
    // R2-24: enforce containment so malicious boardKey with `..` can NEVER escape markersDir
    const shapePath = assertPathWithin(markersDir, path.join(markersDir, `${br.boardKey}.json`), `marker file (${br.boardKey})`);
    const detailPath = assertPathWithin(markersDir, path.join(markersDir, `${br.boardKey}-detail.json`), `marker detail (${br.boardKey})`);
    if(fs.existsSync(shapePath)||fs.existsSync(detailPath)) throw Error('Marker name occupied: '+br.boardKey);
    const target = {
      projectUuid: report.projectUuid || null,
      documentUuid: br.boardUuid || null,
      boardName: br.boardName,
      unit: 'mil',
      // Do NOT save a potentially stale tabId as primary locator; lceda-ctl resolves live tabId from documentUuid
    };
    const shapes = br.markers.map(({ type, x, y, r }) => ({ type, x, y, r }));
    fs.writeFileSync(shapePath, `${JSON.stringify({ schema: 'lceda-markers/1', runId: report.runId, target, markers: shapes }, null, 2)}\n`, 'utf8');
    fs.writeFileSync(detailPath, `${JSON.stringify({ schema: 'lceda-markers-detail/1', runId: report.runId, target, items: br.markers }, null, 2)}\n`, 'utf8');
    markerFiles.push({ boardKey: br.boardKey, shapePath, detailPath, count: shapes.length });
  }

  return { outDir: absOut, report, markerFiles };
}

function printUsage() {
  process.stderr.write([
    'Usage: node audit-bundle.mjs --bundle <bundleDir> --out <auditDir> [--scope full|sch-only] [--layers 2|4|6] [--profile jlc-basic|jlc-advanced] [--board <uuid|name>]',
    '',
  ].join('\n'));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.bundle || !args.out) {
    printUsage();
    process.exitCode = args.help ? 0 : 2;
  } else {
    try {
      const { outDir, report, markerFiles } = runAuditToDir(String(args.bundle), String(args.out), {
        scope: args.scope ? String(args.scope) : 'full',
        layers: args.layers !== undefined ? String(args.layers) : undefined,
        profile: args.profile ? String(args.profile) : 'jlc-basic',
        board: args.board && args.board !== true ? String(args.board) : undefined,
      });
      process.stdout.write(`${JSON.stringify({
        ok: true,
        value: {
          outDir,
          runId: report.runId,
          mechanicalVerdict: report.mechanicalVerdict,
          counts: report.counts,
          auditedBoards: report.boardReports.length,
          keyIcCount: report.keyIcs.length,
          markerFiles,
        },
      }, null, 2)}\n`);
    } catch (err) {
      process.stdout.write(`${JSON.stringify({
        ok: false,
        error: { code: err.code || 'AUDIT_ERROR', message: String(err && err.message || err) },
      }, null, 2)}\n`);
      process.exitCode = 1;
    }
  }
}
