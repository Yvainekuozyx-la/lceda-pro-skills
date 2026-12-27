#!/usr/bin/env node
/**
 * lceda-ctl.mjs — Safe CLI controller for JLCEDA Pro / EasyEDA Pro V4.1+ desktop client.
 *
 * Zero third-party dependencies (Node.js >= 18).
 * Round 3 production hardening:
 * - Private internal execution channel (`invokeInternal`) separated from public `invokeCode()`:
 *   public `invokeCode()` ALWAYS enforces `assertSafeCode()` with NO bypass option.
 * - Strict application-level static guard: blocks order APIs, Unicode escape obfuscation,
 *   bracket indexing on `eda`/`external`, destructuring/aliasing/passing `eda` namespaces,
 *   `eval`/`Function`/`Reflect`/`Proxy`/`with`/`.constructor`, and extended destructive APIs.
 * - Mid-capture focus drift guard (`__assertStillActive`) + exposed `focusRestore` verification.
 * - Unified version gating across online commands (`MIN_FULL_VERSION = 4.1.118`, `MIN_BASE_VERSION = 4.1.94`).
 * - Strict `--cli` validation (empty/missing explicit flag never falls back silently).
 * - Strict allowlist session closing (`origin === "cli"` only + duplicate sessionId ambiguity guard).
 * - Target-verified markers: when `target.documentUuid` is given, ignores stale saved `tabId` and
 *   always draws to the freshly verified active `tabId` of that UUID.
 * - Snapshot outputs explicit `baselineComplete` gate.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MIN_FULL_VERSION = '4.1.118';
export const MIN_BASE_VERSION = '4.1.94';
export const MIN_VERSION = MIN_FULL_VERSION;

export const PROHIBITED_ORDER_APIS = Object.freeze([
  'placePcbOrder',
  'placeComponentsOrder',
  'placeSmtComponentsOrder',
  'place3DShellOrder',
]);

export const DESTRUCTIVE_APIS = Object.freeze([
  'deleteProject',
  'deleteSchematic',
  'deleteSchematicPage',
  'deletePcb',
  'deleteBoard',
  'deletePanel',
  'deleteFolder',
  'deleteDocument',
  'deleteRuleConfiguration',
  'deleteBomTemplate',
  'deleteFileInFileSystem',
  'deleteNetClass',
  'deleteDifferentialPair',
  'deleteEqualLengthNetGroup',
  'deletePadPairGroup',
  'clearRouting',
  'clearAll',
  'remove',
  'removeNetFlag',
  'removeNetLabel',
  'removeFunctionGroup',
  'removeLayer',
  'removePinWires',
  'overwriteCurrentRuleConfiguration',
  'overwriteNetRules',
  'overwriteNetByNetRules',
  'overwriteRegionRules',
  'setNetlist',
]);

const WIN_CANDIDATES = [
  'C:\\Program Files\\lceda-pro\\lceda-pro.exe',
  'C:\\Program Files\\EasyEDA Pro\\easyeda-pro.exe',
  'C:\\Program Files\\easyeda-pro\\easyeda-pro.exe',
];

const MAX_INLINE_ARGS_BYTES = 8192;

export function parseStrictBool(raw, flagName, defaultValue = false) {
  if (raw === undefined || raw === null) return defaultValue;
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') {
    const s = raw.trim().toLowerCase();
    if (s === 'true' || s === '1') return true;
    if (s === 'false' || s === '0') return false;
  }
  throw Object.assign(
    new Error(`Invalid boolean value for --${flagName}: ${JSON.stringify(raw)} (expected boolean or "true"|"false"|"1"|"0")`),
    { code: 'INVALID_BOOL_FLAG', flag: flagName },
  );
}

export function parseArgs(argv) {
  const out = { _: [], __presentFlags: new Set() };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      out._.push(a);
      continue;
    }
    const eqIdx = a.indexOf('=');
    if (eqIdx > 2) {
      const k = a.slice(2, eqIdx);
      out.__presentFlags.add(k);
      out[k] = a.slice(eqIdx + 1);
      continue;
    }
    const key = a.slice(2);
    out.__presentFlags.add(key);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      out[key] = true;
      continue;
    }
    out[key] = next;
    i += 1;
  }
  return out;
}

export function parseJsonText(rawText, label = 'JSON') {
  const cleaned = String(rawText || '').replace(/^\uFEFF/, '').trim();
  if (!cleaned) {
    throw Object.assign(new Error(`${label} is empty`), { code: 'EMPTY_JSON' });
  }
  try {
    return JSON.parse(cleaned);
  } catch (err) {
    throw Object.assign(new Error(`Failed to parse ${label}: ${err.message}`), { code: 'INVALID_JSON' });
  }
}

export function stripComments(code) {
  const src = String(code || '');
  let out = '';
  let i = 0;
  let quote = null;
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < src.length) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < src.length && src[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function decodeJsEscapes(str) {
  return String(str || '')
    .replace(/\\u\{([0-9a-fA-F]+)\}/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\x([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function tokenizeJs(src) {
  const tokens = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    if (/\s/.test(ch)) { i += 1; continue; }
    if (ch === '"' || ch === "'" || ch === '`') {
      const q = ch;
      let raw = '';
      let hasInterp = false;
      i += 1;
      while (i < n && src[i] !== q) {
        if (src[i] === '\\' && i + 1 < n) {
          raw += src[i] + src[i + 1];
          i += 2;
          continue;
        }
        if (q === '`' && src[i] === '$' && src[i + 1] === '{') hasInterp = true;
        raw += src[i];
        i += 1;
      }
      i += 1;
      tokens.push({ type: hasInterp ? 'template' : 'string', value: decodeJsEscapes(raw), raw });
      continue;
    }
    // Identifier (including unicode escape sequences like \u0070lacePcbOrder)
    if (/[A-Za-z_$]/.test(ch) || (ch === '\\' && src[i + 1] === 'u')) {
      const start = i;
      while (i < n) {
        if (/[A-Za-z0-9_$]/.test(src[i])) { i += 1; continue; }
        if (src[i] === '\\' && src[i + 1] === 'u') {
          if (src[i + 2] === '{') {
            const close = src.indexOf('}', i + 3);
            if (close > i + 3) { i = close + 1; continue; }
          } else if (/^[0-9a-fA-F]{4}/.test(src.slice(i + 2, i + 6))) {
            i += 6;
            continue;
          }
        }
        break;
      }
      const raw = src.slice(start, i);
      tokens.push({ type: 'ident', value: decodeJsEscapes(raw), raw, hasUnicodeEscape: raw.includes('\\u') });
      continue;
    }
    if (/[0-9]/.test(ch)) {
      const start = i;
      i += 1;
      while (i < n && /[0-9.xXa-fA-FeE_]/.test(src[i])) i += 1;
      tokens.push({ type: 'number', value: src.slice(start, i) });
      continue;
    }
    if (ch === '?' && src[i + 1] === '.') {
      tokens.push({ type: 'punct', value: '?.' });
      i += 2;
      continue;
    }
    if (ch === '.' && src[i + 1] === '.' && src[i + 2] === '.') {
      tokens.push({ type: 'punct', value: '...' });
      i += 3;
      continue;
    }
    tokens.push({ type: 'punct', value: ch });
    i += 1;
  }
  return tokens;
}

/**
 * Application-level static guard (fail-closed for prohibited order APIs, obfuscated escapes,
 * bracket indexing / destructuring / aliasing on `eda`/`external`, reflective execution,
 * and unconfirmed destructive APIs).
 *
 * NOTE: This is an application-level misuse guard for standard dot-notation API calls,
 * not an OS-level sandbox for adversarial untrusted JavaScript.
 */
export function assertSafeCode(code, opts = {}) {
  const allowDestructive = parseStrictBool(opts.allowDestructive, 'allow-destructive', false);
  const cleaned = stripComments(code);
  const tokens = tokenizeJs(cleaned);
  const hits = [];

  const orderSet = new Set(PROHIBITED_ORDER_APIS);
  const destructiveSet = new Set(DESTRUCTIVE_APIS);
  const blockedReflectiveIdents = new Set([
    'eval', 'Function', 'Reflect', 'Proxy', 'globalThis', 'window', 'self', '__proto__',
  ]);
  const blockedObjectMeta = new Set([
    'getOwnPropertyDescriptor', 'getOwnPropertyDescriptors', 'getOwnPropertyNames',
    'getOwnPropertySymbols', 'values', 'entries', 'keys', 'assign', 'create', 'fromEntries',
  ]);

  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    const prev = tokens[i - 1];
    const next = tokens[i + 1];

    if (t.type === 'ident') {
      if (t.hasUnicodeEscape) {
        hits.push({ api: t.raw, level: 'DYNAMIC_DISPATCH_BLOCKED', reason: 'Unicode-escaped identifiers are blocked by static safety gate.' });
      }
      if (blockedReflectiveIdents.has(t.value)) {
        hits.push({ api: t.value, level: 'DYNAMIC_DISPATCH_BLOCKED', reason: `Reflective/meta identifier "${t.value}" is blocked by static safety gate.` });
      }
      if (t.value === 'constructor' && prev && (prev.value === '.' || prev.value === '?.')) {
        hits.push({ api: '.constructor', level: 'DYNAMIC_DISPATCH_BLOCKED', reason: 'Constructor meta-access is blocked by static safety gate.' });
      }
      if (t.value === 'with' && next && next.value === '(') {
        hits.push({ api: 'with(...)', level: 'DYNAMIC_DISPATCH_BLOCKED', reason: 'with() statement is blocked by static safety gate.' });
      }
      if (t.value === 'import' && next && next.value === '(') {
        hits.push({ api: 'import()', level: 'DYNAMIC_DISPATCH_BLOCKED', reason: 'Dynamic import() is blocked by static safety gate.' });
      }
      if (t.value === 'Object' && next && (next.value === '.' || next.value === '?.') && tokens[i + 2] && blockedObjectMeta.has(tokens[i + 2].value)) {
        // Check whether eda/external appears inside the Object.*(...) call
        let depth = 0;
        let touchesEda = false;
        for (let k = i + 3; k < tokens.length; k += 1) {
          if (tokens[k].value === '(') depth += 1;
          else if (tokens[k].value === ')') { depth -= 1; if (depth <= 0) break; }
          else if (tokens[k].type === 'ident' && (tokens[k].value === 'eda' || tokens[k].value === 'external')) {
            touchesEda = true;
            break;
          }
        }
        if (touchesEda) {
          hits.push({ api: `Object.${tokens[i + 2].value}(eda...)`, level: 'DYNAMIC_DISPATCH_BLOCKED', reason: 'Reflective enumeration of eda/external objects is blocked.' });
        }
      }

      if (orderSet.has(t.value)) {
        hits.push({ api: t.value, level: 'PROHIBITED_ORDER_API', reason: 'Automatic ordering/payment APIs are unconditionally blocked.' });
      }
      if (!allowDestructive && destructiveSet.has(t.value)) {
        hits.push({ api: t.value, level: 'DESTRUCTIVE_API', reason: 'Destructive API requires explicit user confirmation and --allow-destructive=true.' });
      }
      if (!allowDestructive && t.value === 'delete' && prev && (prev.value === '.' || prev.value === '?.') && next && next.value === '(') {
        hits.push({ api: '.delete()', level: 'DESTRUCTIVE_API', reason: 'Primitive/document .delete() requires explicit --allow-destructive=true.' });
      }
    }

    if (t.type === 'string' || t.type === 'template') {
      if (orderSet.has(t.value)) {
        hits.push({ api: t.value, level: 'PROHIBITED_ORDER_API', reason: 'Automatic ordering/payment APIs are unconditionally blocked.' });
      }
      if (!allowDestructive && destructiveSet.has(t.value)) {
        hits.push({ api: t.value, level: 'DESTRUCTIVE_API', reason: 'Destructive API requires explicit user confirmation and --allow-destructive=true.' });
      }
    }

    // Strict grammar rule for `eda` / `external` references:
    // MUST be a direct dot-chain ending in an explicit method call `eda.<ns>.<method>(...)`
    // (or `eda.<ns>.<prop>` only inside direct `typeof eda.x === 'function'` feature detection).
    // Any bracket access (`eda[...]`), destructuring (`{...} = eda`), aliasing (`const m = eda.x`),
    // or passing bare `eda`/`eda.x` as an argument/return/object value is rejected fail-closed!
    if (t.type === 'ident' && (t.value === 'eda' || t.value === 'external')) {
      const isTypeofCheck = prev && prev.type === 'ident' && prev.value === 'typeof';
      let j = i + 1;
      let depthSteps = 0;
      let sawBracket = false;
      while (j < tokens.length) {
        if (tokens[j].value === '.' || tokens[j].value === '?.') {
          if (tokens[j + 1] && tokens[j + 1].type === 'ident') {
            depthSteps += 1;
            j += 2;
            continue;
          }
          break;
        }
        if (tokens[j].value === '[') {
          sawBracket = true;
          break;
        }
        break;
      }
      const tail = tokens[j];
      const endsWithDirectCall = Boolean(tail && tail.value === '(');
      // Allow `eda.ns && typeof eda.ns.method === 'function'` boolean presence checks only when followed by && or ===/!==
      const isSafePresenceCheck = isTypeofCheck || (tail && (tail.value === '&' || tail.value === '|' || tail.value === '?' || tail.value === ')') && prev && prev.value === '(');

      if (sawBracket) {
        hits.push({
          api: `${t.value}[...]`,
          level: 'DYNAMIC_DISPATCH_BLOCKED',
          reason: 'Bracket property access on eda/external is blocked; use explicit static dot notation eda.<ns>.<method>(...).',
        });
      } else if (!endsWithDirectCall && !isTypeofCheck) {
        // Check specifically for `if (eda.ns && ...)` guard pattern where no assignment/pass occurs
        const isCondGuard = (prev && (prev.value === '(' || prev.value === '&' || prev.value === '!'))
          && (tail && (tail.value === '&' || tail.value === ')' || tail.value === '?'));
        if (!isCondGuard || depthSteps === 0) {
          hits.push({
            api: `${t.value} (non-call reference)`,
            level: 'DYNAMIC_DISPATCH_BLOCKED',
            reason: 'Bare reference, destructuring, aliasing, or passing eda/external namespaces is blocked; call eda.<ns>.<method>(...) directly.',
          });
        }
      }
      void isSafePresenceCheck;
    }

    // Also block computed bracket calls `ident[nonNumber](...)` anywhere
    if (t.type === 'ident' && next && next.value === '[') {
      let depth = 1;
      let k = i + 2;
      const inner = [];
      while (k < tokens.length && depth > 0) {
        if (tokens[k].value === '[') depth += 1;
        else if (tokens[k].value === ']') depth -= 1;
        if (depth > 0) inner.push(tokens[k]);
        k += 1;
      }
      const afterBracket = tokens[k];
      const isCall = afterBracket && (afterBracket.value === '(' || (afterBracket.value === '?.' && tokens[k + 1] && tokens[k + 1].value === '('));
      const isSingleNumber = inner.length === 1 && inner[0].type === 'number';
      if (isCall && !isSingleNumber) {
        hits.push({
          api: `${t.value}[...]()`,
          level: 'DYNAMIC_DISPATCH_BLOCKED',
          reason: 'Computed bracket method invocation is blocked by static safety gate.',
        });
      }
    }
  }

  const uniqueHits = [];
  const seen = new Set();
  for (const h of hits) {
    const key = `${h.level}:${h.api}`;
    if (!seen.has(key)) {
      seen.add(key);
      uniqueHits.push(h);
    }
  }

  if (uniqueHits.length > 0) {
    const codeName = uniqueHits.some((h) => h.level === 'PROHIBITED_ORDER_API')
      ? 'PROHIBITED_API_BLOCKED'
      : uniqueHits.some((h) => h.level === 'DYNAMIC_DISPATCH_BLOCKED')
        ? 'DYNAMIC_DISPATCH_BLOCKED'
        : 'DESTRUCTIVE_API_BLOCKED';
    const err = new Error(`Safety gate blocked script execution: ${uniqueHits.map((h) => `${h.api} (${h.level})`).join(', ')}`);
    err.code = codeName;
    err.hits = uniqueHits;
    throw err;
  }
  return { ok: true };
}

export function parseSemver(raw) {
  if (!raw) return null;
  const m = String(raw).match(/(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function versionAtLeast(version, min = MIN_FULL_VERSION) {
  const a = parseSemver(version);
  const b = parseSemver(min);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i += 1) {
    if (a[i] > b[i]) return true;
    if (a[i] < b[i]) return false;
  }
  return true;
}

export function parseEnvelope(stdout) {
  const text = String(stdout || '').replace(/^\uFEFF/, '').trim();
  if (!text) return null;
  const isValidEnvelope = (obj) => Boolean(obj && typeof obj === 'object' && !Array.isArray(obj) && typeof obj.ok === 'boolean');
  try {
    const obj = JSON.parse(text);
    if (isValidEnvelope(obj)) return obj;
  } catch (_) {}
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (!line.startsWith('{') || !line.endsWith('}')) continue;
    try {
      const obj = JSON.parse(line);
      if (isValidEnvelope(obj)) return obj;
    } catch (_) {}
  }
  return null;
}

export function findCli(explicit, explicitProvided = false) {
  // If --cli was explicitly supplied (even empty or missing value), fail loudly and NEVER fall back
  if (explicitProvided || explicit !== undefined) {
    if (explicit === true || explicit === null || String(explicit).trim() === '') {
      throw Object.assign(new Error('--cli requires a non-empty executable path or command name'), { code: 'INVALID_EXPLICIT_CLI' });
    }
    const exp = String(explicit).trim();
    if (path.isAbsolute(exp)) {
      if (!fs.existsSync(exp)) {
        throw Object.assign(new Error(`Explicit --cli executable does not exist: ${exp}`), { code: 'EXPLICIT_CLI_NOT_FOUND' });
      }
      return exp;
    }
    const probe = spawnSync(exp, ['--help'], { encoding: 'utf8', timeout: 15000, windowsHide: true });
    if (probe.error || probe.status !== 0) {
      throw Object.assign(
        new Error(`Explicit --cli "${exp}" failed to execute: ${probe.error ? probe.error.message : `exit ${probe.status}`}`),
        { code: 'EXPLICIT_CLI_FAILED' },
      );
    }
    return exp;
  }

  const candidates = [];
  for (const envKey of ['LCEDA_PRO_CLI', 'EASYEDA_PRO_CLI']) {
    if (process.env[envKey]) candidates.push(process.env[envKey]);
  }
  for (const name of ['lceda-pro', 'easyeda-pro']) candidates.push(name);
  candidates.push(...WIN_CANDIDATES);

  for (const bin of candidates) {
    if (path.isAbsolute(bin)) {
      if (fs.existsSync(bin)) return bin;
      continue;
    }
    if (process.platform === 'win32') {
      const w = spawnSync('where.exe', [bin], { encoding: 'utf8', timeout: 5000, windowsHide: true });
      if (!w.error && w.status === 0 && w.stdout) {
        const first = w.stdout.split(/\r?\n/).map((s) => s.trim()).find((s) => s && fs.existsSync(s));
        if (first) return first;
      }
    }
    const probe = spawnSync(bin, ['--help'], { encoding: 'utf8', timeout: 15000, windowsHide: true });
    if (!probe.error && probe.status === 0) return bin;
  }
  return null;
}

export function extractHelpVersion(helpText) {
  const m = String(helpText || '').match(/(?:JLCEDA|EasyEDA)\s+Pro\s+([0-9]+\.[0-9]+\.[0-9]+[^\s]*)/i);
  return m ? m[1] : null;
}

export function runCli(bin, args, opts = {}) {
  const timeout = Number(opts.timeout || 120000);
  const res = spawnSync(bin, args, {
    encoding: 'utf8',
    timeout,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    cwd: opts.cwd || os.tmpdir(),
  });
  if (res.error) {
    return {
      ok: false,
      error: {
        code: res.error.code === 'ETIMEDOUT' ? 'CLI_TIMEOUT' : 'SPAWN_FAILED',
        message: String(res.error.message || res.error),
        errnoCode: res.error.code || null,
      },
      stdout: res.stdout || '',
      stderr: res.stderr || '',
      exitStatus: res.status,
    };
  }
  if (opts.raw) {
    return {
      ok: res.status === 0,
      stdout: res.stdout || '',
      stderr: res.stderr || '',
      exitStatus: res.status,
    };
  }
  const envelope = parseEnvelope(res.stdout);
  if (!envelope) {
    return {
      ok: false,
      error: {
        code: 'UNPARSEABLE_OUTPUT',
        message: 'lceda-pro returned no valid JSON envelope (requires object with boolean ok)',
        exitStatus: res.status,
        stdoutPreview: String(res.stdout || '').slice(0, 600),
        stderrPreview: String(res.stderr || '').slice(0, 600),
      },
      exitStatus: res.status,
    };
  }
  if (envelope.ok === true && res.status !== 0 && res.status !== null) {
    return {
      ...envelope,
      _warning: `CLI returned ok:true with non-zero exit status ${res.status}`,
      exitStatus: res.status,
    };
  }
  return envelope;
}

/**
 * Verify CLI & bridge version gate before live online operations (P1-01).
 */
export function ensureClientVersionGate(bin, opts = {}) {
  const minVer = opts.minVersion || MIN_FULL_VERSION;
  const runner = opts.runner || runCli;
  const docRes = runner(bin, ['doctor'], { timeout: 20000 });
  if (!docRes || !docRes.ok || !docRes.value) {
    throw Object.assign(
      new Error(`Pre-flight doctor check failed: ${(docRes && docRes.error && docRes.error.message) || 'unknown error'}`),
      { code: (docRes && docRes.error && docRes.error.code) || 'DOCTOR_FAILED' },
    );
  }
  if (!docRes.value.connected) {
    throw Object.assign(
      new Error('Desktop client bridge is not connected. Launch JLCEDA Pro desktop client first.'),
      { code: 'CLI_NOT_CONNECTED' },
    );
  }
  if (docRes.value.versionMatch === false) {
    throw Object.assign(
      new Error('Bridge versionMatch is false; restart JLCEDA Pro desktop client.'),
      { code: 'CLI_VERSION_MISMATCH' },
    );
  }
  let detected = docRes.value.bridgeVersion || null;
  if (!detected) {
    const helpRes = runner(bin, ['--help'], { raw: true, timeout: 15000 });
    if (helpRes && helpRes.ok) detected = extractHelpVersion(helpRes.stdout);
  }
  if (!versionAtLeast(detected, minVer)) {
    throw Object.assign(
      new Error(`JLCEDA Pro version "${detected || 'unknown'}" is below required minimum ${minVer}`),
      { code: 'CLI_VERSION_TOO_OLD', detectedVersion: detected, requiredVersion: minVer },
    );
  }
  return { version: detected, endpoint: docRes.value.endpoint || null };
}

/**
 * Shared in-editor runtime helpers exported for both snapshot and lceda-pcb-review extract.
 * Includes mid-capture focus drift detection (`__assertStillActive`) and verified focus restore.
 */
export const ONLINE_RUNTIME_HELPERS = `
const __safe = async (fn) => {
  try { return { ok: true, data: await fn() }; }
  catch (e) {
    return {
      ok: false,
      error: String(e && e.message || e),
      code: (e && e.code) || null,
    };
  }
};

const __toBase64 = async (fileObj) => {
  if (!fileObj) return null;
  const buf = new Uint8Array(await fileObj.arrayBuffer());
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < buf.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, buf.subarray(i, i + CHUNK));
  }
  return { name: fileObj.name || null, size: fileObj.size || buf.length, base64: btoa(bin) };
};

const __captureInitialFocus = async () => {
  const cur = await __safe(() => eda.dmt_SelectControl.getCurrentDocumentInfo());
  if (cur.ok && cur.data && (cur.data.tabId || cur.data.uuid)) {
    return {
      tabId: cur.data.tabId || null,
      uuid: cur.data.uuid || null,
      documentType: cur.data.documentType ?? null,
      parentProjectUuid: cur.data.parentProjectUuid || null,
    };
  }
  const pcb = await __safe(() => eda.dmt_Pcb.getCurrentPcbInfo());
  if (pcb.ok && pcb.data && pcb.data.uuid) return { tabId: null, uuid: pcb.data.uuid, documentType: 3, parentProjectUuid: pcb.data.parentProjectUuid || null };
  const sch = await __safe(() => eda.dmt_Schematic.getCurrentSchematicPageInfo());
  if (sch.ok && sch.data && sch.data.uuid) return { tabId: null, uuid: sch.data.uuid, documentType: 1, parentProjectUuid: null };
  return null;
};

const __restoreInitialFocus = async (initial) => {
  if (!initial) return { restored: true, skipped: true, reason: 'no_initial_focus' };
  try {
    let attemptedMethod = null;
    if (initial.tabId) {
      const ok = await eda.dmt_EditorControl.activateDocument(initial.tabId);
      if (ok) attemptedMethod = 'activateDocument';
    }
    if (!attemptedMethod && initial.uuid) {
      const tab = await eda.dmt_EditorControl.openDocument(initial.uuid);
      if (tab) attemptedMethod = 'openDocument';
    }
    if (!attemptedMethod) return { restored: false, reason: 'restore_api_returned_false', expectedUuid: initial.uuid };
    const after = await __safe(() => eda.dmt_SelectControl.getCurrentDocumentInfo());
    if (initial.uuid && after.ok && after.data && after.data.uuid && after.data.uuid !== initial.uuid) {
      return { restored: false, method: attemptedMethod, reason: 'post_restore_uuid_mismatch', expectedUuid: initial.uuid, actualUuid: after.data.uuid };
    }
    return { restored: true, method: attemptedMethod, uuid: initial.uuid || null, tabId: (after.ok && after.data && after.data.tabId) || initial.tabId || null };
  } catch (e) {
    return { restored: false, reason: String(e && e.message || e), expectedUuid: initial.uuid || null };
  }
};

const __assertStillActive = async (expectedUuid, expectedProjectUuid = null, phase = 'capture') => {
  const current = await eda.dmt_SelectControl.getCurrentDocumentInfo();
  if (!current || current.uuid !== expectedUuid) {
    const err = new Error('FOCUS_DRIFT_DETECTED at ' + phase + ': expected doc ' + expectedUuid + ', got ' + (current && current.uuid));
    err.code = 'FOCUS_DRIFT_DETECTED';
    throw err;
  }
  if (expectedProjectUuid && current.parentProjectUuid && current.parentProjectUuid !== expectedProjectUuid) {
    const err = new Error('PROJECT_DRIFT_DETECTED at ' + phase + ': expected project ' + expectedProjectUuid + ', got ' + current.parentProjectUuid);
    err.code = 'PROJECT_DRIFT_DETECTED';
    throw err;
  }
  return current;
};

const __activateAndVerify = async (uuid, expectedProjectUuid = null, timeoutMs = 30000) => {
  const tabId = await eda.dmt_EditorControl.openDocument(uuid);
  if (!tabId) {
    const err = new Error('DOCUMENT_OPEN_FAILED: openDocument returned empty tabId for ' + uuid);
    err.code = 'DOCUMENT_OPEN_FAILED';
    throw err;
  }
  const ready = await eda.dmt_EditorControl.waitForDocumentReady(tabId, timeoutMs);
  if (!ready) {
    const err = new Error('DOCUMENT_NOT_READY: waitForDocumentReady timed out for ' + uuid);
    err.code = 'DOCUMENT_NOT_READY';
    throw err;
  }
  const current = await __assertStillActive(uuid, expectedProjectUuid, 'activate');
  return { tabId: current.tabId || tabId, current };
};

const __collectAllRatlines = async (expectedUuid = null, expectedProjectUuid = null, maxPages = 200) => {
  const items = [];
  const seenCursors = new Set();
  let cursor;
  let initialTotal = null;
  let totalChanged = false;
  let truncated = false;
  let hasMore = false;
  try {
    for (let page = 0; page < maxPages; page += 1) {
      if (expectedUuid) await __assertStillActive(expectedUuid, expectedProjectUuid, 'ratlines_page_' + page);
      const r = await eda.pcb_Document.getRatlines(cursor ? { cursor, limit: 200 } : { limit: 200 });
      if (!r || !Array.isArray(r.items) || typeof r.hasMore!=='boolean' || !Number.isSafeInteger(r.total) || r.total<0) {
        return { status: 'FAILED', items, total: initialTotal, hasMore: true, truncated: true, error: 'getRatlines returned invalid response' };
      }
      items.push(...r.items);
      if (typeof r.total === 'number') {
        if (initialTotal === null) initialTotal = r.total;
        else if (r.total !== initialTotal) totalChanged = true;
      }
      hasMore = Boolean(r.hasMore);
      if (!hasMore) break;
      if (!r.nextCursor || seenCursors.has(r.nextCursor)) {
        return { status: 'PARTIAL', items, total: initialTotal, hasMore: true, truncated: true, error: 'Ratline pagination cursor stalled or looped' };
      }
      seenCursors.add(r.nextCursor);
      cursor = r.nextCursor;
      if (page === maxPages - 1) truncated = true;
    }
    if (totalChanged) {
      return { status: 'PARTIAL', items, total: initialTotal, hasMore, truncated: true, error: 'Ratline total changed mid-pagination (concurrent recalculation or drift)' };
    }
    if (truncated || hasMore || (typeof initialTotal === 'number' && items.length !== initialTotal)) {
      return { status: 'PARTIAL', items, total: initialTotal, hasMore, truncated: true, error: 'Ratline pagination incomplete or item count disagrees with total' };
    }
    return { status: 'COMPLETE', items, total: initialTotal ?? items.length, hasMore: false, truncated: false, error: null };
  } catch (e) {
    return { status: 'FAILED', items, total: initialTotal, hasMore: true, truncated: true, error: String(e && e.message || e), code: e && e.code || null };
  }
};

const __runDetailedPcbDrc = async (expectedUuid = null, expectedProjectUuid = null) => {
  const startedAt = Date.now();
  try {
    if (expectedUuid) await __assertStillActive(expectedUuid, expectedProjectUuid, 'before_pcb_drc');
    const res = await eda.pcb_Drc.checkDetailed({ includeGroups: true });
    if (expectedUuid) await __assertStillActive(expectedUuid, expectedProjectUuid, 'after_pcb_drc');
    if (!res || typeof res !== 'object') {
      return {
        status: 'FAILED',
        checkedAt: startedAt,
        state: 'incomplete',
        totalCount: 0,
        failedItems: 1,
        violations: [],
        errorCode: 'INVALID_DRC_RESPONSE',
        error: 'checkDetailed returned empty/invalid object',
      };
    }
    const state = res.state || 'unknown';
    const failedItems = Number(res.failedItems || 0);
    const violations = Array.isArray(res.violations) ? res.violations : [];
    const totalCount = Number(res.totalCount ?? violations.length);
    const consistent = Number.isSafeInteger(res.totalCount) && res.totalCount>=0 &&
      res.failedItems===0 && Array.isArray(res.violations) && (state === 'passed' ? (totalCount === 0 && violations.length === 0) : true)
      && (state === 'passed' || state === 'failed')
      && failedItems === 0;
    return {
      status: consistent ? 'COMPLETE' : 'PARTIAL',
      checkedAt: res.checkedAt || startedAt,
      state,
      totalCount,
      failedItems,
      violations,
      groups: Array.isArray(res.groups) ? res.groups : [],
      errorCode: consistent ? null : 'DRC_STATE_' + String(state).toUpperCase(),
      error: consistent ? null : ('PCB DRC state=' + state + ', failedItems=' + failedItems + ', totalCount=' + totalCount + ', violations=' + violations.length),
    };
  } catch (e) {
    const msg = String(e && e.message || e);
    const code = (e && e.code) || (msg.includes('INCOMPLETE_RESULT') ? 'INCOMPLETE_RESULT' : 'DRC_EXECUTION_ERROR');
    const hist = code === 'FOCUS_DRIFT_DETECTED' || code === 'PROJECT_DRIFT_DETECTED'
      ? { ok: false, data: null }
      : await __safe(() => eda.pcb_Drc.getDrcResult());
    return {
      status: 'FAILED',
      checkedAt: startedAt,
      state: 'incomplete',
      totalCount: 0,
      failedItems: 1,
      violations: [],
      errorCode: code,
      error: msg,
      incompleteError: msg,
      historicalFallback: hist.ok ? hist.data : null,
    };
  }
};
`;

export function wrapPcbTransaction(userCode, groupName = 'lceda-online-edit') {
  const safeName = JSON.stringify(String(groupName || 'lceda-online-edit'));
  return [
    `const __txRes = await eda.pcb_Document.beginCommandGroup(${safeName});`,
    `if (!__txRes || !__txRes.groupId) {`,
    `  throw Object.assign(new Error('beginCommandGroup failed: ensure a PCB document is active in this session'), { code: 'TX_BEGIN_FAILED' });`,
    `}`,
    `const __txGroupId = __txRes.groupId;`,
    `let __txCommitted = false;`,
    `try {`,
    `  const __txValue = await (async () => {`,
    String(userCode || ''),
    `  })();`,
    `  if (__txValue?.ok !== true || __txValue?.verified !== true) {`,
    `    throw Object.assign(new Error('Transaction script returned business failure (expected { ok:true, verified:true } after readback)'), { code: 'TX_BUSINESS_FAILURE', value: __txValue });`,
    `  }`,
    `  const __commitOk = await eda.pcb_Document.commitCommandGroup(__txGroupId);`,
    `  if (!__commitOk) {`,
    `    throw Object.assign(new Error('commitCommandGroup returned false for group ' + __txGroupId), { code: 'TX_COMMIT_FAILED' });`,
    `  }`,
    `  __txCommitted = true;`,
    `  return { transaction: { groupId: __txGroupId, name: ${safeName}, committed: true }, result: __txValue };`,
    `} catch (__txErr) {`,
    `  if (!__txCommitted) {`,
    `    let __rbOk = false;`,
    `    let __rbErr = null;`,
    `    try {`,
    `      __rbOk = Boolean(await eda.pcb_Document.rollbackCommandGroup(__txGroupId));`,
    `    } catch (e) {`,
    `      __rbErr = String(e && e.message || e);`,
    `    }`,
    `    if (!__rbOk) {`,
    `      const __msg = 'ROLLBACK_FAILED for group ' + __txGroupId + ' (rollbackError=' + (__rbErr || 'returned false') + ') after original error: ' + String(__txErr && __txErr.message || __txErr);`,
    `      throw Object.assign(new Error(__msg), { code: 'ROLLBACK_FAILED', groupId: __txGroupId, originalError: String(__txErr && __txErr.message || __txErr), rollbackError: __rbErr || 'returned false' });`,
    `    }`,
    `  }`,
    `  throw __txErr;`,
    `}`,
  ].join('\n');
}

export function validateJsonObjectArg(raw) {
  if (raw === undefined || raw === null || raw === '') return undefined;
  let parsed;
  try {
    parsed = typeof raw === 'string' ? parseJsonText(raw, '--args') : raw;
  } catch (err) {
    throw Object.assign(new Error(`--args must be valid JSON object: ${err.message}`), { code: 'INVALID_ARGS_JSON' });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw Object.assign(
      new Error('--args must be a JSON object (arrays and primitives are rejected by lceda-pro CLI)'),
      { code: 'INVALID_ARGS_TYPE' },
    );
  }
  return JSON.stringify(parsed);
}

export function normalizeColor(raw) {
  if (raw === undefined || raw === null || raw === '') return { r: 255, g: 48, b: 48, alpha: 1 };
  const rawParts = String(raw).split(',');
  if (rawParts.length < 3 || rawParts.length > 4 || rawParts.some((s) => s.trim() === '')) {
    throw Object.assign(new Error('--color must be "r,g,b" or "r,g,b,alpha" with non-empty numbers'), { code: 'INVALID_COLOR' });
  }
  const parts = rawParts.map((s) => Number(s.trim()));
  if (parts.some((n) => !Number.isFinite(n))) {
    throw Object.assign(new Error('--color components must be finite numbers'), { code: 'INVALID_COLOR' });
  }
  const [r, g, b] = parts;
  const alpha = parts.length === 4 ? parts[3] : 1;
  if (r < 0 || r > 255 || g < 0 || g > 255 || b < 0 || b > 255) {
    throw Object.assign(new Error('--color RGB values must be in range 0..255'), { code: 'INVALID_COLOR' });
  }
  if (alpha < 0 || alpha > 1) {
    throw Object.assign(new Error('--color alpha must be in range 0..1'), { code: 'INVALID_COLOR' });
  }
  return { r, g, b, alpha };
}

export function validateMarkers(input) {
  const payload = Array.isArray(input)
    ? { target: null, markers: input }
    : (input && typeof input === 'object' && Array.isArray(input.markers))
      ? { target: input.target || null, markers: input.markers, schema: input.schema || null, runId: input.runId || null }
      : null;

  if (!payload) {
    throw Object.assign(new Error('Markers payload must be a JSON array or an object with a `markers` array'), { code: 'INVALID_MARKERS' });
  }
  const markers = payload.markers;
  if (markers.length === 0) {
    throw Object.assign(new Error('Markers array must be non-empty'), { code: 'INVALID_MARKERS' });
  }
  const allowed = new Set(['point', 'circle', 'line', 'arc', 'rectangle']);
  for (let i = 0; i < markers.length; i += 1) {
    const m = markers[i];
    if (!m || typeof m !== 'object' || !allowed.has(m.type)) {
      throw Object.assign(new Error(`Marker[${i}] has invalid type (expected point|circle|line|arc|rectangle)`), { code: 'INVALID_MARKERS' });
    }
    if (m.type === 'point' && (!Number.isFinite(m.x) || !Number.isFinite(m.y))) {
      throw Object.assign(new Error(`Marker[${i}] point requires finite numeric x and y`), { code: 'INVALID_MARKERS' });
    }
    if (m.type === 'circle' && (!Number.isFinite(m.x) || !Number.isFinite(m.y) || !Number.isFinite(m.r) || m.r <= 0)) {
      throw Object.assign(new Error(`Marker[${i}] circle requires finite numeric x, y and positive r > 0`), { code: 'INVALID_MARKERS' });
    }
    if (m.type === 'line') {
      if (!Number.isFinite(m.startX) || !Number.isFinite(m.startY) || !Number.isFinite(m.endX) || !Number.isFinite(m.endY)) {
        throw Object.assign(new Error(`Marker[${i}] line requires finite startX, startY, endX, endY`), { code: 'INVALID_MARKERS' });
      }
      if (m.startX === m.endX && m.startY === m.endY) {
        throw Object.assign(new Error(`Marker[${i}] line is degenerate (zero length)`), { code: 'INVALID_MARKERS' });
      }
    }
    if (m.type === 'arc') {
      if (!Number.isFinite(m.startX) || !Number.isFinite(m.startY) || !Number.isFinite(m.endX) || !Number.isFinite(m.endY) || !Number.isFinite(m.angle) || m.angle === 0) {
        throw Object.assign(new Error(`Marker[${i}] arc requires finite startX, startY, endX, endY and non-zero angle`), { code: 'INVALID_MARKERS' });
      }
    }
    if (m.type === 'rectangle') {
      if (!Number.isFinite(m.left) || !Number.isFinite(m.right) || !Number.isFinite(m.top) || !Number.isFinite(m.bottom)) {
        throw Object.assign(new Error(`Marker[${i}] rectangle requires finite left, right, top, bottom`), { code: 'INVALID_MARKERS' });
      }
      if (m.left === m.right || m.top === m.bottom) {
        throw Object.assign(new Error(`Marker[${i}] rectangle is degenerate (zero width or height)`), { code: 'INVALID_MARKERS' });
      }
    }
  }
  return payload;
}

export function buildInspectScript() {
  return `
${ONLINE_RUNTIME_HELPERS}
const env = {
  isClient: await __safe(() => eda.sys_Environment.isClient()),
  isHalfOfflineMode: await __safe(() => eda.sys_Environment.isHalfOfflineMode()),
  editorVersion: await __safe(() => eda.sys_Environment.getEditorCurrentVersion(false)),
  semanticVersion: await __safe(() => eda.sys_Environment.getEditorCurrentVersion(true)),
};
const project = await __safe(() => eda.dmt_Project.getCurrentProjectInfo());
const readyState = await __safe(() => eda.dmt_Project.getReadyState());
const currentDocument = await __safe(() => eda.dmt_SelectControl.getCurrentDocumentInfo());
const splitTree = await __safe(() => eda.dmt_EditorControl.getSplitScreenTree());
const tabs = [];
if (splitTree.ok && splitTree.data) {
  (function walk(node) {
    if (!node) return;
    if (Array.isArray(node.tabs)) {
      for (const t of node.tabs) tabs.push({ title: t.title, tabId: t.tabId, documentType: t.documentType });
    }
    if (Array.isArray(node.children)) node.children.forEach(walk);
  })(splitTree.data);
}
const boards = await __safe(() => eda.dmt_Board.getAllBoardsInfo());
const schematics = await __safe(() => eda.dmt_Schematic.getAllSchematicsInfo());
const schematicPages = await __safe(() => eda.dmt_Schematic.getAllSchematicPagesInfo());
const currentSchematicPage = await __safe(() => eda.dmt_Schematic.getCurrentSchematicPageInfo());
const pcbs = await __safe(() => eda.dmt_Pcb.getAllPcbsInfo());
const currentPcb = await __safe(() => eda.dmt_Pcb.getCurrentPcbInfo());

let activeDocumentCounts = null;
let activePcbSummary = null;
const docType = currentDocument.ok && currentDocument.data ? currentDocument.data.documentType : null;
if (docType === 1) {
  const comps = await __safe(() => eda.sch_PrimitiveComponent.getAll(undefined, false));
  activeDocumentCounts = { scope: 'active_schematic_page_only', componentCount: comps.ok && Array.isArray(comps.data) ? comps.data.length : null };
} else if (docType === 3) {
  const comps = await __safe(() => eda.pcb_PrimitiveComponent.getAll());
  activeDocumentCounts = { scope: 'active_pcb_only', componentCount: comps.ok && Array.isArray(comps.data) ? comps.data.length : null };
  activePcbSummary = {
    name: currentPcb.ok && currentPcb.data ? currentPcb.data.name : null,
    uuid: currentPcb.ok && currentPcb.data ? currentPcb.data.uuid : null,
    stackup: await __safe(() => eda.pcb_Layer.getStackup()),
    lastDrcResult: await __safe(() => eda.pcb_Drc.getDrcResult()),
  };
}
return {
  env, project, readyState, currentDocument, tabs, boards,
  schematics, schematicPages, currentSchematicPage, pcbs, currentPcb,
  activeDocumentCounts, activePcbSummary,
};
`;
}

export function buildSnapshotScript(opts = {}) {
  const includeScreenshots = opts.includeScreenshots !== false;
  return `
${ONLINE_RUNTIME_HELPERS}
const INCLUDE_SHOTS = ${JSON.stringify(includeScreenshots)};
const projectReady = await __safe(() => eda.dmt_Project.waitForReady());
const initialFocus = await __captureInitialFocus();
let payload = null;
let fatalError = null;

try {
  const project = await __safe(() => eda.dmt_Project.getCurrentProjectInfo());
  const projectUuid = (project.ok && project.data && project.data.uuid) || null;
  const pagesRes = await __safe(() => eda.dmt_Schematic.getAllSchematicPagesInfo());
  const pcbsRes = await __safe(() => eda.dmt_Pcb.getAllPcbsInfo());
  const pages = pagesRes.ok && Array.isArray(pagesRes.data) ? pagesRes.data : [];
  const pcbs = pcbsRes.ok && Array.isArray(pcbsRes.data) ? pcbsRes.data : [];

  const pageStatuses = [];
  const schScreenshots = [];
  const schOverlaps = [];
  let schComponents = [];
  let schNetlistRaw = null;
  let schDrc = null;
  let schConsistent = null;

  for (let idx = 0; idx < pages.length; idx += 1) {
    const p = pages[idx];
    try {
      await __activateAndVerify(p.uuid, projectUuid, 30000);
      const ov = await __safe(() => eda.sch_Document.checkComponentOverlaps());
      await __assertStillActive(p.uuid, projectUuid, 'sch_page_' + (idx + 1));
      schOverlaps.push({ page: p.name, uuid: p.uuid, result: ov });
      if (INCLUDE_SHOTS) {
        const shot = await __safe(async () => __toBase64(await eda.sch_ManufactureData.getPngFile(p.name || ('page_' + (idx + 1)), { width: 1600 })));
        await __assertStillActive(p.uuid, projectUuid, 'sch_shot_' + (idx + 1));
        schScreenshots.push({ page: p.name || ('page_' + (idx + 1)), uuid: p.uuid, shot });
      }
      pageStatuses.push({ name: p.name, uuid: p.uuid, status: 'COMPLETE' });
    } catch (e) {
      pageStatuses.push({ name: p.name, uuid: p.uuid, status: 'FAILED', error: String(e && e.message || e), code: e && e.code || null });
    }
  }

  if (pages.length > 0 && pageStatuses.every((x) => x.status === 'COMPLETE')) {
    schConsistent = await __safe(() => eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 30000 }));
    const compsRes = await __safe(() => eda.sch_PrimitiveComponent.getAll(undefined, true));
    if (compsRes.ok && Array.isArray(compsRes.data)) {
      schComponents = compsRes.data.map((c) => ({
        id: c.getState_PrimitiveId ? c.getState_PrimitiveId() : null,
        designator: c.getState_Designator ? c.getState_Designator() : null,
        name: c.getState_Name ? c.getState_Name() : null,
        componentType: c.getState_ComponentType ? c.getState_ComponentType() : null,
        x: c.getState_X ? c.getState_X() : null,
        y: c.getState_Y ? c.getState_Y() : null,
        rotation: c.getState_Rotation ? c.getState_Rotation() : null,
        supplierId: c.getState_SupplierId ? c.getState_SupplierId() : null,
        manufacturerId: c.getState_ManufacturerId ? c.getState_ManufacturerId() : null,
      }));
    }
    schNetlistRaw = await __safe(async () => {
      const f = await eda.sch_ManufactureData.getNetlistFile('snapshot_netlist', 'JLCEDA');
      if (f) return await f.text();
      return await eda.sch_Netlist.getNetlist('JLCEDA');
    });
    schDrc = await __safe(() => eda.sch_Drc.check(true, false, true));
  }

  const pcbSnapshots = [];
  for (let i = 0; i < pcbs.length; i += 1) {
    const pcb = pcbs[i];
    try {
      const { tabId } = await __activateAndVerify(pcb.uuid, projectUuid, 30000);
      const compsRes = await __safe(() => eda.pcb_PrimitiveComponent.getAll());
      await __assertStillActive(pcb.uuid, projectUuid, 'snapshot_pcb_comps');
      const components = (compsRes.ok && Array.isArray(compsRes.data))
        ? compsRes.data.map((c) => ({
            id: c.getState_PrimitiveId ? c.getState_PrimitiveId() : null,
            designator: c.getState_Designator ? c.getState_Designator() : null,
            name: c.getState_Name ? c.getState_Name() : null,
            layer: c.getState_Layer ? c.getState_Layer() : null,
            x: c.getState_X ? c.getState_X() : null,
            y: c.getState_Y ? c.getState_Y() : null,
            rotation: c.getState_Rotation ? c.getState_Rotation() : null,
            locked: c.getState_PrimitiveLock ? c.getState_PrimitiveLock() : false,
          }))
        : [];
      const ratlines = await __collectAllRatlines(pcb.uuid, projectUuid);
      if (ratlines.code === 'FOCUS_DRIFT_DETECTED' || ratlines.code === 'PROJECT_DRIFT_DETECTED') {
        throw Object.assign(new Error(ratlines.error), { code: ratlines.code });
      }
      const pcbDrc = await __runDetailedPcbDrc(pcb.uuid, projectUuid);
      if (pcbDrc.errorCode === 'FOCUS_DRIFT_DETECTED' || pcbDrc.errorCode === 'PROJECT_DRIFT_DETECTED') {
        throw Object.assign(new Error(pcbDrc.error), { code: pcbDrc.errorCode });
      }
      const pcbNetlist = await __safe(() => eda.pcb_Net.getNetlist('JLCEDA'));
      await __assertStillActive(pcb.uuid, projectUuid, 'snapshot_pcb_netlist');
      const stackup = await __safe(() => eda.pcb_Layer.getStackup());
      let pcbShot = null;
      if (INCLUDE_SHOTS) {
        pcbShot = await __safe(async () => {
          try { await eda.pcb_Document.zoomToBoardOutline(); } catch (_) {}
          await new Promise((r) => setTimeout(r, 400));
          await __assertStillActive(pcb.uuid, projectUuid, 'snapshot_pcb_shot');
          return __toBase64(await eda.dmt_EditorControl.getCurrentRenderedAreaImage(tabId));
        });
      }
      pcbSnapshots.push({
        status: 'COMPLETE',
        name: pcb.name,
        uuid: pcb.uuid,
        componentCount: components.length,
        components,
        ratlines,
        pcbDrc,
        pcbNetlist,
        stackup,
        pcbShot,
      });
    } catch (e) {
      pcbSnapshots.push({
        status: 'FAILED',
        name: pcb.name,
        uuid: pcb.uuid,
        error: String(e && e.message || e),
        code: e && e.code || null,
      });
    }
  }

  payload = {
    capturedAt: new Date().toISOString(),
    projectReady,
    project,
    schematicPageCount: pages.length,
    pageStatuses,
    schConsistent,
    schComponents,
    schOverlaps,
    schNetlistRaw,
    schDrc,
    schScreenshots,
    pcbSnapshots,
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

/**
 * Target-verified canvas marker script (R2-P1-02):
 * When target.documentUuid is provided, ALWAYS ignores any stale tabId from file/args and
 * resolves the freshly verified active tabId for target.documentUuid!
 */
export function buildMarkerScript({ markers, target = null, color, lineWidth, zoom, tabId }) {
  return `
${ONLINE_RUNTIME_HELPERS}
const markers = ${JSON.stringify(markers)};
const target = ${JSON.stringify(target)};
const color = ${JSON.stringify(color)};
const lineWidth = ${JSON.stringify(lineWidth)};
const zoom = ${JSON.stringify(Boolean(zoom))};
const explicitTabId = ${tabId ? JSON.stringify(String(tabId)) : 'undefined'};
let resolvedTabId = undefined;

if (target && target.projectUuid) {
  const proj = await eda.dmt_Project.getCurrentProjectInfo();
  if (!proj || proj.uuid !== target.projectUuid) {
    throw Object.assign(new Error('MARKER_PROJECT_MISMATCH: expected project ' + target.projectUuid + ', got ' + (proj && proj.uuid)), { code: 'MARKER_PROJECT_MISMATCH' });
  }
}

if (target && target.documentUuid) {
  const cur = await eda.dmt_SelectControl.getCurrentDocumentInfo();
  if (!cur || cur.uuid !== target.documentUuid) {
    const activated = await __activateAndVerify(target.documentUuid, target.projectUuid || null, 30000);
    resolvedTabId = activated.tabId;
  } else {
    // Always use the LIVE tabId of the verified target document, never a potentially stale saved tabId
    resolvedTabId = cur.tabId;
  }
  await __assertStillActive(target.documentUuid, target.projectUuid || null, 'before_draw_markers');
} else {
  resolvedTabId = explicitTabId;
}

const ok = await eda.dmt_EditorControl.generateIndicatorMarkers(markers, color, lineWidth, zoom, resolvedTabId);
if (!ok) {
  throw Object.assign(new Error('generateIndicatorMarkers returned false (unsupported canvas or invalid tabId)'), { code: 'MARKER_DRAW_FAILED' });
}
const activeDoc = await __safe(() => eda.dmt_SelectControl.getCurrentDocumentInfo());
return {
  marked: markers.length,
  tabId: resolvedTabId || (activeDoc.ok && activeDoc.data ? activeDoc.data.tabId : null),
  documentUuid: activeDoc.ok && activeDoc.data ? activeDoc.data.uuid : null,
};
`;
}

/**
 * Private internal runner for trusted built-in read-only/annotation scripts.
 * NOT exported directly so arbitrary caller scripts cannot bypass assertSafeCode().
 */
function invokeInternal(bin, sessionId, code, opts = {}) {
  const argsJson = validateJsonObjectArg(opts.args);
  let scriptBody = String(code);
  let passCliArgs = argsJson;

  if (argsJson !== undefined && Buffer.byteLength(argsJson, 'utf8') > MAX_INLINE_ARGS_BYTES) {
    scriptBody = `const __CLI__ = Object.freeze({ args: ${argsJson} });\n${scriptBody}`;
    passCliArgs = undefined;
  }

  const runner = opts.runner || runCli;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lceda-ctl-'));
  const tmpFile = path.join(tmpDir, 'invoke.js');
  fs.writeFileSync(tmpFile, scriptBody, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  try {
    const cliArgs = ['invoke', '--session', String(sessionId), '--code-file', tmpFile];
    if (passCliArgs !== undefined) cliArgs.push('--args', passCliArgs);
    if (opts.timeout) cliArgs.push('--timeout', String(Number(opts.timeout)));
    if (opts.extUuid) cliArgs.push('--ext-uuid', String(opts.extUuid));
    if (opts.fn) cliArgs.push('--fn', String(opts.fn));
    const timeoutMs = Number(opts.timeout || 120000) + 15000;
    return runner(bin, cliArgs, { timeout: timeoutMs });
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  }
}

/**
 * Public execution boundary for user/AI scripts.
 * ALWAYS enforces `assertSafeCode()`; accepts NO bypass / trust flag.
 */
export function invokeCode(bin, sessionId, code, opts = {}) {
  const allowDestructive = parseStrictBool(opts.allowDestructive, 'allow-destructive', false);
  assertSafeCode(code, { allowDestructive });
  return invokeInternal(bin, sessionId, code, opts);
}

/**
 * Restricted read-only execution bridge for companion built-in scripts (e.g. lceda-pcb-review extract).
 * Enforces read-only safety check (allowDestructive is hard-coded false; order/destructive APIs impossible).
 */
export function invokeReadOnlyScript(bin, sessionId, code, opts = {}) {
  const allowDestructive = false;
  // Built-in read-only scripts still must NEVER contain order or destructive APIs
  const cleaned = stripComments(code);
  for (const api of [...PROHIBITED_ORDER_APIS, ...DESTRUCTIVE_APIS]) {
    if (new RegExp(`\\b${api}\\b`).test(cleaned)) {
      throw Object.assign(new Error(`Read-only bridge refused script containing prohibited/destructive API "${api}"`), { code: 'READONLY_POLICY_VIOLATION' });
    }
  }
  void allowDestructive;
  return invokeInternal(bin, sessionId, code, opts);
}

/**
 * Strict allowlist session closing: ONLY unique `origin === 'cli'` sessions may be closed.
 */
export function safeCloseSession(bin, sessionId, opts = {}) {
  const destroy = parseStrictBool(opts.destroy, 'destroy', false);
  const runner = opts.runner || runCli;
  const listRes = runner(bin, ['session', 'list'], { timeout: 30000 });
  if (!listRes || !listRes.ok || !Array.isArray(listRes.value)) {
    return {
      ok: false,
      error: {
        code: 'SESSION_LIST_FAILED',
        message: 'Unable to verify session origin before closing',
        detail: (listRes && listRes.error) || null,
      },
    };
  }
  const matches = listRes.value.filter((s) => String(s.sessionId) === String(sessionId));
  if (matches.length === 0) {
    return {
      ok: false,
      error: { code: 'SESSION_NOT_FOUND', message: `Session ${sessionId} not found in active session list` },
    };
  }
  if (matches.length > 1) {
    return {
      ok: false,
      error: { code: 'AMBIGUOUS_SESSION_ID', message: `Multiple sessions matched id ${sessionId}; refusing to close ambiguously.` },
    };
  }
  const target = matches[0];
  if (target.origin !== 'cli') {
    return {
      ok: false,
      error: {
        code: 'SESSION_ORIGIN_PROTECTED',
        message: `Refusing to close protected session (sessionId=${sessionId}, origin=${JSON.stringify(target.origin ?? null)}, title="${target.title || ''}"). Only origin==="cli" sessions may be closed.`,
      },
    };
  }
  const cliArgs = ['session', 'close', '--session', String(sessionId)];
  if (destroy) cliArgs.push('--destroy', 'true');
  return runner(bin, cliArgs, { timeout: 30000 });
}

function writeOutput(obj, exitCode = 0) {
  process.stdout.write(`${JSON.stringify(obj, null, 2)}\n`);
  if (exitCode !== 0) process.exitCode = exitCode;
}

function requireSessionArg(args) {
  if (!args.session || args.session === true) {
    throw Object.assign(new Error('--session <sessionId> is required'), { code: 'MISSING_SESSION' });
  }
  return String(args.session);
}

function requireBin(args) {
  const hasCliFlag = Boolean(args.__presentFlags && args.__presentFlags.has('cli'));
  const bin = findCli(hasCliFlag ? args.cli : undefined, hasCliFlag);
  if (!bin) {
    throw Object.assign(
      new Error(`lceda-pro / easyeda-pro executable not found. Install JLCEDA Pro V${MIN_FULL_VERSION}+ or pass --cli / set LCEDA_PRO_CLI.`),
      { code: 'CLI_NOT_FOUND' },
    );
  }
  return bin;
}

function cmdDoctor(args) {
  const bin = requireBin(args);
  const helpRes = runCli(bin, ['--help'], { raw: true, timeout: 15000 });
  const cliOk = Boolean(helpRes && helpRes.ok);
  const cliVersion = cliOk ? extractHelpVersion(helpRes.stdout) : null;
  const docRes = runCli(bin, ['doctor'], { timeout: 30000 });
  const docOk = Boolean(docRes && docRes.ok);
  const connected = Boolean(docOk && docRes.value && docRes.value.connected);
  const bridgeVersion = (docOk && docRes.value && docRes.value.bridgeVersion) || null;
  const versionMatch = (docOk && docRes.value) ? docRes.value.versionMatch : null;
  let mode = null;
  let modeError = null;
  if (connected) {
    const modeRes = runCli(bin, ['mode', 'query'], { timeout: 15000 });
    if (modeRes && modeRes.ok && modeRes.value) mode = modeRes.value.mode;
    else modeError = (modeRes && modeRes.error) || null;
  }

  const effectiveVersion = bridgeVersion || cliVersion;
  const baseVersionOk = versionAtLeast(effectiveVersion, MIN_BASE_VERSION);
  const fullVersionOk = versionAtLeast(effectiveVersion, MIN_FULL_VERSION);
  const readyForLiveCommands = Boolean(cliOk && docOk && connected && versionMatch !== false && fullVersionOk);

  let note;
  if (!docOk) {
    note = `Doctor command failed (${(docRes && docRes.error && docRes.error.code) || 'UNKNOWN'}): ${(docRes && docRes.error && docRes.error.message) || 'check CLI availability'}`;
  } else if (!connected) {
    note = 'Bridge is not connected (desktop client is not running or bridge unavailable). Launch JLCEDA Pro desktop client and open your project.';
  } else if (versionMatch === false) {
    note = 'Bridge reports versionMatch=false; restart JLCEDA Pro desktop client before invoking commands.';
  } else if (!fullVersionOk) {
    note = `Detected version ${effectiveVersion} is below full-capability floor ${MIN_FULL_VERSION} (base tool floor is ${MIN_BASE_VERSION}).`;
  } else if (mode === 'ONLINE') {
    note = 'Client connected in ONLINE mode: attach to user session via `sessions`; never run `mode switch` or close user windows.';
  } else {
    note = 'Client connected and full capabilities ready.';
  }

  writeOutput({
    ok: readyForLiveCommands,
    value: {
      bin, cliOk,
      cliError: cliOk ? null : (helpRes.error || { exitStatus: helpRes.exitStatus, stderrPreview: String(helpRes.stderr || '').slice(0, 300) }),
      doctorOk: docOk,
      doctorError: docOk ? null : (docRes.error || null),
      cliVersion, bridgeVersion, connected,
      endpoint: (docOk && docRes.value) ? docRes.value.endpoint : null,
      versionMatch, mode, modeError,
      minBaseVersion: MIN_BASE_VERSION, minFullVersion: MIN_FULL_VERSION,
      baseVersionOk, fullVersionOk, readyForLiveCommands, note,
    },
  }, readyForLiveCommands ? 0 : 1);
}

function cmdSessions(args) {
  const bin = requireBin(args);
  const res = runCli(bin, ['session', 'list'], { timeout: 30000 });
  if (!res.ok) return writeOutput(res, 1);
  const list = Array.isArray(res.value) ? res.value : [];
  const annotated = list.map((s) => {
    const isCliOwned = s.origin === 'cli';
    return {
      ...s,
      isUserOwned: s.origin === 'user',
      isProtected: !isCliOwned,
      safetyNote: isCliOwned
        ? 'CLI WINDOW — safe to close with --destroy after completion'
        : `PROTECTED WINDOW (origin=${JSON.stringify(s.origin ?? null)}) — attach for read/edit; NEVER call session close or abort`,
    };
  });
  writeOutput({ ok: true, value: { count: annotated.length, sessions: annotated } });
}

function cmdDoc(args) {
  const bin = requireBin(args);
  const useFormat = parseStrictBool(args.format, 'format', false);
  const sub = useFormat ? 'format' : 'api';
  const cliArgs = ['doc', sub];
  if (args.search && args.search !== true) {
    cliArgs.push('--search', String(args.search));
  } else {
    if (args.class && args.class !== true) cliArgs.push('--class-name', String(args.class));
    if (args.method && args.method !== true && sub === 'api') cliArgs.push('--method-name', String(args.method));
  }
  const res = runCli(bin, cliArgs, { timeout: 30000 });
  writeOutput(res, res.ok ? 0 : 1);
}

function cmdInspect(args) {
  const bin = requireBin(args);
  const sessionId = requireSessionArg(args);
  if (!parseStrictBool(args['skip-version-check'], 'skip-version-check', false)) {
    ensureClientVersionGate(bin, { minVersion: MIN_BASE_VERSION });
  }
  const res = invokeInternal(bin, sessionId, buildInspectScript(), { timeout: Number(args.timeout || 60000) });
  writeOutput(res, res.ok ? 0 : 1);
}

function sanitizeFileName(name) {
  return String(name || 'unnamed').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80);
}

function cmdSnapshot(args) {
  const bin = requireBin(args);
  const sessionId = requireSessionArg(args);
  if (!args.out || args.out === true) {
    throw Object.assign(new Error('--out <snapshotDir> is required'), { code: 'MISSING_OUT' });
  }
  if (!parseStrictBool(args['skip-version-check'], 'skip-version-check', false)) {
    ensureClientVersionGate(bin, { minVersion: MIN_FULL_VERSION });
  }
  const outDir = path.resolve(String(args.out));
  fs.mkdirSync(outDir, { recursive: true });
  const noShots = parseStrictBool(args['no-screenshots'], 'no-screenshots', false);
  const res = invokeInternal(bin, sessionId, buildSnapshotScript({ includeScreenshots: !noShots }), {
    timeout: Number(args.timeout || 180000),
  });
  if (!res.ok) return writeOutput(res, 1);

  const data = res.value || {};
  const writtenFiles = [];
  const writeJson = (rel, obj) => {
    const fp = path.join(outDir, rel);
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    fs.writeFileSync(fp, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
    writtenFiles.push(rel.replace(/\\/g, '/'));
  };

  writeJson('project.json', data.project || null);
  writeJson('sch-components.json', data.schComponents || []);
  writeJson('sch-overlaps.json', data.schOverlaps || []);
  writeJson('sch-drc.json', data.schDrc || null);

  let schNetlistOk = false;
  if (data.schNetlistRaw && data.schNetlistRaw.ok && typeof data.schNetlistRaw.data === 'string') {
    try {
      writeJson('sch-netlist.json', parseJsonText(data.schNetlistRaw.data, 'sch-netlist'));
      schNetlistOk = true;
    } catch (_) {
      fs.writeFileSync(path.join(outDir, 'sch-netlist.txt'), data.schNetlistRaw.data, 'utf8');
      writtenFiles.push('sch-netlist.txt');
    }
  } else {
    writeJson('sch-netlist-error.json', data.schNetlistRaw || null);
  }

  for (let i = 0; i < (data.schScreenshots || []).length; i += 1) {
    const item = data.schScreenshots[i];
    if (item && item.shot && item.shot.ok && item.shot.data && item.shot.data.base64) {
      const rel = path.join('screenshots', `sch-${i + 1}-${sanitizeFileName(item.page)}.png`);
      const fp = path.join(outDir, rel);
      fs.mkdirSync(path.dirname(fp), { recursive: true });
      fs.writeFileSync(fp, Buffer.from(item.shot.data.base64, 'base64'));
      writtenFiles.push(rel.replace(/\\/g, '/'));
    }
  }

  const pcbSummary = [];
  for (let i = 0; i < (data.pcbSnapshots || []).length; i += 1) {
    const p = data.pcbSnapshots[i];
    const tag = `pcb-${i + 1}-${sanitizeFileName(p.name)}`;
    if (p.status === 'COMPLETE') {
      writeJson(`${tag}-components.json`, p.components || []);
      writeJson(`${tag}-ratlines.json`, p.ratlines || null);
      writeJson(`${tag}-drc.json`, p.pcbDrc || null);
      writeJson(`${tag}-stackup.json`, p.stackup || null);
      if (p.pcbNetlist && p.pcbNetlist.ok && typeof p.pcbNetlist.data === 'string') {
        try { writeJson(`${tag}-netlist.json`, parseJsonText(p.pcbNetlist.data, `${tag}-netlist`)); } catch (_) {
          fs.writeFileSync(path.join(outDir, `${tag}-netlist.txt`), p.pcbNetlist.data, 'utf8');
          writtenFiles.push(`${tag}-netlist.txt`);
        }
      }
      if (p.pcbShot && p.pcbShot.ok && p.pcbShot.data && p.pcbShot.data.base64) {
        const rel = path.join('screenshots', `${tag}.png`);
        const fp = path.join(outDir, rel);
        fs.mkdirSync(path.dirname(fp), { recursive: true });
        fs.writeFileSync(fp, Buffer.from(p.pcbShot.data.base64, 'base64'));
        writtenFiles.push(rel.replace(/\\/g, '/'));
      }
    }
    pcbSummary.push({
      status: p.status, name: p.name, uuid: p.uuid, error: p.error || null,
      componentCount: p.componentCount ?? null,
      ratlineStatus: p.ratlines ? p.ratlines.status : null,
      ratlineCount: p.ratlines && Array.isArray(p.ratlines.items) ? p.ratlines.items.length : null,
      drcStatus: p.pcbDrc ? p.pcbDrc.status : null,
      drcPassed: Boolean(p.pcbDrc && p.pcbDrc.status === 'COMPLETE' && p.pcbDrc.state === 'passed' && p.pcbDrc.failedItems === 0 && p.pcbDrc.totalCount === 0),
    });
  }

  const allPagesComplete = (data.pageStatuses||[]).length===(data.schematicPageCount||0) && (data.pageStatuses || []).every((x) => x.status === 'COMPLETE');
  const schConsistentOk = (data.schematicPageCount || 0) === 0 || Boolean(data.schConsistent && data.schConsistent.ok && data.schConsistent.data && data.schConsistent.data.ok);
  const netsOk=(data.pcbSnapshots || []).every(p=>{
    try {return p.pcbNetlist?.ok && Object.keys(parseJsonText(p.pcbNetlist.data,'pcb')).length>0;} catch {return false;}
  });
  const allPcbsComplete = netsOk && pcbSummary.every((p) => p.status === 'COMPLETE' && p.ratlineStatus === 'COMPLETE' && p.drcStatus === 'COMPLETE');
  const focusRestored = !data.focusRestore || data.focusRestore.restored !== false;
  const baselineComplete = Boolean(
    allPagesComplete
    && schConsistentOk
    && ((data.schematicPageCount || 0) === 0 || (schNetlistOk && data.schDrc && data.schDrc.ok))
    && allPcbsComplete
    && focusRestored,
  );

  const manifest = {
    schema: 'lceda-online-snapshot/1',
    capturedAt: data.capturedAt || new Date().toISOString(),
    sessionId,
    baselineComplete,
    focusRestore: data.focusRestore || null,
    schematicPageCount: data.schematicPageCount || 0,
    pageStatuses: data.pageStatuses || [],
    schComponentCount: (data.schComponents || []).length,
    pcbSummary,
    files: writtenFiles,
  };
  writeJson('manifest.json', manifest);
  writeOutput({
    ok: baselineComplete,
    error: baselineComplete ? undefined : { code: 'SNAPSHOT_INCOMPLETE', message: 'Snapshot captured partial data; inspect manifest.json before performing edits.' },
    value: { outDir, manifest },
  }, baselineComplete ? 0 : 1);
}

function cmdInvoke(args) {
  const sessionId = requireSessionArg(args);
  let rawCode = '';
  if (args.file && args.file !== true) {
    rawCode = fs.readFileSync(path.resolve(String(args.file)), 'utf8');
  } else if (args.code && args.code !== true) {
    rawCode = String(args.code);
  } else {
    throw Object.assign(new Error('Either --file <script.js> or --code <js> is required'), { code: 'MISSING_CODE' });
  }

  const allowDestructive = parseStrictBool(args['allow-destructive'], 'allow-destructive', false);
  const dryRunWrap = parseStrictBool(args['dry-run-wrap'], 'dry-run-wrap', false);

  assertSafeCode(rawCode, { allowDestructive });

  let finalCode = rawCode;
  const txPcbRaw = args['tx-pcb'];
  let useTxPcb = false;
  let txGroupName = 'lceda-online-edit';
  if (txPcbRaw !== undefined) {
    if (txPcbRaw === true || txPcbRaw === 'true' || txPcbRaw === '1') useTxPcb = true;
    else if (txPcbRaw === false || txPcbRaw === 'false' || txPcbRaw === '0') useTxPcb = false;
    else { useTxPcb = true; txGroupName = String(txPcbRaw); }
  }
  if (useTxPcb) finalCode = wrapPcbTransaction(rawCode, txGroupName);

  if (dryRunWrap) {
    return writeOutput({ ok: true, value: { dryRun: true, txPcb: useTxPcb, allowDestructive, code: finalCode } });
  }

  const bin = requireBin(args);
  if (!parseStrictBool(args['skip-version-check'], 'skip-version-check', false)) {
    ensureClientVersionGate(bin, { minVersion: useTxPcb ? MIN_BASE_VERSION : MIN_FULL_VERSION });
  }
  const res = invokeCode(bin, sessionId, finalCode, {
    args: args.args,
    timeout: Number(args.timeout || 120000),
    extUuid: args['ext-uuid'],
    fn: args.fn,
    allowDestructive,
  });
  writeOutput(res, res.ok ? 0 : 1);
}

function cmdMark(args) {
  const bin = requireBin(args);
  const sessionId = requireSessionArg(args);
  if (!args.file || args.file === true) {
    throw Object.assign(new Error('--file <markers.json> is required'), { code: 'MISSING_MARKERS_FILE' });
  }
  if (!parseStrictBool(args['skip-version-check'], 'skip-version-check', false)) {
    ensureClientVersionGate(bin, { minVersion: MIN_BASE_VERSION });
  }
  const parsed = parseJsonText(fs.readFileSync(path.resolve(String(args.file)), 'utf8'), 'markers file');
  const validated = validateMarkers(parsed);
  const color = normalizeColor(args.color);
  const lineWidth = args['line-width'] ? Number(args['line-width']) : 2;
  if (!Number.isFinite(lineWidth) || lineWidth <= 0) {
    throw Object.assign(new Error('--line-width must be a positive number'), { code: 'INVALID_LINE_WIDTH' });
  }
  const zoom = parseStrictBool(args.zoom, 'zoom', false);
  // Only pass explicit --tab-id when target.documentUuid is NOT present (prevents stale tabId overriding UUID target)
  const explicitTabId = (!validated.target || !validated.target.documentUuid) && args['tab-id'] && args['tab-id'] !== true
    ? String(args['tab-id'])
    : undefined;
  const code = buildMarkerScript({
    markers: validated.markers,
    target: validated.target,
    color,
    lineWidth,
    zoom,
    tabId: explicitTabId,
  });
  const res = invokeInternal(bin, sessionId, code, { timeout: 45000 });
  writeOutput(res, res.ok ? 0 : 1);
}

function cmdUnmark(args) {
  const bin = requireBin(args);
  const sessionId = requireSessionArg(args);
  if (!parseStrictBool(args['skip-version-check'], 'skip-version-check', false)) {
    ensureClientVersionGate(bin, { minVersion: MIN_BASE_VERSION });
  }
  const tabIdExpr = args['tab-id'] && args['tab-id'] !== true ? JSON.stringify(String(args['tab-id'])) : 'undefined';
  const code = `const ok = await eda.dmt_EditorControl.removeIndicatorMarkers(${tabIdExpr}); return { removed: Boolean(ok) };`;
  const res = invokeInternal(bin, sessionId, code, { timeout: 30000 });
  writeOutput(res, res.ok ? 0 : 1);
}

function cmdClose(args) {
  const bin = requireBin(args);
  const sessionId = requireSessionArg(args);
  const destroy = parseStrictBool(args.destroy, 'destroy', false);
  const res = safeCloseSession(bin, sessionId, { destroy });
  writeOutput(res, res.ok ? 0 : 1);
}

const COMMANDS = {
  doctor: cmdDoctor,
  sessions: cmdSessions,
  doc: cmdDoc,
  inspect: cmdInspect,
  snapshot: cmdSnapshot,
  invoke: cmdInvoke,
  mark: cmdMark,
  unmark: cmdUnmark,
  close: cmdClose,
};

function printUsage() {
  process.stderr.write([
    'Usage: node lceda-ctl.mjs <command> [options]',
    '',
    'Commands:',
    '  doctor                                      Check CLI, bridge connection, mode, and version gates',
    '  sessions                                    List active sessions with strict protection annotations',
    '  doc [--class C] [--method M] [--search KW]  Query static editor API or format docs (--format)',
    '  inspect --session <id>                      Read-only project/board/page/PCB/active-count inspection',
    '  snapshot --session <id> --out <dir>         Save verified pre-edit baseline (checks baselineComplete)',
    '  invoke --session <id> --file <js> [--tx-pcb [name]] [--args JSON] [--allow-destructive=true]',
    '  mark --session <id> --file <markers.json>   Draw target-verified indicator markers on canvas',
    '  unmark --session <id>                       Remove canvas indicator markers',
    '  close --session <id> [--destroy=true]       Close ONLY unique origin==="cli" sessions',
    '',
  ].join('\n'));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];
  if (!cmd || cmd === 'help' || args.help || !COMMANDS[cmd]) {
    printUsage();
    process.exitCode = cmd && !args.help ? 2 : 0;
  } else {
    try {
      COMMANDS[cmd](args);
    } catch (err) {
      writeOutput({
        ok: false,
        error: {
          code: err.code || 'LCEDA_CTL_ERROR',
          message: String(err && err.message || err),
          hits: err.hits || undefined,
        },
      }, 1);
    }
  }
}
