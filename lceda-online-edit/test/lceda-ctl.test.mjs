import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';

import {
  MIN_BASE_VERSION,
  MIN_FULL_VERSION,
  assertSafeCode,
  buildInspectScript,
  buildMarkerScript,
  buildSnapshotScript,
  ensureClientVersionGate,
  extractHelpVersion,
  findCli,
  invokeCode,
  invokeReadOnlyScript,
  normalizeColor,
  parseArgs,
  parseEnvelope,
  parseJsonText,
  parseStrictBool,
  safeCloseSession,
  stripComments,
  validateJsonObjectArg,
  validateMarkers,
  versionAtLeast,
  wrapPcbTransaction,
} from '../scripts/lceda-ctl.mjs';

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

test('parseStrictBool rejects non-boolean/invalid values and handles false safely', () => {
  assert.equal(parseStrictBool(undefined, 'x', false), false);
  assert.equal(parseStrictBool(true, 'x'), true);
  assert.equal(parseStrictBool('true', 'x'), true);
  assert.equal(parseStrictBool('1', 'x'), true);
  assert.equal(parseStrictBool(false, 'x'), false);
  assert.equal(parseStrictBool('false', 'x'), false);
  assert.equal(parseStrictBool('FALSE', 'x'), false);
  assert.equal(parseStrictBool('0', 'x'), false);
  assert.throws(() => parseStrictBool('yes', 'allow-destructive'), (e) => e.code === 'INVALID_BOOL_FLAG');
  assert.throws(() => parseStrictBool(123, 'destroy'), (e) => e.code === 'INVALID_BOOL_FLAG');
});

test('parseEnvelope enforces boolean ok and filters noisy stdout/BOM', () => {
  assert.deepEqual(parseEnvelope('{"ok":true,"value":{"a":1}}'), { ok: true, value: { a: 1 } });
  assert.deepEqual(parseEnvelope('\uFEFF{"ok":false,"error":{"code":"E"}}'), { ok: false, error: { code: 'E' } });
  const noisy = '[WARN] GPU fallback\n{"notEnvelope":1}\n{"ok":true,"value":{"connected":true}}\n';
  assert.deepEqual(parseEnvelope(noisy), { ok: true, value: { connected: true } });
  assert.equal(parseEnvelope('{"value":123}'), null);
  assert.equal(parseEnvelope('[1,2,3]'), null);
  assert.equal(parseEnvelope('{"ok":"yes"}'), null);
});

test('version gating enforces 4.1.118 full floor and 4.1.94 base floor', () => {
  assert.equal(extractHelpVersion('\nJLCEDA Pro 4.1.128.eafc08c8\n'), '4.1.128.eafc08c8');
  assert.equal(MIN_FULL_VERSION, '4.1.118');
  assert.equal(MIN_BASE_VERSION, '4.1.94');
  assert.equal(versionAtLeast('4.1.128.eafc08c8', '4.1.118'), true);
  assert.equal(versionAtLeast('4.1.117', '4.1.118'), false);

  const oldRunner = () => ({ ok: true, value: { connected: true, bridgeVersion: '4.1.100', versionMatch: true } });
  assert.throws(() => ensureClientVersionGate('lceda-pro', { runner: oldRunner }), (e) => e.code === 'CLI_VERSION_TOO_OLD');
  const okRunner = () => ({ ok: true, value: { connected: true, bridgeVersion: '4.1.128', versionMatch: true } });
  assert.equal(ensureClientVersionGate('lceda-pro', { runner: okRunner }).version, '4.1.128');
});

test('assertSafeCode blocks direct, bracketed, unicode-escape, destructuring, pass-by-arg, Object.*, and reflective bypasses (R2-01)', () => {
  assert.deepEqual(assertSafeCode('return await eda.pcb_Layer.getStackup();'), { ok: true });
  assert.deepEqual(assertSafeCode('if (eda.pcb_PrimitiveArc && typeof eda.pcb_PrimitiveArc.getAll === "function") { return await eda.pcb_PrimitiveArc.getAll(); }'), { ok: true });
  assert.deepEqual(assertSafeCode('// comment mentioning placePcbOrder\nreturn 1;'), { ok: true });

  // Order APIs always blocked
  assert.throws(() => assertSafeCode('await eda.pcb_ManufactureData.placePcbOrder();', { allowDestructive: true }), (e) => e.code === 'PROHIBITED_API_BLOCKED');

  // R2-01 bypass patterns MUST ALL be blocked
  const bypasses = [
    "const k = 'place' + 'PcbOrder'; await eda.pcb_ManufactureData[k]();",
    "await eda.pcb_ManufactureData['placePcbOrder']();",
    "await eda.pcb_ManufactureData[`place${'PcbOrder'}`]();",
    'await eda.pcb_ManufactureData.\\u0070lacePcbOrder();',
    'const { placePcbOrder } = eda.pcb_ManufactureData; await placePcbOrder();',
    'const { pcb_ManufactureData: m } = eda; await m.placePcbOrder();',
    '((ns) => ns.placePcbOrder())(eda.pcb_ManufactureData);',
    'const arr = [eda.pcb_ManufactureData]; await arr[0].placePcbOrder();',
    'Object.values(eda.pcb_ManufactureData).forEach((f) => f());',
    "await eval('eda.pcb_ManufactureData.placePcbOrder()');",
    "const F = [].constructor.constructor; await F('eda', 'return 1')(eda);",
    "await Reflect.get(eda.pcb_ManufactureData, 'placePcbOrder')();",
    'with (eda.pcb_ManufactureData) { placePcbOrder(); }',
  ];
  for (const snippet of bypasses) {
    assert.throws(
      () => assertSafeCode(snippet, { allowDestructive: true }),
      (e) => e.code === 'PROHIBITED_API_BLOCKED' || e.code === 'DYNAMIC_DISPATCH_BLOCKED',
      `Bypass was NOT blocked: ${snippet}`,
    );
  }

  // Extended destructive APIs blocked unless allowDestructive=true
  for (const snippet of [
    'await eda.pcb_Document.clearRouting();',
    'await eda.dmt_Board.deleteBoard("b");',
    'await eda.sch_SourcePrimitiveComponent.remove({});',
    'await eda.pcb_Net.setNetlist("");',
    'await eda.sys_FileSystem.deleteFileInFileSystem("x");',
  ]) {
    assert.throws(() => assertSafeCode(snippet, { allowDestructive: false }), (e) => e.code === 'DESTRUCTIVE_API_BLOCKED');
    assert.throws(() => assertSafeCode(snippet, { allowDestructive: 'false' }), (e) => e.code === 'DESTRUCTIVE_API_BLOCKED');
    assert.deepEqual(assertSafeCode(snippet, { allowDestructive: true }), { ok: true });
  }
});

test('public invokeCode has NO trust bypass option (R2-02) and read-only bridge rejects destructive/order APIs', () => {
  let called = false;
  const mockRunner = () => { called = true; return { ok: true, value: 1 }; };
  // Passing trustedBuiltin: "false" or trustedBuiltin: true to public invokeCode MUST NOT bypass assertSafeCode!
  assert.throws(
    () => invokeCode('lceda-pro', 's1', 'await eda.pcb_ManufactureData.placePcbOrder();', { trustedBuiltin: 'false', runner: mockRunner }),
    (e) => e.code === 'PROHIBITED_API_BLOCKED',
  );
  assert.throws(
    () => invokeCode('lceda-pro', 's1', 'await eda.pcb_ManufactureData.placePcbOrder();', { trustedBuiltin: true, runner: mockRunner }),
    (e) => e.code === 'PROHIBITED_API_BLOCKED',
  );
  assert.throws(
    () => invokeReadOnlyScript('lceda-pro', 's1', 'await eda.pcb_Document.clearRouting();', { runner: mockRunner }),
    (e) => e.code === 'READONLY_POLICY_VIOLATION',
  );
  assert.equal(called, false);
});

test('safeCloseSession strictly allowlists unique origin==="cli" and blocks duplicate sessionId', () => {
  const calls = [];
  const mockRunner = (_bin, args) => {
    calls.push(args);
    if (args[0] === 'session' && args[1] === 'list') {
      return {
        ok: true,
        value: [
          { sessionId: 'user-1', origin: 'user', title: 'CloudBoard' },
          { sessionId: 'missing-origin', title: 'NoOrigin' },
          { sessionId: 'dup-id', origin: 'cli', title: 'Dup1' },
          { sessionId: 'dup-id', origin: 'user', title: 'Dup2' },
          { sessionId: 'cli-2', origin: 'cli', title: 'TempCLI' },
        ],
      };
    }
    return { ok: true, value: { closed: true } };
  };

  assert.equal(safeCloseSession('lceda-pro', 'user-1', { runner: mockRunner, destroy: true }).error.code, 'SESSION_ORIGIN_PROTECTED');
  assert.equal(safeCloseSession('lceda-pro', 'missing-origin', { runner: mockRunner, destroy: true }).error.code, 'SESSION_ORIGIN_PROTECTED');
  assert.equal(safeCloseSession('lceda-pro', 'dup-id', { runner: mockRunner, destroy: true }).error.code, 'AMBIGUOUS_SESSION_ID');
  assert.equal(calls.filter((c) => c[1] === 'close').length, 0);

  const ok = safeCloseSession('lceda-pro', 'cli-2', { runner: mockRunner, destroy: true });
  assert.equal(ok.ok, true);
  assert.deepEqual(calls.at(-1), ['session', 'close', '--session', 'cli-2', '--destroy', 'true']);
});

test('wrapPcbTransaction validates business failure, commit failure, and rollback failure explicitly', async () => {
  const events = [];
  const makeMockEda = ({ commitOk = true, rollbackOk = true, rollbackThrows = false } = {}) => ({
    pcb_Document: {
      async beginCommandGroup(name) { events.push(['begin', name]); return { groupId: 'grp-1' }; },
      async commitCommandGroup(id) { events.push(['commit', id]); return commitOk; },
      async rollbackCommandGroup(id) {
        events.push(['rollback', id]);
        if (rollbackThrows) throw new Error('bridge disconnected');
        return rollbackOk;
      },
    },
  });

  const okFn = new AsyncFunction('eda', wrapPcbTransaction('return { ok:true, verified:true, moved: "R5" };', 'move-R5'));
  assert.equal((await okFn(makeMockEda())).transaction.committed, true);

  events.length = 0;
  await assert.rejects(()=>new AsyncFunction('eda',wrapPcbTransaction('','empty'))(makeMockEda()),{code:'TX_BUSINESS_FAILURE'});
  events.length=0;
  const bizFailFn = new AsyncFunction('eda', wrapPcbTransaction('return { ok: false };', 'biz'));
  await assert.rejects(() => bizFailFn(makeMockEda()), (e) => e.code === 'TX_BUSINESS_FAILURE');
  assert.deepEqual(events, [['begin', 'biz'], ['rollback', 'grp-1']]);

  events.length = 0;
  const rbFailFn = new AsyncFunction('eda', wrapPcbTransaction('throw new Error("err");', 'rb-fail'));
  await assert.rejects(() => rbFailFn(makeMockEda({ rollbackOk: false })), (e) => e.code === 'ROLLBACK_FAILED');
});

test('snapshot script catches mid-capture focus drift and surfaces focusRestore status (R2-03)', async () => {
  let activeUuid = 'pcb-A';
  let step = 0;
  const mockEda = {
    dmt_Project: {
      async waitForReady() { return true; },
      async getCurrentProjectInfo() { return { uuid: 'proj-1', name: 'Demo' }; },
    },
    dmt_SelectControl: {
      async getCurrentDocumentInfo() {
        return { uuid: activeUuid, tabId: `tab-${activeUuid}`, documentType: 3, parentProjectUuid: 'proj-1' };
      },
    },
    dmt_EditorControl: {
      async openDocument(uuid) { activeUuid = uuid; return `tab-${uuid}`; },
      async waitForDocumentReady() { return true; },
      async activateDocument(tabId) { activeUuid = tabId.replace('tab-', ''); return true; },
    },
    dmt_Schematic: { async getAllSchematicPagesInfo() { return []; }, async getCurrentSchematicPageInfo() { return null; } },
    dmt_Pcb: { async getAllPcbsInfo() { return [{ uuid: 'pcb-A', name: 'BoardA' }]; }, async getCurrentPcbInfo() { return { uuid: 'pcb-A', name: 'BoardA' }; } },
    pcb_PrimitiveComponent: {
      async getAll() {
        step += 1;
        // Simulate user switching focus to pcb-B right after components read!
        if (step === 1) activeUuid = 'pcb-B';
        return [];
      },
    },
    pcb_Document: { async getRatlines() { return { items: [], hasMore: false, total: 0 }; } },
    pcb_Drc: { async checkDetailed() { throw new Error('MUST_NOT_RUN_AFTER_DRIFT'); } },
  };

  const fn = new AsyncFunction('eda', buildSnapshotScript({ includeScreenshots: false }));
  const res = await fn(mockEda);
  assert.equal(res.pcbSnapshots[0].status, 'FAILED');
  assert.equal(res.pcbSnapshots[0].code, 'FOCUS_DRIFT_DETECTED');
  assert.equal(res.focusRestore.restored, true);
  assert.equal(res.focusRestore.uuid, 'pcb-A');
});

test('buildMarkerScript ignores stale saved tabId when target.documentUuid is verified (R2-16)', async () => {
  const drawn = [];
  const mockEda = {
    dmt_Project: { async getCurrentProjectInfo() { return { uuid: 'proj-1' }; } },
    dmt_SelectControl: {
      async getCurrentDocumentInfo() {
        return { uuid: 'pcb-A', tabId: 'tab-LIVE-A', documentType: 3, parentProjectUuid: 'proj-1' };
      },
    },
    dmt_EditorControl: {
      async generateIndicatorMarkers(markers, color, lineWidth, zoom, tabId) {
        drawn.push({ count: markers.length, tabId });
        return true;
      },
    },
  };
  // Even if stale tabId "tab-STALE-B" was passed, target.documentUuid="pcb-A" MUST draw on "tab-LIVE-A"!
  const code = buildMarkerScript({
    markers: [{ type: 'circle', x: 100, y: 200, r: 50 }],
    target: { projectUuid: 'proj-1', documentUuid: 'pcb-A', tabId: 'tab-STALE-B' },
    color: { r: 255, g: 0, b: 0, alpha: 1 },
    lineWidth: 2,
    zoom: false,
    tabId: 'tab-STALE-B',
  });
  const fn = new AsyncFunction('eda', code);
  const res = await fn(mockEda);
  assert.equal(drawn[0].tabId, 'tab-LIVE-A');
  assert.equal(res.tabId, 'tab-LIVE-A');
});

test('explicit empty/missing --cli fails loudly without silent fallback (P1-10) & helpers validate edge cases', () => {
  assert.throws(() => findCli('', true), (e) => e.code === 'INVALID_EXPLICIT_CLI');
  assert.throws(() => findCli(true, true), (e) => e.code === 'INVALID_EXPLICIT_CLI');
  assert.throws(() => findCli(path.resolve(os.tmpdir(), 'non-existent-fake-lceda-bin'), true), (e) => e.code === 'EXPLICIT_CLI_NOT_FOUND');

  assert.throws(() => normalizeColor('256,0,0'), (e) => e.code === 'INVALID_COLOR');
  assert.throws(() => normalizeColor('10,,30'), (e) => e.code === 'INVALID_COLOR');
  assert.throws(() => validateMarkers([{ type: 'arc' }]), (e) => e.code === 'INVALID_MARKERS');
  assert.throws(() => validateMarkers([{ type: 'circle', x: 1, y: 2, r: -1 }]), (e) => e.code === 'INVALID_MARKERS');
  assert.deepEqual(parseJsonText('\uFEFF{"k":1}'), { k: 1 });
  assert.doesNotThrow(() => new AsyncFunction('eda', buildInspectScript()));
  assert.equal(parseArgs(['invoke', '--cli=']).__presentFlags.has('cli'), true);
  assert.throws(() => validateJsonObjectArg('[1,2]'), (e) => e.code === 'INVALID_ARGS_TYPE');
});
