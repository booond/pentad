import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import * as Tools from '../../quickshell/logic/tool-catalog.mjs';

const qml = await readFile(new URL('../../quickshell/widgets/qr/View.qml', import.meta.url), 'utf8');
const matrix = Array.from({length: 21}, () => '0'.repeat(21));
const fixtureSvg = tag => `<svg viewBox="0 0 29 29"><g transform="translate(4,4)">${tag}</g></svg>`;
const ownerCatalog = JSON.stringify({protocol:1, qrProtocol:1, qrThemes:[
  {id:'glacier',label:'Glacier',foreground:'123A59',background:'E8F7FF',gradient:'0B4B50',eyeOuter:'0B2B4D',eyeCenter:'26538A',shape:'rounded',frame:'outline',eye:'rounded'},
  {id:'berry',label:'Berry',foreground:'4D184E',background:'FFF1FB',shape:'dots',frame:'none',eye:'ring'}
]});
const maxInput = '\u{1f642}'.repeat(1024);

// Run the actual view's JavaScript with fake processes, not the live clipboard or file dialog.
function view(ready = true) {
  const methods = qml.match(/^    function \w+\([^\n]*\) \{.*?^    \}/gms);
  const initialState = Object.fromEntries([...qml.matchAll(/^    (?:readonly )?property (?:bool|int|string) (\w+): (true|false|-?\d+|'[^']*')$/gm)]
    .map(([, key, value]) => [key, value.startsWith("'") ? value.slice(1,-1) : JSON.parse(value)]));
  const bindings = [...qml.matchAll(/^    readonly property string (svg): (.+)$/gm)];
  const starting = [...qml.matchAll(/^        onStarted: \{(.*?)^        \}/gms)].map(match => match[1]);
  const activation = qml.match(/^            onActivated: function \(id\) \{(.*?)^            \}/ms)[1];
  const events = { opens: 0, copies: [], passes: [], writes: [], signals: [] };
  const worker = name => ({ running: false, stdout: { text: '' }, signal: value => events.signals.push([name, value]) });
  const clipboard = { selectAll() {}, copy() { events.copies.push(this.text); }, deselect() {} };
  const root = vm.createContext({
    ...initialState, toolsState:ready ? 'ready' : 'idle', qrThemes:Tools.qrCatalogResult(ownerCatalog), cachedMatrix:null, customForeground: Tools.qrStyles[1].foreground, customBackground: Tools.qrStyles[0].background, Tools, clipboard, resultTargets: ['test'],
    source: { text: '' }, settle: { restart() {} },
    process: worker('generation'), exportProcess: worker('export'), discovery:worker('discovery'), discoveryDeadline:{restart() {},stop() {}},
    saveDialog: { open: () => events.opens++ },
    services: {
      text: text => text,
      toolWorkspace: { setDraft() {}, receive: items => events.passes.push(items[0].value) }
    }
  });
  root.root = root;
  for (const [, name, expression] of bindings)
    Object.defineProperty(root, name, { get: () => vm.runInContext(expression, root, { timeout: 1000 }) });
  Object.defineProperty(root, 'resultItem', { get: () => ({ value: root.svg }) });
  const run = script => vm.runInContext(script, root, { timeout: 1000 });
  run(methods.join('\n') + '\nfunction activate(id) {' + activation + '}');
  const started = (workerName, index) => {
    root.write = value => events.writes.push([workerName, value]);
    run(starting[index]);
  };
  return {
    root, events,
    edit(text) {
      root.source.text = text;
      root.sourceChanged();
    },
    start: () => started('generation', 0),
    startExport: () => started('export', 1),
    exit(svg = fixtureSvg('A'), code = 0, status = 0, frame='none', eye='square', gradient=false, gradientEnd='', eyeOuter='', eyeCenter='') {
      root.process.stdout.text = JSON.stringify({ok:true,matrix,svg,frame,eye,gradient,gradientEnd,eyeOuter,eyeCenter});
      root.process.running = false;
      root.finishGeneration(code, status);
    }
  };
}

test('a late generation only receives its captured input and cannot publish an old result', () => {
  const qr = view();
  qr.edit('A');
  qr.root.generate();
  qr.edit('B');
  qr.start();
  assert.equal(JSON.parse(qr.events.writes[0][1]).text, 'A');
  qr.root.generate();
  assert.deepEqual(qr.events.signals, [['generation', 15]]);
  qr.exit();
  assert.equal(qr.root.svg, '');
  qr.start();
  assert.equal(JSON.parse(qr.events.writes.at(-1)[1]).text, 'B');
  qr.exit(fixtureSvg('B'));
  assert.equal(qr.root.svg, fixtureSvg('B'));
});

test('copy, handoff and a pending Save dialog reject a result as soon as the source changes', () => {
  const { root, events, edit, start, exit } = view();
  edit('A');
  root.generate();
  start();
  exit();
  root.activate('copy');
  root.activate('handoff');
  root.saveOrCancel();
  edit(maxInput + 'x'); // 4097 UTF-8 bytes.
  assert.equal(root.svg, '');
  root.generate();
  assert.match(root.message, /limited to 4 KiB/);
  assert.equal(root.shownSvg, '', 'the old code is no longer available for a camera to scan');
  root.activate('copy');
  root.activate('handoff');
  root.saveOrCancel();
  root.beginExport('file:///tmp/blocked.svg');
  assert.equal(root.exporting, false);
  assert.deepEqual(events.copies, [fixtureSvg('A')]);
  assert.deepEqual(events.passes, [fixtureSvg('A')]);
  assert.equal(events.opens, 1);
  edit('');
  assert.equal(root.shownSvg, '');
  assert.equal(root.svg, '');
});

test('an accepted save exports the selected result even if the source changes before startup', () => {
  const { root, events, edit, start, startExport, exit } = view();
  edit(maxInput); // Exactly 4096 UTF-8 bytes.
  root.generate();
  start();
  exit();
  root.saveFormat = 'SVG';
  root.saveOrCancel();
  root.beginExport('file:///tmp/approved.svg');
  assert.equal(root.exporting, true);
  edit('new text');
  startExport();
  assert.deepEqual(JSON.parse(events.writes.at(-1)[1]).matrix, matrix);
  assert.equal(JSON.parse(events.writes.at(-1)[1]).operation, 'save');
  assert.equal(JSON.parse(events.writes.at(-1)[1]).text, undefined);
  assert.equal(root.svg, '');
  root.saveOrCancel();
  assert.deepEqual(events.signals.at(-1), ['export', 15]);
  root.finishExport(1, 1);
  assert.equal(root.message, 'QR export cancelled.');
  assert.equal(root.exportInput, '');
});

test('clearing the input while the generator runs never restores its old output', () => {
  const { root, edit, start, exit } = view();
  edit('A');
  root.generate();
  start();
  edit('');
  exit();
  assert.equal(root.shownSvg, '');
  assert.equal(root.svg, '');
});

test('QR uses the shared text ingress check without replacing the draft on invalid input', () => {
  const { root, edit } = view();
  edit('draft');
  for (const [items, choice] of [[[], 'replace'], [[null], 'replace'], [[{ value: 'next' }], 'invalid'], [[{ value: maxInput }], 'append']]) {
    assert.equal(root.acceptInput(items, choice), false);
    assert.equal(root.source.text, 'draft');
  }
  assert.equal(root.acceptInput([{ value: maxInput }], 'replace'), true);
  assert.equal(root.source.text, maxInput);
});

test('styling invalidates old results and PNG save captures exact accepted palette and input', () => {
  const {root, events, edit, start, exit, startExport} = view();
  edit('fixture'); root.generate(); start(); exit();
  root.saveOrCancel(); root.pickStyle('ocean');
  assert.equal(root.svg, '');
  root.beginExport('file:///tmp/old.png'); assert.equal(root.exporting, false);
  root.generate(); start(); exit(fixtureSvg('ocean'));
  assert.equal(root.madeForeground, '123A59'); assert.equal(root.madeBackground, 'E8F7FF');
  root.saveOrCancel(); root.beginExport('file:///tmp/styled%20code.png');
  assert.equal(root.exporting, true); assert.equal(JSON.parse(root.exportInput).format, 'PNG');
  assert.equal(root.exportPath, '/tmp/styled code.png');
  root.pickStyle('plum'); edit('new text'); startExport();
  const accepted=JSON.parse(events.writes.at(-1)[1]);
  assert.equal(accepted.foreground,'123A59'); assert.equal(accepted.background,'E8F7FF');
  assert.deepEqual(accepted.matrix,matrix); assert.equal(accepted.text,undefined);
});

test('invalid custom colours do not show or save a stale QR code', () => {
  const {root, edit, start, exit} = view();
  edit('fixture'); root.generate(); start(); exit();
  root.pickStyle('custom'); root.setCustomColors('#EEEEEE','#FFFFFF');
  root.generate(); assert.equal(root.running, false); assert.equal(root.svg,''); assert.match(root.message,/contrast/);
  root.setCustomColors('#0F172A','#FFF8E7'); root.generate(); start(); exit();
  assert.equal(root.madeForeground,'0F172A'); root.saveOrCancel();
  root.beginExport('file:///tmp/wrong.svg'); assert.equal(root.exporting,false);
});


test('shape and palette changes reuse the owned matrix, source edits encode again', () => {
  const {root, events, edit, start, exit, startExport}=view();
  edit('fixture'); root.generate(); start(); exit();
  const first=JSON.parse(events.writes.at(-1)[1]); assert.equal(first.text,'fixture'); assert.equal(first.matrix,null);
  root.pickShape('dots'); root.generate(); start();
  const styled=JSON.parse(events.writes.at(-1)[1]); assert.deepEqual(styled.matrix,matrix); assert.equal(styled.text,undefined); assert.equal(styled.shape,'dots');
  exit(); root.saveOrCancel(); root.beginExport('file:///tmp/shape.png');
  root.pickShape('rounded'); edit('different'); startExport();
  const accepted=JSON.parse(events.writes.at(-1)[1]); assert.equal(accepted.shape,'dots'); assert.deepEqual(accepted.matrix,matrix);
  root.generate(); start(); const newInput=JSON.parse(events.writes.at(-1)[1]); assert.equal(newInput.text,'different'); assert.equal(newInput.matrix,null);
});

test('frame is part of the preview revision, export uses captured matrix/frame/size', () => {
  const {root, events, edit, start, exit, startExport}=view();
  edit('fixture'); root.generate(); start(); exit();
  root.pickFrame('outline'); assert.equal(root.svg,''); root.generate(); start();
  const pending=JSON.parse(events.writes.at(-1)[1]); assert.equal(pending.frame,'outline'); assert.deepEqual(pending.matrix,matrix);
  // Old helper responses must not be accepted as a differently framed preview.
  exit(); assert.equal(root.svg,''); root.generate(); start();
  const framed='<svg viewBox="0 0 35 35"><g transform="translate(7,7)" /></svg>';
  exit(framed,0,0,'outline'); assert.equal(root.svg,framed);
  root.pngScale=16; root.saveOrCancel(); root.pngScale=8;
  root.beginExport('file:///tmp/frame.png'); assert.equal(root.exporting,true);
  root.pickFrame('corners'); edit('different'); startExport();
  const accepted=JSON.parse(events.writes.at(-1)[1]); assert.equal(accepted.frame,'outline'); assert.equal(accepted.scale,16); assert.deepEqual(accepted.matrix,matrix);
});

test('curated theme applies together, manual keeps it editable, and save captures exact theme', () => {
  const {root, events, edit, start, exit, startExport}=view();
  edit('fixture'); root.generate(); start(); exit();
  root.pickTheme('glacier'); assert.equal(root.svg,''); root.generate(); start();
  const pending=JSON.parse(events.writes.at(-1)[1]); assert.equal(pending.frame,'outline'); assert.equal(pending.shape,'rounded'); assert.equal(pending.eye,'rounded'); assert.equal(pending.gradient,'0B4B50'); assert.equal(pending.eyeOuter,'0B2B4D'); assert.equal(pending.eyeCenter,'26538A'); assert.deepEqual(pending.matrix,matrix);
  const framed='<svg viewBox="0 0 35 35"><g transform="translate(7,7)" /></svg>';
  exit(framed,0,0,'outline','square',false); assert.equal(root.svg,''); // Reject incompatible old helper result.
  root.generate(); start(); exit(framed,0,0,'outline','rounded',true,'0B4B50','0B2B4D','26538A'); assert.equal(root.svg,framed);
  const revision=root.sourceRevision; root.pickTheme('manual'); assert.equal(root.sourceRevision,revision); assert.equal(root.svg,framed); assert.equal(root.gradientColor,'#0B4B50');
  root.pngScale=16; root.saveOrCancel(); root.beginExport('file:///tmp/glacier.png'); assert.equal(root.exporting,true);
  root.pickTheme('berry'); edit('different'); startExport();
  const accepted=JSON.parse(events.writes.at(-1)[1]); assert.equal(accepted.frame,'outline'); assert.equal(accepted.eye,'rounded'); assert.equal(accepted.gradient,'0B4B50'); assert.equal(accepted.eyeCenter,'26538A'); assert.equal(accepted.scale,16); assert.deepEqual(accepted.matrix,matrix);
});

test('invalid optional gradient and finder colors invalidate the old preview', () => {
  const {root,edit,start,exit}=view();
  edit('fixture');root.generate();start();exit();
  root.setAccentColors('#EEEEEE','',''); root.generate(); assert.equal(root.svg,''); assert.equal(root.running,false); assert.match(root.message,/contrast/);
  root.setAccentColors('','#FFFFFF','');root.generate();assert.equal(root.running,false);
  root.setAccentColors('','','');root.generate();start();exit();assert.ok(root.svg);
});

// Both clients call the versioned Tools-owned renderer; the Shell ships no copy.
test('QR preview and export invoke the installed Tools protocol with fixed argv', () => {
  const commands = [...qml.matchAll(/command: (\[[^\n]+\])/g)].map(match => vm.runInNewContext(match[1]));
  assert.equal(commands.length, 3);
  assert.deepEqual(Array.from(commands[2]), ['pentad-tools','list']);
  for (const command of commands.slice(0,2)) assert.deepEqual(Array.from(command), ['pentad-tools', 'qr', '--protocol', '1']);
  assert.doesNotMatch(qml, /pentad_qr\.py/);
});

test('lazy discovery is single-flight, does not send source text, and generates the newest revision', () => {
  const {root, events,edit,start}=view(false);
  root.generate(); assert.equal(root.discovery.running,false);
  edit('first'); root.generate(); assert.equal(root.toolsState,'checking');
  assert.equal(root.discovery.running,true); assert.equal(root.running,false);
  edit('latest'); root.generate(); assert.equal(events.writes.length,0);
  root.discoveryStarted=true; root.discovery.stdout.text=ownerCatalog; root.discovery.running=false;
  root.finishDiscovery(0,0); assert.equal(root.toolsState,'ready');
  assert.equal(root.qrThemes[1].id,'glacier'); start();
  assert.equal(JSON.parse(events.writes.at(-1)[1]).text,'latest');
});

test('missing or incompatible Tools never runs a renderer, retries only explicitly, and stale probe cannot publish', () => {
  const {root,edit,events}=view(false);
  edit('input'); root.generate(); root.discovery.running=false; root.finishDiscovery(-1,-1);
  assert.equal(root.toolsState,'unavailable'); assert.match(root.message,/Install compatible/);
  root.generate(); assert.equal(root.discovery.running,false); assert.equal(root.running,false);
  root.discoverTools(); root.discoveryStarted=true; root.discovery.stdout.text='{"protocol":1,"qrProtocol":2}';
  root.discovery.running=false; root.finishDiscovery(0,0); assert.equal(root.toolsState,'unavailable');
  root.discoverTools(); root.discoveryStarted=true; root.finishDiscovery(-1,-1);
  root.discovery.stdout.text=ownerCatalog; root.discovery.running=false; root.finishDiscovery(0,0);
  assert.equal(root.toolsState,'unavailable'); assert.equal(root.running,false); assert.equal(events.writes.length,0);
  root.discoverTools(); root.discoveryStarted=true; root.discovery.running=false;
  edit(''); root.finishDiscovery(0,0); assert.equal(root.toolsState,'ready'); assert.equal(root.running,false);
});
