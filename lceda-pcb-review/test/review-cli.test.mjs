import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REVIEW_CLI = fileURLToPath(new URL('../scripts/review.mjs', import.meta.url));

function runCli(args) {
  return spawnSync(process.execPath, [REVIEW_CLI, ...args], { encoding: 'utf8' });
}

test('demo generates synthetic bundle, mechanical audit, and interactive HTML report', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lceda-demo-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const out = path.join(tmp, 'demo');

  const res = runCli(['demo', '--out', out]);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const info = JSON.parse(res.stdout);
  assert.equal(info.ok, true);
  assert.equal(info.overallStatus, 'BLOCKED'); // intentional 4 mil P0 via must keep verdict BLOCKED

  const htmlPath = path.join(out, 'result', 'report', '01-DemoBoard', 'index.html');
  assert.equal(fs.existsSync(htmlPath), true);
  assert.equal(fs.existsSync(path.join(out, 'result', 'report', '01-DemoBoard', 'review.json')), true);
  assert.equal(fs.existsSync(path.join(out, 'result', 'report', '01-DemoBoard', 'impedance.json')), true);
  assert.equal(fs.existsSync(path.join(out, 'result', 'audit', 'mechanical-audit.json')), true);
  const html = fs.readFileSync(htmlPath, 'utf8');
  assert.match(html, /<svg id="map">/);
  assert.match(html, /DemoPowerMcu|demo-pcb-uuid-0001/);
});

test('init-spec generates key IC pin scaffold and refuses to overwrite existing file', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lceda-initspec-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const demoOut = path.join(tmp, 'demo');
  assert.equal(runCli(['demo', '--out', demoOut]).status, 0);

  const specOut = path.join(tmp, 'spec.json');
  const first = runCli(['init-spec', '--bundle', path.join(demoOut, 'bundle'), '--out', specOut]);
  assert.equal(first.status, 0, first.stdout + first.stderr);
  const spec = JSON.parse(fs.readFileSync(specOut, 'utf8'));
  assert.ok(spec.devices.U1);
  assert.ok(spec.devices.U2);
  assert.ok(spec.devices.J1);
  assert.equal(spec.devices.U1.source, '');
  assert.ok('1' in spec.devices.U1.datasheet);

  const second = runCli(['init-spec', '--bundle', path.join(demoOut, 'bundle'), '--out', specOut]);
  assert.equal(second.status, 2);
});

test('init-smt-rules keeps exclude empty and calibration source blank (never auto-approves)', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lceda-initsmt-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const demoOut = path.join(tmp, 'demo');
  assert.equal(runCli(['demo', '--out', demoOut]).status, 0);

  const rulesOut = path.join(tmp, 'rules.json');
  const res = runCli(['init-smt-rules', '--bundle', path.join(demoOut, 'bundle'), '--out', rulesOut]);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const rules = JSON.parse(fs.readFileSync(rulesOut, 'utf8'));
  assert.deepEqual(rules.exclude, {});
  assert.equal(rules.calibration.U1.source, '');
  assert.equal(rules.mmTol, 0.01);
  assert.equal(rules.degTol, 0.1);
});

test('run --enet dispatches to enet-review.mjs and writes enet-review.json + summary.json', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lceda-enet-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const enetFile = path.join(tmp, 'board.enet');
  fs.writeFileSync(enetFile, JSON.stringify({
    components: {
      a: { props: { Designator: 'R1', Name: '330R' }, pinInfoMap: { 1: { net: '3V3' }, 2: { net: 'LED_A' } } },
      b: { props: { Designator: 'LED1', Name: 'GREEN' }, pinInfoMap: { 1: { net: 'LED_A' }, 2: { net: 'GND' } } },
    },
  }), 'utf8');

  const out = path.join(tmp, 'out');
  const res = runCli(['run', '--enet', enetFile, '--out', out]);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const summary = JSON.parse(fs.readFileSync(path.join(out, 'summary.json'), 'utf8'));
  assert.equal(summary.mode, 'enet');
  assert.equal(summary.scope, 'SCH_ONLY');
  assert.equal(fs.existsSync(path.join(out, 'enet-review.json')), true);
});

test('run --bundle chains audit-bundle, audit-smt, and design-review and propagates BLOCKED exit code 1', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lceda-run-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const demoOut = path.join(tmp, 'demo');
  assert.equal(runCli(['demo', '--out', demoOut]).status, 0);

  const bom = path.join(tmp, 'BOM.csv');
  const cpl = path.join(tmp, 'CPL.csv');
  fs.writeFileSync(bom, 'Designator,Quantity,LCSC Part #\nU1,1,C100001\n', 'utf8');
  fs.writeFileSync(cpl, 'Designator,Mid X,Mid Y,Layer,Rotation\nU1,36.83,12.7,Top,0\n', 'utf8');

  const out = path.join(tmp, 'full-out');
  const res = runCli([
    'run',
    '--bundle', path.join(demoOut, 'bundle'),
    '--bom', bom,
    '--cpl', cpl,
    '--out', out,
  ]);
  assert.equal(res.status, 1, res.stdout + res.stderr);
  const summary = JSON.parse(res.stdout);
  assert.equal(summary.overallStatus, 'BLOCKED');
  assert.equal(summary.artifacts.smtResults.length, 1);
  assert.equal(summary.artifacts.smtResults[0].status, 'BLOCKED');
  assert.equal(summary.artifacts.interactiveReports.length, 1);
  assert.equal(summary.artifacts.interactiveReports[0].status, 'GENERATED');
  assert.equal(fs.existsSync(summary.artifacts.interactiveReports[0].htmlPath), true);
});

test('run rejects non-empty output directory and unpaired --bom without --cpl', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lceda-guard-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const dirty = path.join(tmp, 'dirty');
  fs.mkdirSync(dirty, { recursive: true });
  fs.writeFileSync(path.join(dirty, 'keep.txt'), 'do not wipe', 'utf8');

  const r1 = runCli(['run', '--bundle', tmp, '--out', dirty]);
  assert.equal(r1.status, 2);
  assert.equal(JSON.parse(r1.stdout).error.code, 'NON_EMPTY_OUT_DIR');

  const r2 = runCli(['run', '--bundle', tmp, '--bom', path.join(tmp, 'bom.csv'), '--out', path.join(tmp, 'fresh')]);
  assert.equal(r2.status, 2);
  assert.equal(JSON.parse(r2.stdout).error.code, 'INVALID_ARGS');
});
