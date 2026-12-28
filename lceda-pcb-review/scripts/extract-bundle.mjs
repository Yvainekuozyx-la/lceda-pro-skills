#!/usr/bin/env node
/**
 * extract-bundle.mjs — Dual-source structured review bundle extractor (schema: lceda-review-bundle/2).
 *
 * Round 3 production hardening:
 * - Online extraction uses `invokeReadOnlyScript()` + `ensureClientVersionGate()` (zero trust bypass)
 * - Mid-capture focus drift checks (`__assertStillActive`) before/after every critical async step
 * - Exposes verified `focusRestore` result in returned payload and `meta.json`
 * - Multi-board schematic association via `DMT_Board.getAllBoardsInfo()` (per-board `sch-netlist.json` when boards own distinct schematics)
 * - Per-component footprint pad failure tracking (`padFetchFailedCount` -> degrades `componentPads` to PARTIAL)
 * - V3 log decoder strictly distinguishes official deletion `||""` from truncated/corrupt lines (`bodyRaw === ''` -> parseError, never deletes live record; any parseError degrades evidence to PARTIAL)
 * - Preserves multi-pad same-number PCB conflicts (`physicalPads` + `pcbNetlist.anomalies.pinNetConflicts`)
 * - Detects cross-device duplicate designators even when pin numbers do not overlap (R2-12)
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const BUNDLE_SCHEMA = 'lceda-review-bundle/2';

export function parseArgs(argv) {
  const out = { _: [], __presentFlags: new Set() };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const eq = a.indexOf('=');
    if (eq > 2) {
      const k = a.slice(2, eq);
      out.__presentFlags.add(k);
      out[k] = a.slice(eq + 1);
      continue;
    }
    const k = a.slice(2);
    out.__presentFlags.add(k);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) { out[k] = true; continue; }
    out[k] = next;
    i += 1;
  }
  return out;
}

export function parseStrictBool(raw, flagName, defaultVal = false) {
  if (raw === undefined || raw === null) return defaultVal;
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') {
    const s = raw.trim().toLowerCase();
    if (s === 'true' || s === '1') return true;
    if (s === 'false' || s === '0') return false;
  }
  throw Object.assign(new Error(`Invalid boolean for --${flagName}: ${JSON.stringify(raw)}`), { code: 'INVALID_BOOL_FLAG' });
}

export function parseJsonText(rawText, label = 'JSON') {
  const cleaned = String(rawText || '').replace(/^\uFEFF/, '').trim();
  if (!cleaned) throw Object.assign(new Error(`${label} is empty`), { code: 'EMPTY_JSON' });
  try {
    return JSON.parse(cleaned);
  } catch (err) {
    throw Object.assign(new Error(`Invalid ${label}: ${err.message}`), { code: 'INVALID_JSON' });
  }
}

export function refSortKey(ref) {
  const m = /^([A-Za-z_]+)(\d+)(.*)$/.exec(String(ref || ''));
  if (!m) return [String(ref || ''), Number.MAX_SAFE_INTEGER, ''];
  return [m[1].toUpperCase(), Number(m[2]), m[3] || ''];
}

export function compareRefs(a, b) {
  const ka = refSortKey(a);
  const kb = refSortKey(b);
  if (ka[0] !== kb[0]) return ka[0] < kb[0] ? -1 : 1;
  if (ka[1] !== kb[1]) return ka[1] - kb[1];
  return ka[2] < kb[2] ? -1 : (ka[2] > kb[2] ? 1 : 0);
}

export function sanitizeKey(name, fallback = 'board') {
  const s = String(name || fallback).replace(/[^A-Za-z0-9._-]+/g, '_').replace(/\.+/g, '.').replace(/^[._]+|[._]+$/g, '').slice(0, 64);
  if (!s || s === '.' || s === '..') return fallback;
  return s;
}

function normalizeDeviceIdentity(props) {
  return String(props.DeviceName || props.Device || props.Name || '').trim().toUpperCase();
}

/**
 * Normalize raw JLCEDA JSON netlist + optional schematic component/pin metadata.
 * Detects:
 * - Duplicate designators with overlapping pins OR mismatched device/part identity (R2-12)
 * - Same (ref, pin) connected to conflicting nets (`anomalies.pinNetConflicts`)
 */
function netlistFlag(value,fallback){
  if(value==null||value==='')return fallback;
  const token=String(value).trim().toLowerCase();
  if(['1','true','yes','是'].includes(token))return true;
  if(['0','false','no','否'].includes(token))return false;
  throw Error('Unknown netlist flag '+token);
}

export function normalizeJlcedaNetlist(raw, schMeta = {}) {
  const byRef = new Map();
  const parts = [];
  const duplicateRefdes = [];
  const pinNetConflicts = [];
  const seenRefUnits = new Map(); // ref -> Array<{ uid, subPartName, deviceIdent, pinSet }>

  const metaByRef = new Map();
  for (const c of (schMeta.components || [])) {
    if (!c || !c.designator) continue;
    const prev = metaByRef.get(c.designator);
    if (!prev) {
      metaByRef.set(c.designator, { ...c, pins: { ...(c.pins || {}) } });
    } else {
      metaByRef.set(c.designator, {
        ...prev,
        ...c,
        name: prev.name || c.name,
        supplierId: prev.supplierId || c.supplierId,
        manufacturerId: prev.manufacturerId || c.manufacturerId,
        pins: { ...prev.pins, ...(c.pins || {}) },
      });
    }
  }

  const componentsObj = (raw && raw.components && typeof raw.components === 'object') ? raw.components : {};
  for (const [uid, c] of Object.entries(componentsObj)) {
    const props = (c && c.props) || {};
    const ref = props.Designator || props.designator || null;
    if (!ref) continue;
    const pinMap = (c && c.pinInfoMap) || {};
    const incomingPins = new Set(Object.keys(pinMap).map(String));
    const subPartName = props.SubPartName || props.subPartName || null;
    const deviceIdent = normalizeDeviceIdentity(props);

    if (!seenRefUnits.has(ref)) {
      seenRefUnits.set(ref, [{ uid, subPartName, deviceIdent, pinSet: incomingPins }]);
    } else {
      const units = seenRefUnits.get(ref);
      const overlappingPins = [];
      let deviceMismatch = false;
      for (const u of units) {
        for (const p of incomingPins) {
          if (u.pinSet.has(p)) overlappingPins.push(p);
        }
        if (u.deviceIdent && deviceIdent && u.deviceIdent !== deviceIdent) {
          deviceMismatch = true;
        }
      }
      if (overlappingPins.length > 0 || deviceMismatch || (incomingPins.size === 0 && units.length > 0)) {
        duplicateRefdes.push({
          ref,
          uids: [...units.map((u) => u.uid), uid],
          overlappingPins: [...new Set(overlappingPins)].sort(),
          reason: overlappingPins.length > 0
            ? 'overlapping_pins'
            : deviceMismatch
              ? `mismatched_device_identity(${units[0].deviceIdent} vs ${deviceIdent})`
              : 'empty_duplicate_unit',
        });
      }
      units.push({ uid, subPartName, deviceIdent, pinSet: incomingPins });
    }

    const meta = metaByRef.get(ref) || {};
    let part = byRef.get(ref);
    if (!part) {
      part = {
        ref,
        name: props.Name || meta.name || null,
        device: props.DeviceName || props.Device || props.Name || meta.name || null,
        footprint: props.FootprintName || props.Footprint || null,
        lcsc: props['Supplier Part'] || props.LCSC || meta.supplierId || null,
        mpn: props['Manufacturer Part'] || meta.manufacturerId || null,
        addIntoBom: netlistFlag(meta.addIntoBom ?? props.AddIntoBom ?? props['Add into BOM'],true),
        addIntoPcb: netlistFlag(meta.addIntoPcb ?? props.AddIntoPcb ?? props['Convert to PCB'],true),
        pins: {},
      };
      byRef.set(ref, part);
      parts.push(part);
    } else {
      if (!part.name && props.Name) part.name = props.Name;
      if (!part.footprint && props.FootprintName) part.footprint = props.FootprintName;
      if (!part.lcsc && props['Supplier Part']) part.lcsc = props['Supplier Part'];
      if (!part.mpn && props['Manufacturer Part']) part.mpn = props['Manufacturer Part'];
    }

    for (const [rawNum, info] of Object.entries(pinMap)) {
      const num = String(rawNum);
      const metaPin = (meta.pins && meta.pins[num]) || {};
      const net = String((info && info.net) || '').trim();
      const pinName = String((info && (info.name || info.pinName)) || metaPin.name || '');
      const explicitNoConn = netlistFlag(info?.noConnected,false) || netlistFlag(metaPin.noConnected,false);
      const namedNc = /^(NC|DNC)$/i.test(net);
      const existing = part.pins[num];

      if (existing) {
        if (existing.net !== net && (existing.net || net)) {
          let conflict = pinNetConflicts.find((x) => x.ref === ref && x.pin === num);
          if (!conflict) {
            conflict = { ref, pin: num, nets: [existing.net] };
            pinNetConflicts.push(conflict);
          }
          if (!conflict.nets.includes(net)) conflict.nets.push(net);
        }
        part.pins[num] = {
          net: existing.net || net,
          name: existing.name || pinName,
          noConnected: existing.noConnected || explicitNoConn,
          namedNc: existing.namedNc || namedNc,
          hasConflict: existing.hasConflict || existing.net !== net,
        };
      } else {
        part.pins[num] = {
          net,
          name: pinName,
          noConnected: explicitNoConn,
          namedNc,
          hasConflict: false,
        };
      }
    }
  }

  for (const [ref, meta] of metaByRef.entries()) {
    if (byRef.has(ref)) {
      const part = byRef.get(ref);
      for (const [rawNum, mp] of Object.entries(meta.pins || {})) {
        const num = String(rawNum);
        if (!part.pins[num]) {
          part.pins[num] = { net: '', name: String(mp.name || ''), noConnected: netlistFlag(mp.noConnected,false), namedNc: false, hasConflict: false };
        } else {
          if (!part.pins[num].name && mp.name) part.pins[num].name = String(mp.name);
          if (mp.noConnected) part.pins[num].noConnected = true;
        }
      }
      continue;
    }
    if (meta.componentType && /flag|port|drawing|non_electrical/i.test(String(meta.componentType))) continue;
    if (!meta.pins || Object.keys(meta.pins).length === 0) continue;
    const pinsOut = {};
    for (const [num, mp] of Object.entries(meta.pins)) {
      pinsOut[String(num)] = { net: '', name: String(mp.name || ''), noConnected: netlistFlag(mp.noConnected,false), namedNc: false, hasConflict: false };
    }
    const part = {
      ref,
      name: meta.name || null,
      device: meta.name || null,
      footprint: null,
      lcsc: meta.supplierId || null,
      mpn: meta.manufacturerId || null,
      addIntoBom: netlistFlag(meta.addIntoBom,true),
      addIntoPcb: netlistFlag(meta.addIntoPcb,true),
      pins: pinsOut,
    };
    byRef.set(ref, part);
    parts.push(part);
  }

  parts.sort((a, b) => compareRefs(a.ref, b.ref));

  const netsMap = new Map();
  for (const part of parts) {
    for (const [num, pInfo] of Object.entries(part.pins)) {
      if (!pInfo.net) continue;
      if (!netsMap.has(pInfo.net)) netsMap.set(pInfo.net, new Set());
      netsMap.get(pInfo.net).add(`${part.ref}.${num}`);
    }
  }
  const nets = {};
  for (const netName of [...netsMap.keys()].sort()) {
    nets[netName] = [...netsMap.get(netName)].sort();
  }

  return {
    version: (raw && raw.version) || null,
    projectId: (raw && raw.projectId) || null,
    parts,
    nets,
    anomalies: { duplicateRefdes, pinNetConflicts },
    stats: {
      parts: parts.length,
      pins: parts.reduce((acc, p) => acc + Object.keys(p.pins).length, 0),
      nets: Object.keys(nets).length,
      duplicateRefdesCount: duplicateRefdes.length,
      pinNetConflictCount: pinNetConflicts.length,
    },
  };
}

/**
 * Official V3 incremental log decoder per <JLCEDA_PRO_INSTALL_DIR>/docs/easyeda-format.md (R2-P0-05 fixed).
 * - Official deletion MUST be an explicit JSON empty string `||""` (optionally followed by trailing `|`).
 * - A truncated line with missing body after `||` (`bodyRaw === ''`) is a CORRUPT record:
 *   counted in `parseErrorCount` and NEVER interpreted as a valid deletion!
 */
export function parseV3LogDocument(text) {
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/);
  let currentClient = '';
  let docType = null;
  let docUuid = null;
  let deletedDoc = false;
  let parseErrorCount = 0;
  const parseErrors = [];

  const merged = new Map();
  let order = 0;

  const compareClient = (a, b) => {
    const sa = String(a ?? '');
    const sb = String(b ?? '');
    if (sa === sb) return 0;
    return sa < sb ? -1 : 1;
  };

  for (let lineNo = 0; lineNo < lines.length; lineNo += 1) {
    const trimmed = lines[lineNo].trim();
    if (!trimmed) continue;

    const sepIdx = trimmed.indexOf('||');
    if (sepIdx < 0) {
      const stripped = trimmed.endsWith('|') ? trimmed.slice(0, -1).trim() : trimmed;
      try {
        const obj = JSON.parse(stripped);
        if (obj && typeof obj === 'object') {
          if (obj.type === 'DELETE_DOC') deletedDoc = true;
          if (obj.type === 'DOCHEAD' || obj.type === 'DOCTYPE') {
            if (obj.client !== undefined) currentClient = String(obj.client);
            if (obj.docType) docType = String(obj.docType);
            if (obj.uuid) docUuid = String(obj.uuid);
          }
          continue;
        }
      } catch (_) {}
      parseErrorCount += 1;
      if (parseErrors.length < 20) parseErrors.push({ line: lineNo + 1, reason: 'Missing `||` delimiter' });
      continue;
    }

    const headRaw = trimmed.slice(0, sepIdx).trim();
    const afterSep = trimmed.slice(sepIdx + 2).trim();
    const hadTrailingPipe = afterSep.endsWith('|');
    const bodyRaw = hadTrailingPipe ? afterSep.slice(0, -1).trim() : afterSep;

    let head;
    try {
      head = JSON.parse(headRaw);
    } catch (e) {
      parseErrorCount += 1;
      if (parseErrors.length < 20) parseErrors.push({ line: lineNo + 1, reason: `Invalid head JSON: ${e.message}` });
      continue;
    }

    if (!head || typeof head !== 'object' || !head.type) {
      parseErrorCount += 1;
      if (parseErrors.length < 20) parseErrors.push({ line: lineNo + 1, reason: 'Record head missing `type`' });
      continue;
    }

    let body;
    if (bodyRaw === '') {
      // Real JLCEDA Pro / easyeda-eprj3 .epcb2 files emit `|||` (empty body WITH explicit trailing `|`
      // record terminator) for empty/cleared NET & RULE_SELECTOR entries. Only a line lacking the
      // trailing `|` terminator (`||` at EOF/EOL) is treated as truncated/corrupt (R2-14).
      if (hadTrailingPipe) {
        body = '';
      } else {
        parseErrorCount += 1;
        if (parseErrors.length < 20) parseErrors.push({ line: lineNo + 1, reason: 'Truncated record: missing body after `||` (official deletion requires explicit `""` or terminated `|||`)' });
        continue;
      }
    } else {
      try {
        body = JSON.parse(bodyRaw);
      } catch (e) {
        parseErrorCount += 1;
        if (parseErrors.length < 20) parseErrors.push({ line: lineNo + 1, reason: `Invalid body JSON: ${e.message}` });
        continue;
      }
    }

    const type = String(head.type);
    if (type === 'DELETE_DOC') {
      deletedDoc = true;
      continue;
    }
    if (type === 'DOCHEAD' || type === 'DOCTYPE') {
      if (head.client !== undefined) currentClient = String(head.client);
      if (body && typeof body === 'object') {
        if (body.client !== undefined) currentClient = String(body.client);
        if (body.docType) docType = String(body.docType);
        if (body.uuid) docUuid = String(body.uuid);
      }
      continue;
    }

    // Official deletion is explicit empty string `""` (or null only when valid JSON null)
    const isDeleted = body === '';
    if (!isDeleted && (!body || typeof body !== 'object')) {
      parseErrorCount += 1;
      if (parseErrors.length < 20) parseErrors.push({ line: lineNo + 1, reason: `Unexpected non-object body type (${typeof body})` });
      continue;
    }

    const rawId = head.id;
    const canonicalId = rawId === undefined || rawId === null
      ? `__anon_${order}`
      : (typeof rawId === 'string' ? rawId : JSON.stringify(rawId));
    const key = `${type}::${canonicalId}`;
    const ticket = Number.isFinite(Number(head.ticket)) ? Number(head.ticket) : 0;
    const client = head.client !== undefined ? String(head.client) : currentClient;
    order += 1;

    const prev = merged.get(key);
    if (!prev) {
      merged.set(key, { head, body, ticket, client, deleted: isDeleted, order });
    } else if (ticket > prev.ticket) {
      merged.set(key, { head, body, ticket, client, deleted: isDeleted, order });
    } else if (ticket === prev.ticket) {
      const cmp = compareClient(client, prev.client);
      if (cmp < 0 || (cmp === 0 && order >= prev.order)) {
        merged.set(key, { head, body, ticket, client, deleted: isDeleted, order });
      }
    }
  }

  if (deletedDoc) {
    return { deletedDoc: true, docType, docUuid, records: [], parseErrorCount, parseErrors };
  }

  const activeRecords = [];
  for (const entry of merged.values()) {
    if (!entry.deleted && entry.body && typeof entry.body === 'object') {
      activeRecords.push({ head: entry.head, body: entry.body, ticket: entry.ticket, client: entry.client });
    }
  }
  return { deletedDoc: false, docType, docUuid, records: activeRecords, parseErrorCount, parseErrors };
}

export function decodePadNetRecord(record) {
  const head = record.head || {};
  const body = record.body || {};
  let idArr = null;
  if (Array.isArray(head.id)) {
    idArr = head.id;
  } else if (typeof head.id === 'string' && head.id.trim().startsWith('[')) {
    try {
      const parsed = JSON.parse(head.id);
      if (Array.isArray(parsed)) idArr = parsed;
    } catch (_) {}
  }

  if (idArr && idArr[0] === 'PAD_NET' && idArr.length >= 3) {
    return {
      componentId: String(idArr[1] ?? ''),
      padNumber: String(idArr[2] ?? ''),
      padId: String(idArr[3] ?? ''),
      net: String(body.padNet ?? body.net ?? '').trim(),
      padLen: Number.isFinite(Number(body.padLen)) ? Number(body.padLen) : null,
      propagationDelay: Number.isFinite(Number(body.propagationDelay)) ? Number(body.propagationDelay) : null,
      format: 'official-keyed-id',
    };
  }

  const componentId = String(body.componentId ?? body.parentId ?? '');
  const padNumber = String(body.padNumber ?? body.padNum ?? body.pinNumber ?? '');
  const net = String(body.padNet ?? body.net ?? '').trim();
  if (componentId && padNumber) {
    return {
      componentId,
      padNumber,
      padId: String(body.padId ?? ''),
      net,
      padLen: Number.isFinite(Number(body.padLen)) ? Number(body.padLen) : null,
      propagationDelay: Number.isFinite(Number(body.propagationDelay)) ? Number(body.propagationDelay) : null,
      format: 'legacy-body-fields',
    };
  }
  return null;
}

export function buildOnlineExtractScript(runtimeHelpers, opts = {}) {
  const includeScreenshots = opts.includeScreenshots !== false;
  return `
${runtimeHelpers}
const INCLUDE_SHOTS = ${JSON.stringify(includeScreenshots)};
const projectReady = await __safe(() => eda.dmt_Project.waitForReady());
const initialFocus = await __captureInitialFocus();
let payload = null;
let fatalError = null;

try {
  const env = {
    isClient: await __safe(() => eda.sys_Environment.isClient()),
    isHalfOfflineMode: await __safe(() => eda.sys_Environment.isHalfOfflineMode()),
    version: await __safe(() => eda.sys_Environment.getEditorCurrentVersion(false)),
    semanticVersion: await __safe(() => eda.sys_Environment.getEditorCurrentVersion(true)),
  };
  const project = await __safe(() => eda.dmt_Project.getCurrentProjectInfo());
  const projectUuid = (project.ok && project.data && project.data.uuid) || null;
  const boardsInfoRes = await __safe(() => eda.dmt_Board.getAllBoardsInfo());
  const pagesRes = await __safe(() => eda.dmt_Schematic.getAllSchematicPagesInfo());
  const pcbsRes = await __safe(() => eda.dmt_Pcb.getAllPcbsInfo());

  const boardLinks = (boardsInfoRes.ok && Array.isArray(boardsInfoRes.data))
    ? boardsInfoRes.data.map((b) => ({
        boardName: b.name || null,
        pcbUuid: (b.pcb && b.pcb.uuid) || null,
        pcbName: (b.pcb && b.pcb.name) || null,
        schematicUuid: (b.schematic && b.schematic.uuid) || null,
        schematicName: (b.schematic && b.schematic.name) || null,
        pageUuids: (b.schematic && Array.isArray(b.schematic.page)) ? b.schematic.page.map((p) => p.uuid) : [],
      }))
    : [];

  const pages = pagesRes.ok && Array.isArray(pagesRes.data) ? pagesRes.data : [];
  const pcbs = pcbsRes.ok && Array.isArray(pcbsRes.data) ? pcbsRes.data : [];

  let loadedPages = 0;
  const pageReports = [];
  const schOverlaps = [];
  const schScreenshots = [];

  for (let idx = 0; idx < pages.length; idx += 1) {
    const p = pages[idx];
    try {
      await __activateAndVerify(p.uuid, projectUuid, 30000);
      const ov = await __safe(() => eda.sch_Document.checkComponentOverlaps());
      await __assertStillActive(p.uuid, projectUuid, 'sch_overlaps_' + (idx + 1));
      schOverlaps.push({ page: p.name, uuid: p.uuid, result: ov });
      if (INCLUDE_SHOTS) {
        const shot = await __safe(async () => __toBase64(await eda.sch_ManufactureData.getPngFile(p.name || ('sch_' + (idx + 1)), { width: 1600 })));
        await __assertStillActive(p.uuid, projectUuid, 'sch_shot_' + (idx + 1));
        schScreenshots.push({ page: p.name || ('sch_' + (idx + 1)), uuid: p.uuid, shot });
      }
      loadedPages += 1;
      pageReports.push({ index: idx + 1, name: p.name, uuid: p.uuid, parentSchematicUuid: p.parentSchematicUuid || null, status: 'COMPLETE' });
    } catch (e) {
      pageReports.push({ index: idx + 1, name: p.name, uuid: p.uuid, parentSchematicUuid: p.parentSchematicUuid || null, status: 'FAILED', code: e && e.code || null, error: String(e && e.message || e) });
    }
  }

  const schComponents = [];
  let schConsistent = { ok: false, error: 'no schematic pages' };
  let schNetlistRaw = { ok: false, error: 'no schematic pages' };
  let schDrc = { ok: false, error: 'no schematic pages' };
  let bomCsv = { ok: false, error: 'not exported' };
  const perSchematicNetlists = {};

  if (pages.length > 0 && loadedPages === pages.length) {
    schConsistent = await __safe(() => eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 30000 }));
    const compsRes = await __safe(() => eda.sch_PrimitiveComponent.getAll(undefined, true));
    if (compsRes.ok && Array.isArray(compsRes.data)) {
      for (const c of compsRes.data) {
        const id = c.getState_PrimitiveId ? c.getState_PrimitiveId() : null;
        const pins = {};
        if (id) {
          const pinsRes = await __safe(() => eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(id));
          if (pinsRes.ok && Array.isArray(pinsRes.data)) {
            for (const pin of pinsRes.data) {
              const pnum = pin.getState_PinNumber ? String(pin.getState_PinNumber()) : null;
              if (!pnum) continue;
              pins[pnum] = {
                name: pin.getState_PinName ? String(pin.getState_PinName()) : '',
                noConnected: Boolean(pin.getState_NoConnected && pin.getState_NoConnected()),
                pinType: pin.getState_pinType ? pin.getState_pinType() : null,
              };
            }
          }
        }
        schComponents.push({
          id,
          designator: c.getState_Designator ? c.getState_Designator() : null,
          name: c.getState_Name ? c.getState_Name() : null,
          componentType: c.getState_ComponentType ? c.getState_ComponentType() : null,
          x: c.getState_X ? c.getState_X() : null,
          y: c.getState_Y ? c.getState_Y() : null,
          rotation: c.getState_Rotation ? c.getState_Rotation() : null,
          supplierId: c.getState_SupplierId ? c.getState_SupplierId() : null,
          manufacturerId: c.getState_ManufacturerId ? c.getState_ManufacturerId() : null,
          manufacturer: c.getState_Manufacturer ? c.getState_Manufacturer() : null,
          addIntoBom: c.getState_AddIntoBom ? c.getState_AddIntoBom() : true,
          addIntoPcb: c.getState_AddIntoPcb ? c.getState_AddIntoPcb() : true,
          pins,
        });
      }
    }

    schNetlistRaw = await __safe(async () => {
      const f = await eda.sch_ManufactureData.getNetlistFile('review_netlist', 'JLCEDA');
      if (f) return await f.text();
      return await eda.sch_Netlist.getNetlist('JLCEDA');
    });
    schDrc = await __safe(() => eda.sch_Drc.check(true, false, true));
    bomCsv = await __safe(async () => {
      const f = await eda.sch_ManufactureData.getBomFile('review_bom', 'csv');
      return f ? await f.text() : null;
    });

    // For multi-board projects with distinct schematics, capture each schematic's own netlist
    const distinctSchUuids = [...new Set(boardLinks.map((b) => b.schematicUuid).filter(Boolean))];
    if (distinctSchUuids.length > 1) {
      for (const sUuid of distinctSchUuids) {
        const repPage = pages.find((p) => p.parentSchematicUuid === sUuid);
        if (!repPage) continue;
        try {
          await __activateAndVerify(repPage.uuid, projectUuid, 30000);
          perSchematicNetlists[sUuid] = await __safe(async () => {
            const f = await eda.sch_ManufactureData.getNetlistFile('board_sch_netlist', 'JLCEDA');
            return f ? await f.text() : await eda.sch_Netlist.getNetlist('JLCEDA');
          });
          await __assertStillActive(repPage.uuid, projectUuid, 'per_sch_netlist');
        } catch (e) {
          perSchematicNetlists[sUuid] = { ok: false, error: String(e && e.message || e), code: e && e.code || null };
        }
      }
    }
  }

  const pcbBundles = [];
  for (let i = 0; i < pcbs.length; i += 1) {
    const pcb = pcbs[i];
    const link = boardLinks.find((b) => b.pcbUuid === pcb.uuid) || null;
    try {
      const activated = await __activateAndVerify(pcb.uuid, projectUuid, 30000);
      const tabId = activated.tabId;

      await __assertStillActive(pcb.uuid, projectUuid, 'before_pcb_netlist');
      const pcbNetlistRaw = await __safe(() => eda.pcb_Net.getNetlist('JLCEDA'));
      await __assertStillActive(pcb.uuid, projectUuid, 'after_pcb_netlist');

      const allNets = await __safe(() => eda.pcb_Net.getAllNets());
      const stackup = await __safe(() => eda.pcb_Layer.getStackup());
      const layers = await __safe(() => eda.pcb_Layer.getAllLayers());
      await __assertStillActive(pcb.uuid, projectUuid, 'after_pcb_stackup');

      const rules = {
        currentRuleConfig: await __safe(() => eda.pcb_Drc.getCurrentRuleConfiguration()),
        netRules: await __safe(() => eda.pcb_Drc.getNetRules()),
        netClasses: await __safe(() => eda.pcb_Drc.getAllNetClasses()),
        differentialPairs: await __safe(() => eda.pcb_Drc.getAllDifferentialPairs()),
        equalLengthGroups: await __safe(() => eda.pcb_Drc.getAllEqualLengthNetGroups()),
      };
      await __assertStillActive(pcb.uuid, projectUuid, 'after_pcb_rules');

      const pcbDrc = await __runDetailedPcbDrc(pcb.uuid, projectUuid);
      if (pcbDrc.errorCode === 'FOCUS_DRIFT_DETECTED' || pcbDrc.errorCode === 'PROJECT_DRIFT_DETECTED') {
        throw Object.assign(new Error(pcbDrc.error), { code: pcbDrc.errorCode });
      }

      const ratlines = await __collectAllRatlines(pcb.uuid, projectUuid);
      if (ratlines.code === 'FOCUS_DRIFT_DETECTED' || ratlines.code === 'PROJECT_DRIFT_DETECTED') {
        throw Object.assign(new Error(ratlines.error), { code: ratlines.code });
      }

      await __assertStillActive(pcb.uuid, projectUuid, 'before_pcb_geometry');
      const components = [];
      const componentPads = [];
      let padFetchSuccessCount = 0;
      let padFetchFailedCount = 0;
      const padFetchFailedRefs = [];

      const compsRes = await __safe(() => eda.pcb_PrimitiveComponent.getAll());
      if (compsRes.ok && Array.isArray(compsRes.data)) {
        for (const c of compsRes.data) {
          const compId = c.getState_PrimitiveId ? c.getState_PrimitiveId() : null;
          const designator = c.getState_Designator ? c.getState_Designator() : null;
          components.push({
            id: compId,
            designator,
            name: c.getState_Name ? c.getState_Name() : null,
            layer: c.getState_Layer ? c.getState_Layer() : null,
            x: c.getState_X ? c.getState_X() : null,
            y: c.getState_Y ? c.getState_Y() : null,
            rotation: c.getState_Rotation ? c.getState_Rotation() : null,
            locked: c.getState_PrimitiveLock ? c.getState_PrimitiveLock() : false,
            addIntoBom: c.getState_AddIntoBom ? c.getState_AddIntoBom() : true,
            supplierId: c.getState_SupplierId ? c.getState_SupplierId() : null,
            manufacturerId: c.getState_ManufacturerId ? c.getState_ManufacturerId() : null,
          });
          if (compId) {
            const cPadsRes = await __safe(() => eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(compId));
            if (cPadsRes.ok && Array.isArray(cPadsRes.data)) {
              padFetchSuccessCount += 1;
              for (const cp of cPadsRes.data) {
                componentPads.push({
                  componentId: compId,
                  designator,
                  padId: cp.getState_PrimitiveId ? cp.getState_PrimitiveId() : null,
                  padNumber: cp.getState_PadNumber ? String(cp.getState_PadNumber()) : null,
                  net: cp.getState_Net ? String(cp.getState_Net()) : '',
                  layer: cp.getState_Layer ? cp.getState_Layer() : null,
                  x: cp.getState_X ? cp.getState_X() : null,
                  y: cp.getState_Y ? cp.getState_Y() : null,
                  hole: cp.getState_Hole ? cp.getState_Hole() : null,
                });
              }
            } else {
              padFetchFailedCount += 1;
              padFetchFailedRefs.push(designator || compId);
            }
          }
        }
      }

      const pads = [];
      const padsRes = await __safe(() => eda.pcb_PrimitivePad.getAll());
      if (padsRes.ok && Array.isArray(padsRes.data)) {
        for (const pad of padsRes.data) {
          pads.push({
            id: pad.getState_PrimitiveId ? pad.getState_PrimitiveId() : null,
            padNumber: pad.getState_PadNumber ? String(pad.getState_PadNumber()) : null,
            net: pad.getState_Net ? String(pad.getState_Net()) : '',
            layer: pad.getState_Layer ? pad.getState_Layer() : null,
            x: pad.getState_X ? pad.getState_X() : null,
            y: pad.getState_Y ? pad.getState_Y() : null,
            hole: pad.getState_Hole ? pad.getState_Hole() : null,
          });
        }
      }

      const tracks = [];
      const boardOutline = [];
      const linesRes = await __safe(() => eda.pcb_PrimitiveLine.getAll());
      if (linesRes.ok && Array.isArray(linesRes.data)) {
        for (const ln of linesRes.data) {
          const layer = ln.getState_Layer ? ln.getState_Layer() : null;
          const item = {
            net: ln.getState_Net ? String(ln.getState_Net()) : '',
            layer,
            x1: ln.getState_StartX ? ln.getState_StartX() : null,
            y1: ln.getState_StartY ? ln.getState_StartY() : null,
            x2: ln.getState_EndX ? ln.getState_EndX() : null,
            y2: ln.getState_EndY ? ln.getState_EndY() : null,
            width: ln.getState_LineWidth ? ln.getState_LineWidth() : null,
          };
          if (layer === 11) boardOutline.push(item);
          else tracks.push(item);
        }
      }

      const arcs = [];
      if (eda.pcb_PrimitiveArc && typeof eda.pcb_PrimitiveArc.getAll === 'function') {
        const arcsRes = await __safe(() => eda.pcb_PrimitiveArc.getAll());
        if (arcsRes.ok && Array.isArray(arcsRes.data)) {
          for (const a of arcsRes.data) {
            arcs.push({
              net: a.getState_Net ? String(a.getState_Net()) : '',
              layer: a.getState_Layer ? a.getState_Layer() : null,
              x1: a.getState_StartX ? a.getState_StartX() : null,
              y1: a.getState_StartY ? a.getState_StartY() : null,
              width: a.getState_LineWidth ? a.getState_LineWidth() : null,
            });
          }
        }
      }

      const vias = [];
      const viasRes = await __safe(() => eda.pcb_PrimitiveVia.getAll());
      if (viasRes.ok && Array.isArray(viasRes.data)) {
        for (const v of viasRes.data) {
          vias.push({
            id: v.getState_PrimitiveId ? v.getState_PrimitiveId() : null,
            net: v.getState_Net ? String(v.getState_Net()) : '',
            x: v.getState_X ? v.getState_X() : null,
            y: v.getState_Y ? v.getState_Y() : null,
            holeDiameter: v.getState_HoleDiameter ? v.getState_HoleDiameter() : null,
            diameter: v.getState_Diameter ? v.getState_Diameter() : null,
            viaType: v.getState_ViaType ? v.getState_ViaType() : null,
          });
        }
      }

      const pours = [];
      const poursRes = await __safe(() => eda.pcb_PrimitivePour.getAll());
      if (poursRes.ok && Array.isArray(poursRes.data)) {
        for (const p of poursRes.data) {
          const region = p.getCopperRegion ? await __safe(() => p.getCopperRegion()) : null;
          const hasRegion = region?.ok ? Boolean(region.data) : null;
          const fills = hasRegion ? await __safe(async () => (await region.data.getState_PourFills()).map(f=>({
            path: f.path.getSourceStrictComplex ? f.path.getSourceStrictComplex() : f.path.complexPolygon,
            width: f.lineWidth, solid: f.fill
          }))) : null;
          pours.push({
            id: p.getState_PrimitiveId ? p.getState_PrimitiveId() : null,
            net: p.getState_Net ? String(p.getState_Net()) : '',
            layer: p.getState_Layer ? p.getState_Layer() : null,
            name: p.getState_PourName ? p.getState_PourName() : '',
            fillMethod: p.getState_PourFillMethod ? p.getState_PourFillMethod() : null,
            hasCopperRegion: hasRegion, fills: fills?.ok ? fills.data : null,
          });
        }
      }

      const strings = [];
      const strRes = await __safe(() => eda.pcb_PrimitiveString.getAll());
      if (strRes.ok && Array.isArray(strRes.data)) {
        for (const s of strRes.data) {
          strings.push({
            layer: s.getState_Layer ? s.getState_Layer() : null,
            x: s.getState_X ? s.getState_X() : null,
            y: s.getState_Y ? s.getState_Y() : null,
            text: s.getState_Text ? s.getState_Text() : '',
            fontSize: s.getState_FontSize ? s.getState_FontSize() : null,
            lineWidth: s.getState_LineWidth ? s.getState_LineWidth() : null,
          });
        }
      }

      await __assertStillActive(pcb.uuid, projectUuid, 'after_pcb_geometry');

      if (!bomCsv.ok || !bomCsv.data) {
        const pcbBom = await __safe(async () => {
          const f = await eda.pcb_ManufactureData.getBomFile('review_bom', 'csv');
          return f ? await f.text() : null;
        });
        if (pcbBom.ok && pcbBom.data) bomCsv = pcbBom;
      }

      let screenshot = null;
      if (INCLUDE_SHOTS) {
        screenshot = await __safe(async () => {
          try { await eda.pcb_Document.zoomToBoardOutline(); } catch (_) {}
          await new Promise((r) => setTimeout(r, 400));
          await __assertStillActive(pcb.uuid, projectUuid, 'before_pcb_shot');
          return __toBase64(await eda.dmt_EditorControl.getCurrentRenderedAreaImage(tabId));
        });
      }

      pcbBundles.push({
        status: 'COMPLETE',
        name: pcb.name,
        uuid: pcb.uuid,
        tabId,
        boardName: link ? link.boardName : null,
        schematicUuid: link ? link.schematicUuid : null,
        pcbNetlistRaw,
        allNets,
        stackup,
        layers,
        rules,
        pcbDrc,
        ratlines,
        padFetchSummary: { success: padFetchSuccessCount, failed: padFetchFailedCount, failedRefs: padFetchFailedRefs },
        geometry: { components, componentPads, pads, tracks, arcs, boardOutline, vias, pours, strings },
        screenshot,
      });
    } catch (e) {
      pcbBundles.push({
        status: 'FAILED',
        name: pcb.name,
        uuid: pcb.uuid,
        boardName: link ? link.boardName : null,
        schematicUuid: link ? link.schematicUuid : null,
        errorCode: (e && e.code) || 'BOARD_EXTRACTION_FAILED',
        error: String(e && e.message || e),
      });
    }
  }

  payload = {
    extractedAt: new Date().toISOString(),
    projectReady,
    env,
    project,
    boardLinks,
    totalSchematicPages: pages.length,
    loadedSchematicPages: loadedPages,
    pageReports,
    schConsistent,
    schComponents,
    schOverlaps,
    schNetlistRaw,
    perSchematicNetlists,
    schDrc,
    bomCsv,
    schScreenshots,
    pcbBundles,
  };
} catch (e) {
  fatalError = e;
} finally {
  const focusRestore = await __restoreInitialFocus(initialFocus);
  if (payload) payload.focusRestore = focusRestore;
}
if (fatalError) throw fatalError;
return payload;
`;
}

function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

function isCopperLayerId(layerId) {
  const id = Number(layerId);
  return id === 1 || id === 2 || (id >= 15 && id <= 44);
}

/**
 * Split embedded V3 documents before resolving local primitive IDs.
 */
export function documents(raw) {
  const blocks=[];
  let current=[];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const sep=line.indexOf('||');
    if (sep>0 && /"type"\s*:\s*"(?:DOCHEAD|DOCTYPE)"/.test(line.slice(0,sep)) && current.length) {
      blocks.push(parseV3LogDocument(current.join('\n')));
      current=[];
    }
    current.push(line);
  }
  if (current.length) blocks.push(parseV3LogDocument(current.join('\n')));
  return blocks;
}

function canvasOrigin(records) {
  const canvas=records.filter(r=>r.head.type==='CANVAS');
  const p=canvas[0]?.body;
  if (canvas.length!==1 || ![p.originX,p.originY].every(Number.isFinite)) return null;
  return {xMil:p.originX,yMil:p.originY,source:'V3 CANVAS'};
}

export function resolvePads(components, records, footprints, mapping, devices=new Map()) {
  const pads=[], unresolved=[], viaIds=new Map();
  for (const c of components) {
    const links=records.filter(r=>r.head.type==='ATTR' && r.body.parentId===c.id && r.body.key==='Footprint');
    const deviceLinks=records.filter(r=>r.head.type==='ATTR' && r.body.parentId===c.id && r.body.key==='Device');
    const device=deviceLinks.length===1 && devices.get(deviceLinks[0].body.value);
    const meta=device && !device.deletedDoc && !device.parseErrorCount && device.records.filter(r=>r.head.type==='META');
    const fallback=meta?.length===1 && meta[0].body.attributes?.Footprint;
    const fp=footprints.get(links.length===1?links[0].body.value:links.length===0 && fallback);
    const numbers=mapping.get(c.id);
    const defs=fp?.records?.filter(r=>r.head.type==='PAD')??[];
    const pending=[];
    let reason;
    if (!fp || fp.parseErrorCount || fp.deletedDoc || !defs.length) reason='FOOTPRINT';
    else if (![1,2].includes(c.layer) || !c.designator || ![c.x,c.y,c.rotation].every(Number.isFinite)) reason='TRANSFORM';
    else {
      const angle=c.rotation*Math.PI/180;
      const cos=Math.cos(angle), sin=Math.sin(angle);
      for (const {head,body:p} of defs) {
        const num=String(p.num??'');
        const match=numbers?.get(num)?.filter(e=>e.padId===String(head.id));
        if (!num || match?.length!==1 || ![p.centerX,p.centerY].every(Number.isFinite) ||
            ![1,12].includes(p.layerId) ||
            [p.padOffsetX??0,p.padOffsetY??0].some(x=>!Number.isFinite(x) || Math.abs(x)>0.02)) {
          reason='PAD_MAPPING_OR_OFFSET';
          break;
        }
        // Mirror footprint-local Y before applying the board rotation.
        const localY=c.layer===2?-p.centerY:p.centerY;
        pending.push({componentId:c.id,designator:c.designator,padId:c.id+head.id,
          padNumber:num,net:match[0].net,layer:p.layerId===12?12:c.layer,
          x:c.x+cos*p.centerX-sin*localY,y:c.y+sin*p.centerX+cos*localY});
      }
      const vias=new Set(fp.records.filter(r=>r.head.type==='VIA').map(r=>String(r.head.id)));
      viaIds.set(c.id,vias);
      if (numbers && [...numbers.values()].flat().filter(e=>!vias.has(e.padId)).length!==pending.length)
        reason??='PAD_COUNT';
    }
    if (reason) unresolved.push({ref:c.designator,reason});
    else pads.push(...pending);
  }
  return {pads,unresolved,viaIds};
}

export function extractFromEprj3(projectDir, outDir) {
  const absProj = path.resolve(projectDir);
  if (!fs.existsSync(absProj)) {
    throw Object.assign(new Error(`Project directory not found: ${absProj}`), { code: 'PROJECT_NOT_FOUND' });
  }
  const runId = crypto.randomUUID ? crypto.randomUUID() : `run-${Date.now()}`;
  const files = walkFiles(absProj);
  const eschFiles = files.filter((f) => /\.esch2$/i.test(f));
  const epcbFiles = files.filter((f) => /\.epcb2$/i.test(f));
  const eprjIndex = files.find((f) => /\.eprj3$/i.test(f)) || null;

  let activeEschCount = 0;
  let totalSchParseErrors = 0;
  const eschComponents = [];
  for (const esch of eschFiles) {
    const parsed = parseV3LogDocument(fs.readFileSync(esch, 'utf8'));
    totalSchParseErrors += parsed.parseErrorCount;
    if (parsed.deletedDoc) continue;
    activeEschCount += 1;
    const compMap = new Map();
    for (const rec of parsed.records) {
      if (rec.head.type === 'COMPONENT') {
        compMap.set(String(rec.head.id), {
          id: String(rec.head.id),
          designator: rec.body.designator || rec.body.Designator || null,
          name: rec.body.name || rec.body.deviceName || null,
          supplierId: rec.body.supplierId || null,
          manufacturerId: rec.body.manufacturerId || null,
        });
      }
    }
    for (const rec of parsed.records) {
      if (rec.head.type === 'ATTR' && rec.body.parentId) {
        const c = compMap.get(String(rec.body.parentId));
        if (!c) continue;
        const val = rec.body.val ?? rec.body.value;
        if (rec.body.key === 'Designator' && val) c.designator = String(val);
        if (rec.body.key === 'Name' && val) c.name = String(val);
        if ((rec.body.key === 'Supplier Part' || rec.body.key === 'LCSC') && val) c.supplierId = String(val);
      }
    }
    eschComponents.push(...compMap.values());
  }

  let schNetlist = {
    parts: [],
    nets: {},
    anomalies: { duplicateRefdes: [], pinNetConflicts: [] },
    stats: { parts: 0, pins: 0, nets: 0, duplicateRefdesCount: 0, pinNetConflictCount: 0 },
  };
  let schNetlistEvidence = {
    status: 'NOT_RUN',
    reason: 'No pre-exported netlist.json found; offline .esch2 parser does not reconstruct wire topology.',
  };

  const candidateNetlist = [
    path.join(absProj, 'netlist.json'),
    path.join(absProj, 'review', 'netlist.json'),
  ].find((f) => fs.existsSync(f));

  if (candidateNetlist) {
    try {
      const parsedNet = parseJsonText(fs.readFileSync(candidateNetlist, 'utf8'), candidateNetlist);
      if (parsedNet && parsedNet.components && typeof parsedNet.components === 'object') {
        schNetlist = normalizeJlcedaNetlist(parsedNet);
        schNetlistEvidence = { status: 'COMPLETE', sourceFile: candidateNetlist };
      } else if (parsedNet && Array.isArray(parsedNet.parts) && parsedNet.nets) {
        const parts = parsedNet.parts.map((p) => {
          const pins = {};
          for (const [k, v] of Object.entries(p.pins || {})) {
            if (typeof v === 'string') {
              const net = v.trim();
              pins[String(k)] = { net, name: '', noConnected: /^(NC|DNC)$/i.test(net), namedNc: /^(NC|DNC)$/i.test(net), hasConflict: false };
            } else {
              const net = String((v && v.net) || '').trim();
              pins[String(k)] = {
                net,
                name: String((v && v.name) || ''),
                noConnected: Boolean((v && v.noConnected) || /^(NC|DNC)$/i.test(net)),
                namedNc: /^(NC|DNC)$/i.test(net),
                hasConflict: false,
              };
            }
          }
          return {
            ref: p.ref,
            name: p.name || null,
            device: p.device || p.name || null,
            footprint: p.footprint || null,
            lcsc: p.lcsc || null,
            mpn: p.mpn || null,
            addIntoBom: p.addIntoBom !== undefined ? p.addIntoBom : true,
            addIntoPcb: p.addIntoPcb !== undefined ? p.addIntoPcb : true,
            pins,
          };
        });
        parts.sort((a, b) => compareRefs(a.ref, b.ref));
        const netsMap = new Map();
        for (const p of parts) {
          for (const [pinNum, info] of Object.entries(p.pins)) {
            if (!info.net) continue;
            if (!netsMap.has(info.net)) netsMap.set(info.net, new Set());
            netsMap.get(info.net).add(`${p.ref}.${pinNum}`);
          }
        }
        const nets = Object.fromEntries([...netsMap.keys()].sort().map((k) => [k, [...netsMap.get(k)].sort()]));
        schNetlist = {
          parts,
          nets,
          anomalies: { duplicateRefdes: [], pinNetConflicts: [] },
          stats: { parts: parts.length, pins: parts.reduce((a, p) => a + Object.keys(p.pins).length, 0), nets: Object.keys(nets).length, duplicateRefdesCount: 0, pinNetConflictCount: 0 },
        };
        schNetlistEvidence = { status: 'COMPLETE', sourceFile: candidateNetlist };
      }
    } catch (e) {
      schNetlistEvidence = { status: 'FAILED', reason: e.message, sourceFile: candidateNetlist };
    }
  }

  const absOut = path.resolve(outDir);
  fs.mkdirSync(absOut,{recursive:true});
  if(fs.readdirSync(absOut).length) throw Error('Use a new empty bundle directory');
  const writeJson = (rel, obj) => {
    const fp = path.join(absOut, rel);
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    fs.writeFileSync(fp, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
  };

  const boardsMeta = [];
  let boardIdx = 0;
  const externalFootprints=files.filter(f=>/\.(?:efoo2|edev2)$/i.test(f)).flatMap(f=>documents(fs.readFileSync(f,'utf8')));
  for (const epcb of epcbFiles) {
    const docs=documents(fs.readFileSync(epcb,'utf8'));
    const boards=docs.filter(x=>x.docType==='PCB');
    if (boards.length>1) throw Error('Multiple PCB documents in one board file');
    const parsed=boards[0]??(docs.length===1 && !docs[0].docType ? docs[0] : null);
    if (!parsed) throw Error('Missing PCB document');
    const footprints=new Map(), devices=new Map();
    for (const doc of [...docs,...externalFootprints]) {
      if (doc.docType==='DEVICE' && doc.docUuid)
        devices.set(doc.docUuid,devices.has(doc.docUuid)?null:doc);
      if (doc.docType==='FOOTPRINT' && doc.docUuid)
        footprints.set(doc.docUuid,footprints.has(doc.docUuid)?null:doc);
    }
    if (parsed.deletedDoc) continue;
    boardIdx += 1;
    const baseName = path.basename(epcb, path.extname(epcb));
    const boardUuid = parsed.docUuid || `offline-pcb-${boardIdx}-${sanitizeKey(baseName)}`;
    const boardKey = `${String(boardIdx).padStart(2, '0')}-${sanitizeKey(baseName)}`;
    const boardRelDir = `boards/${boardKey}`;

    const compIdToRef = new Map();
    const components = [];
    // Preserve ALL physical pads per (componentId, padNumber) so multi-pad same-number conflicts are NEVER overwritten! (R2-P0-04)
    const padEntriesByComp = new Map(); // componentId -> Map<padNum, Array<{ padId, net }>>
    const tracks = [];
    const arcs = [];
    const labels=new Map(parsed.records.filter(r=>r.head.type==='ATTR' && r.body.key==='Designator')
      .map(r=>[String(r.body.parentId),r.body.value??r.body.val]));
    const boardOutline = [];
    const vias = [];
    const pours = [];
    const strings = [];

    for (const rec of parsed.records) {
      const type = rec.head.type;
      const b = rec.body;
      if (type === 'COMPONENT') {
        const cid = String(rec.head.id ?? '');
        const ref = b.designator || b.Designator || labels.get(cid) || null;
        if (cid && ref) compIdToRef.set(cid, String(ref));
        components.push({
          id: cid || null,
          designator: ref ? String(ref) : null,
          name: b.name || b.deviceName || null,
          layer: b.layerId ?? b.layer ?? null,
          x: b.x ?? null,
          y: b.y ?? null,
          rotation: b.angle ?? b.rotation ?? null,
          locked: Boolean(b.locked),
          addIntoBom: b.addIntoBom !== undefined ? Boolean(b.addIntoBom) : true,
          supplierId: b.supplierId || null,
        });
      } else if (type === 'LINE') {
        const layer = b.layerId ?? b.layer ?? null;
        const item = {
          net: String(b.net || ''),
          layer,
          x1: b.x1 ?? b.startX ?? null,
          y1: b.y1 ?? b.startY ?? null,
          x2: b.x2 ?? b.endX ?? null,
          y2: b.y2 ?? b.endY ?? null,
          width: b.width ?? b.lineWidth ?? null,
        };
        if (Number(layer) === 11) boardOutline.push(item);
        else if (isCopperLayerId(layer) || layer !== null) tracks.push(item);
      } else if (type === 'ARC') {
        const layer = b.layerId ?? b.layer ?? null;
        arcs.push({
          net: String(b.net || ''),
          layer,
          x1: b.startX ?? b.x1 ?? null,
          y1: b.startY ?? b.y1 ?? null,
          width: b.width ?? b.lineWidth ?? null,
        });
      } else if (type === 'VIA') {
        vias.push({
          id: rec.head.id || null,
          net: String(b.net || ''),
          x: b.x ?? null,
          y: b.y ?? null,
          holeDiameter: b.holeDiameter ?? b.drill ?? null,
          diameter: b.diameter ?? b.outerDiameter ?? null,
        });
      } else if (type === 'POUR') {
        pours.push({ id: rec.head.id || null, net: String(b.net || ''), layer: b.layerId ?? b.layer ?? null, name: b.name || '' });
      } else if (type === 'STRING') {
        strings.push({ layer: b.layerId ?? b.layer ?? null, x: b.x ?? null, y: b.y ?? null, text: b.text || '', fontSize: b.fontSize ?? null, lineWidth: b.lineWidth ?? null });
      }
    }

    for (const rec of parsed.records) {
      if (rec.head.type === 'ATTR' && rec.body.parentId && rec.body.key === 'Designator') {
        const pid = String(rec.body.parentId);
        const ref = rec.body.val ?? rec.body.value;
        if (ref) {
          compIdToRef.set(pid, String(ref));
          const comp = components.find((c) => c.id === pid);
          if (comp && !comp.designator) comp.designator = String(ref);
        }
      }
    }

    for (const rec of parsed.records) {
      if (rec.head.type !== 'PAD_NET') continue;
      const decoded = decodePadNetRecord(rec);
      if (!decoded || !decoded.componentId || !decoded.padNumber) continue;
      if (!padEntriesByComp.has(decoded.componentId)) padEntriesByComp.set(decoded.componentId, new Map());
      const byPadNum = padEntriesByComp.get(decoded.componentId);
      if (!byPadNum.has(decoded.padNumber)) byPadNum.set(decoded.padNumber, []);
      byPadNum.get(decoded.padNumber).push({ padId: decoded.padId, net: decoded.net });
    }

    // V3 also stores footprint vias as PAD_NET entries. They are not package pins.
    const resolved=resolvePads(components,parsed.records,footprints,padEntriesByComp,devices);
    const pcbPartsMap = new Map();
    const pcbNetsSet = new Map();
    const dupPcbRefdes = [];
    const pcbPinNetConflicts = [];

    for (const comp of components) {
      if (!comp.designator) continue;
      if (pcbPartsMap.has(comp.designator)) {
        dupPcbRefdes.push({ ref: comp.designator, componentIds: [pcbPartsMap.get(comp.designator)._compId, comp.id] });
        continue;
      }
      const byPadNum = (comp.id && padEntriesByComp.get(comp.id)) || new Map();
      const pins = {};
      for (const [pnum, raw] of byPadNum.entries()) {
        const entries=raw.filter(e=>!resolved.viaIds.get(comp.id)?.has(e.padId));
        if (!entries.length) continue;
        const distinctLiveNets = [...new Set(entries.map((e) => e.net).filter(Boolean))];
        if (distinctLiveNets.length > 1) {
          pcbPinNetConflicts.push({
            ref: comp.designator,
            pin: pnum,
            nets: distinctLiveNets,
            physicalPads: entries,
          });
        }
        const primaryNet = distinctLiveNets[0] || '';
        pins[pnum] = {
          net: primaryNet,
          name: '',
          noConnected: false,
          physicalPads: entries,
          hasConflict: distinctLiveNets.length > 1,
        };
        if (primaryNet) {
          if (!pcbNetsSet.has(primaryNet)) pcbNetsSet.set(primaryNet, new Set());
          pcbNetsSet.get(primaryNet).add(`${comp.designator}.${pnum}`);
        }
      }
      pcbPartsMap.set(comp.designator, { ref: comp.designator, _compId: comp.id, pins });
    }

    const pcbNetlist = {
      parts: [...pcbPartsMap.values()].map(({ _compId, ...rest }) => rest).sort((a, b) => compareRefs(a.ref, b.ref)),
      nets: Object.fromEntries([...pcbNetsSet.keys()].sort().map((k) => [k, [...pcbNetsSet.get(k)].sort()])),
      anomalies: { duplicateRefdes: dupPcbRefdes, pinNetConflicts: pcbPinNetConflicts },
    };

    // Any parse errors MUST degrade boardReady and pcbNetlist evidence to PARTIAL! (R2-15)
    const hasParseErrors = parsed.parseErrorCount > 0;
    const boardEvidence = {
      boardReady: {
        status: hasParseErrors ? 'PARTIAL' : 'COMPLETE',
        source: 'offline-epcb2',
        parseErrorCount: parsed.parseErrorCount,
        parseErrors: parsed.parseErrors,
      },
      pcbNetlist: pcbNetlist.parts.length > 0 && Object.keys(pcbNetlist.nets).length > 0
        ? { status: hasParseErrors ? 'PARTIAL' : 'COMPLETE', source: 'offline-PAD_NET', parseErrorCount: parsed.parseErrorCount }
        : { status: pcbNetlist.parts.length > 0 ? 'PARTIAL' : 'NOT_RUN', reason: 'No PAD_NET mappings found in .epcb2' },
      pcbDrc: { status: 'NOT_RUN', reason: 'Offline .eprj3 extraction does not run client PCB DRC engine.' },
      ratlines: { status: 'NOT_RUN', reason: 'Offline .eprj3 extraction does not run client ratline calculation.' },
      componentPads: { status: !resolved.pads.length?'NOT_RUN':resolved.unresolved.length || hasParseErrors?'PARTIAL':'COMPLETE',
        source:'offline-footprint', count:resolved.pads.length, unresolved:resolved.unresolved },
    };

    const boardMeta = {
      boardKey,
      dir: boardRelDir,
      name: baseName,
      uuid: boardUuid,
      schematicUuid: null,
      sourceFile: epcb,
      status: hasParseErrors ? 'PARTIAL' : 'COMPLETE',
      evidence: boardEvidence,
    };
    boardsMeta.push(boardMeta);

    writeJson(`${boardRelDir}/board-meta.json`, boardMeta);
    writeJson(`${boardRelDir}/pcb-netlist.json`, pcbNetlist);
    writeJson(`${boardRelDir}/pcb-drc.json`, { status: 'NOT_RUN', state: 'notChecked', totalCount: 0, failedItems: 0, violations: [] });
    writeJson(`${boardRelDir}/ratlines.json`, { status: 'NOT_RUN', items: [], total: null, hasMore: false, truncated: false, error: 'Offline extraction does not compute ratlines' });
    writeJson(`${boardRelDir}/stackup.json`, { stackup: null, layers: [], source: 'offline-unavailable' });
    writeJson(`${boardRelDir}/rules.json`, { source: 'offline-unavailable', differentialPairs: [], equalLengthGroups: [], netClasses: [] });
    writeJson(`${boardRelDir}/pcb-geometry.json`, {
      components,
      componentPads: resolved.pads,
      canvasOrigin: canvasOrigin(parsed.records),
      pads: [],
      tracks,
      arcs,
      boardOutline,
      vias,
      pours,
      strings,
      netLengths: {},
    });
  }

  const meta = {
    schema: BUNDLE_SCHEMA,
    runId,
    source: 'eprj3-offline',
    extractedAt: new Date().toISOString(),
    projectPath: absProj,
    projectIndex: eprjIndex,
    projectName: path.basename(absProj),
    projectUuid: null,
    editorVersion: null,
    totalSchematicPages: activeEschCount,
    loadedSchematicPages: activeEschCount,
    pcbCount: boardsMeta.length,
    boards: boardsMeta,
    evidence: {
      schPages: activeEschCount > 0
        ? { status: totalSchParseErrors === 0 ? 'COMPLETE' : 'PARTIAL', loaded: activeEschCount, total: activeEschCount, parseErrorCount: totalSchParseErrors }
        : { status: 'NOT_RUN', reason: 'No active .esch2 files found' },
      schNetlist: schNetlistEvidence,
      schDrc: { status: 'NOT_RUN', reason: 'Offline .eprj3 extraction does not run client SCH DRC.' },
    },
  };

  writeJson('meta.json', meta);
  writeJson('sch-netlist.json', schNetlist);
  writeJson('sch-components.json', eschComponents);
  writeJson('sch-drc.json', { status: 'NOT_RUN', ok: false, state: 'notChecked', violations: [] });
  writeJson('sch-overlaps.json', []);

  return { outDir: absOut, meta };
}

export async function extractFromOnlineSession(sessionId, outDir, opts = {}) {
  const ctlUrl = new URL('../../lceda-online-edit/scripts/lceda-ctl.mjs', import.meta.url);
  let ctl;
  try {
    ctl = await import(ctlUrl.href);
  } catch (err) {
    throw Object.assign(
      new Error(`Online extraction requires lceda-online-edit skill at ${ctlUrl.pathname}: ${err.message}`),
      { code: 'ONLINE_EDIT_SKILL_MISSING' },
    );
  }

  const bin = ctl.findCli(opts.cli, Boolean(opts.cliProvided));
  if (!bin) throw Object.assign(new Error('lceda-pro executable not found'), { code: 'CLI_NOT_FOUND' });

  if (!opts.skipVersionCheck) {
    ctl.ensureClientVersionGate(bin, { minVersion: ctl.MIN_FULL_VERSION });
  }

  const modeRes = ctl.runCli(bin, ['mode', 'query'], { timeout: 15000 });
  const runMode = (modeRes && modeRes.ok && modeRes.value && modeRes.value.mode) || 'UNKNOWN';
  const script = buildOnlineExtractScript(ctl.ONLINE_RUNTIME_HELPERS, {
    includeScreenshots: opts.includeScreenshots !== false,
  });

  // Uses read-only execution bridge (never accepts trustedBuiltin bypass)
  const res = ctl.invokeReadOnlyScript(bin, sessionId, script, {
    timeout: Number(opts.timeout || 240000),
  });
  if (!res || !res.ok) {
    const err = new Error((res && res.error && res.error.message) || 'Online extraction failed');
    err.code = (res && res.error && res.error.code) || 'EXTRACT_FAILED';
    err.detail = res;
    throw err;
  }

  const data = res.value || {};
  const runId = crypto.randomUUID ? crypto.randomUUID() : `run-${Date.now()}`;
  const absOut = path.resolve(outDir);
  fs.mkdirSync(absOut,{recursive:true});
  if(fs.readdirSync(absOut).length) throw Error('Use a new empty bundle directory');
  const writeJson = (rel, obj) => {
    const fp = path.join(absOut, rel);
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    fs.writeFileSync(fp, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
  };

  let rawSchNet = null;
  let schNetParseErr = null;
  if (data.schNetlistRaw && data.schNetlistRaw.ok && typeof data.schNetlistRaw.data === 'string') {
    try { rawSchNet = parseJsonText(data.schNetlistRaw.data, 'sch-netlist'); } catch (e) { schNetParseErr = e.message; }
  }
  const schNetlist = normalizeJlcedaNetlist(rawSchNet, { components: data.schComponents || [] });
  writeJson('sch-netlist.json', schNetlist);
  writeJson('sch-components.json', data.schComponents || []);
  writeJson('sch-overlaps.json', data.schOverlaps || []);
  writeJson('sch-drc.json', data.schDrc || { ok: false, status: 'FAILED', error: 'missing schDrc' });

  if (data.bomCsv && data.bomCsv.ok && typeof data.bomCsv.data === 'string') {
    fs.writeFileSync(path.join(absOut, 'bom.csv'), data.bomCsv.data, 'utf8');
  }

  const schScreenshotFiles = [];
  for (let i = 0; i < (data.schScreenshots || []).length; i += 1) {
    const item = data.schScreenshots[i];
    if (item && item.shot && item.shot.ok && item.shot.data && item.shot.data.base64) {
      const rel = path.join('screenshots', `sch-${i + 1}-${sanitizeKey(item.page, `page_${i + 1}`)}.png`);
      const fp = path.join(absOut, rel);
      fs.mkdirSync(path.dirname(fp), { recursive: true });
      fs.writeFileSync(fp, Buffer.from(item.shot.data.base64, 'base64'));
      schScreenshotFiles.push(rel.replace(/\\/g, '/'));
    }
  }

  const perSchNetRawMap = data.perSchematicNetlists || {};
  const boardsMeta = [];
  const pcbBundles = Array.isArray(data.pcbBundles) ? data.pcbBundles : [];
  for (let i = 0; i < pcbBundles.length; i += 1) {
    const b = pcbBundles[i];
    const boardKey = `${String(i + 1).padStart(2, '0')}-${sanitizeKey(b.name || b.uuid, `pcb_${i + 1}`)}`;
    const boardRelDir = `boards/${boardKey}`;

    if (b.status !== 'COMPLETE') {
      const boardMeta = {
        boardKey,
        dir: boardRelDir,
        name: b.name || boardKey,
        uuid: b.uuid || null,
        boardName: b.boardName || null,
        schematicUuid: b.schematicUuid || null,
        status: 'FAILED',
        errorCode: b.errorCode || 'BOARD_EXTRACTION_FAILED',
        error: b.error || 'Failed to activate or read PCB',
        evidence: {
          boardReady: { status: 'FAILED', error: b.error || 'Board activation failed' },
          pcbNetlist: { status: 'NOT_RUN' },
          pcbDrc: { status: 'NOT_RUN' },
          ratlines: { status: 'NOT_RUN' },
          componentPads: { status: 'NOT_RUN' },
        },
      };
      boardsMeta.push(boardMeta);
      writeJson(`${boardRelDir}/board-meta.json`, boardMeta);
      continue;
    }

    let rawPcbNet = null;
    let pcbNetErr = null;
    if (b.pcbNetlistRaw && b.pcbNetlistRaw.ok && typeof b.pcbNetlistRaw.data === 'string') {
      try { rawPcbNet = parseJsonText(b.pcbNetlistRaw.data, `${boardKey}-netlist`); } catch (e) { pcbNetErr = e.message; }
    }
    const pcbNetlist = normalizeJlcedaNetlist(rawPcbNet);

    // Also attach board-specific schematic netlist when multi-schematic mapping was captured (R2-P1-03)
    let hasBoardSchNetlist = false;
    if (b.schematicUuid && perSchNetRawMap[b.schematicUuid] && perSchNetRawMap[b.schematicUuid].ok) {
      try {
        const rawBoardSch = parseJsonText(perSchNetRawMap[b.schematicUuid].data, `${boardKey}-sch-netlist`);
        writeJson(`${boardRelDir}/sch-netlist.json`, normalizeJlcedaNetlist(rawBoardSch));
        hasBoardSchNetlist = true;
      } catch (err) { throw Error(boardKey+" invalid schematic: "+err.message); }
    }

    const netLengths = {};
    if (b.allNets && b.allNets.ok && Array.isArray(b.allNets.data)) {
      for (const n of b.allNets.data) {
        if (n && n.net && Number.isFinite(Number(n.length))) netLengths[n.net] = Number(n.length);
      }
    }

    const boardScreenshots = [];
    if (b.screenshot && b.screenshot.ok && b.screenshot.data && b.screenshot.data.base64) {
      const rel = `${boardRelDir}/screenshots/pcb.png`;
      const fp = path.join(absOut, rel);
      fs.mkdirSync(path.dirname(fp), { recursive: true });
      fs.writeFileSync(fp, Buffer.from(b.screenshot.data.base64, 'base64'));
      boardScreenshots.push(rel);
    }

    const pcbDrcObj = b.pcbDrc || { status: 'FAILED', state: 'notChecked', totalCount: 0, failedItems: 1, violations: [] };
    const ratlinesObj = b.ratlines || { status: 'FAILED', items: [], error: 'missing ratlines' };
    const compPads = (b.geometry && Array.isArray(b.geometry.componentPads)) ? b.geometry.componentPads : [];
    const padSummary = b.padFetchSummary || { success: 0, failed: 0, failedRefs: [] };

    const compPadsStatus = padSummary.failed > 0
      ? 'PARTIAL'
      : compPads.length > 0
        ? 'COMPLETE'
        : ((b.geometry?.components || []).length === 0 ? 'NOT_APPLICABLE' : 'PARTIAL');

    const boardMeta = {
      boardKey,
      dir: boardRelDir,
      name: b.name || boardKey,
      uuid: b.uuid || null,
      boardName: b.boardName || null,
      schematicUuid: b.schematicUuid || null,
      hasBoardSchNetlist,
      tabId: b.tabId || null,
      status: 'COMPLETE',
      screenshots: boardScreenshots,
      evidence: {
        boardReady: { status: 'COMPLETE' },
        pcbNetlist: rawPcbNet
          ? { status: 'COMPLETE', parts: pcbNetlist.stats.parts }
          : { status: 'FAILED', reason: pcbNetErr || (b.pcbNetlistRaw && b.pcbNetlistRaw.error) || 'PCB netlist unavailable' },
        pcbDrc: {
          status: pcbDrcObj.status || 'FAILED',
          state: pcbDrcObj.state || 'unknown',
          failedItems: pcbDrcObj.failedItems ?? null,
          totalCount: pcbDrcObj.totalCount ?? null,
          errorCode: pcbDrcObj.errorCode || null,
        },
        ratlines: {
          status: ratlinesObj.status || 'FAILED',
          count: Array.isArray(ratlinesObj.items) ? ratlinesObj.items.length : null,
          total: ratlinesObj.total ?? null,
          truncated: Boolean(ratlinesObj.truncated),
          error: ratlinesObj.error || null,
        },
        componentPads: {
          status: compPadsStatus,
          count: compPads.length,
          failedComponents: padSummary.failed,
          failedRefs: padSummary.failedRefs,
        },
      },
    };
    boardsMeta.push(boardMeta);

    writeJson(`${boardRelDir}/board-meta.json`, boardMeta);
    writeJson(`${boardRelDir}/pcb-netlist.json`, pcbNetlist);
    writeJson(`${boardRelDir}/pcb-drc.json`, pcbDrcObj);
    writeJson(`${boardRelDir}/ratlines.json`, ratlinesObj);
    writeJson(`${boardRelDir}/stackup.json`, {
      stackup: (b.stackup && b.stackup.ok) ? b.stackup.data : null,
      layers: (b.layers && b.layers.ok) ? b.layers.data : [],
    });
    writeJson(`${boardRelDir}/rules.json`, {
      currentRuleConfig: b.rules?.currentRuleConfig?.ok ? b.rules.currentRuleConfig.data : null,
      netRules: b.rules?.netRules?.ok ? b.rules.netRules.data : [],
      netClasses: b.rules?.netClasses?.ok ? b.rules.netClasses.data : [],
      differentialPairs: b.rules?.differentialPairs?.ok ? b.rules.differentialPairs.data : [],
      equalLengthGroups: b.rules?.equalLengthGroups?.ok ? b.rules.equalLengthGroups.data : [],
    });
    writeJson(`${boardRelDir}/pcb-geometry.json`, {
      ...(b.geometry || { components: [], componentPads: [], pads: [], tracks: [], arcs: [], boardOutline: [], vias: [], pours: [], strings: [] }),
      netLengths,
    });
  }

  const schConsistentOk = Boolean(data.schConsistent && data.schConsistent.ok && data.schConsistent.data && data.schConsistent.data.ok);
  const meta = {
    schema: BUNDLE_SCHEMA,
    runId,
    source: 'online-cli',
    runMode,
    sessionId,
    extractedAt: data.extractedAt || new Date().toISOString(),
    editorVersion: data.env?.version?.ok ? data.env.version.data : null,
    projectName: (data.project && data.project.ok && data.project.data && (data.project.data.friendlyName || data.project.data.name)) || 'Unknown',
    projectUuid: (data.project && data.project.ok && data.project.data && data.project.data.uuid) || null,
    project: (data.project && data.project.ok) ? data.project.data : null,
    focusRestore: data.focusRestore || null,
    boardLinks: data.boardLinks || [],
    totalSchematicPages: data.totalSchematicPages || 0,
    loadedSchematicPages: data.loadedSchematicPages || 0,
    pageReports: data.pageReports || [],
    screenshots: schScreenshotFiles,
    pcbCount: boardsMeta.length,
    boards: boardsMeta,
    evidence: {
      schPages: (data.totalSchematicPages || 0) > 0 && data.loadedSchematicPages === data.totalSchematicPages
        ? { status: 'COMPLETE', loaded: data.loadedSchematicPages, total: data.totalSchematicPages }
        : { status: (data.loadedSchematicPages || 0) > 0 ? 'PARTIAL' : 'FAILED', loaded: data.loadedSchematicPages || 0, total: data.totalSchematicPages || 0 },
      schConsistent: (data.totalSchematicPages || 0) === 0
        ? { status: 'NOT_APPLICABLE' }
        : { status: schConsistentOk ? 'COMPLETE' : 'FAILED', raw: data.schConsistent || null },
      schNetlist: rawSchNet
        ? { status: 'COMPLETE', parts: schNetlist.stats.parts }
        : { status: 'FAILED', reason: schNetParseErr || (data.schNetlistRaw && data.schNetlistRaw.error) || 'SCH netlist unavailable' },
      schDrc: (data.schDrc && data.schDrc.ok && Array.isArray(data.schDrc.data))
        ? { status: 'COMPLETE', count: data.schDrc.data.length }
        : { status: 'FAILED', reason: (data.schDrc && data.schDrc.error) || 'SCH DRC failed or returned non-array' },
    },
  };
  writeJson('meta.json', meta);
  return { outDir: absOut, meta };
}

function printUsage() {
  process.stderr.write([
    'Usage:',
    '  node extract-bundle.mjs --session <sessionId> --out <bundleDir> [--no-screenshots] [--cli <path>]',
    '  node extract-bundle.mjs --eprj3 <projectDir> --out <bundleDir>',
    '',
  ].join('\n'));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || (!args.session && !args.eprj3) || !args.out) {
    printUsage();
    process.exitCode = args.help ? 0 : 2;
  } else {
    (async () => {
      try {
        const noShots = parseStrictBool(args['no-screenshots'], 'no-screenshots', false);
        const skipVer = parseStrictBool(args['skip-version-check'], 'skip-version-check', false);
        const cliProvided = Boolean(args.__presentFlags && args.__presentFlags.has('cli'));
        const result = args.eprj3
          ? extractFromEprj3(String(args.eprj3), String(args.out))
          : await extractFromOnlineSession(String(args.session), String(args.out), {
              cli: cliProvided ? args.cli : undefined,
              cliProvided,
              skipVersionCheck: skipVer,
              timeout: args.timeout ? Number(args.timeout) : undefined,
              includeScreenshots: !noShots,
            });
        process.stdout.write(`${JSON.stringify({ ok: true, value: result }, null, 2)}\n`);
      } catch (err) {
        process.stdout.write(`${JSON.stringify({
          ok: false,
          error: { code: err.code || 'EXTRACT_ERROR', message: String(err && err.message || err) },
        }, null, 2)}\n`);
        process.exitCode = 1;
      }
    })();
  }
}
