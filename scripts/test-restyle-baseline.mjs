#!/usr/bin/env node
// Native Classic A/A evidence, not a feature renderer. Run only on a disposable private
// compositor host, outside quiet mode. Outputs never modify checked-in files or a live runtime.
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { openSync, closeSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
if (args.length !== 2 || args[0] !== '--output' || !path.isAbsolute(args[1])) {
  console.error('Usage: node scripts/test-restyle-baseline.mjs --output <new absolute artifact directory>');
  process.exit(2);
}
const output = path.resolve(args[1]);
if (output === repo || output.startsWith(repo + path.sep)) throw new Error('Artifact root must be outside the checkout.');
const focusMarker = path.join(os.homedir(), '.cache/pentad-focus');
if (spawnSync('test', ['-e', focusMarker]).status === 0 || spawnSync('pgrep', ['-x', 'cs2']).status === 0)
  throw new Error('Quiet mode: native fixture is unverified.');
for (const pid of (spawnSync('pgrep', ['-x', 'reaper'], {encoding:'utf8'}).stdout || '').trim().split(/\s+/).filter(Boolean)) {
  try { if ((await readFile(`/proc/${pid}/cmdline`, 'utf8')).includes('SteamLaunch')) throw Error('Quiet mode: Steam game'); }
  catch (error) { if (!['ENOENT','EACCES'].includes(error.code)) throw error; }
}
await mkdir(output, {recursive:true, mode:0o700});
if ((await readdir(output)).length) throw new Error('Artifact folder is not empty. Refusing stale capture evidence.');
const sha = data => createHash('sha256').update(data).digest('hex');
const meta = (command,args) => {
  const r=spawnSync(command,args,{cwd:repo,encoding:'utf8',timeout:5000});
  return {command,args,status:r.status,output:r.stdout?.trim()||'',error:r.stderr?.trim()||r.error?.message||''};
};
const checkout=meta('git',['rev-parse','HEAD','HEAD^{tree}']);
const ownerCommit=process.env.PENTAD_RESTYLE_SOURCE_COMMIT||null;
const ownerTree=process.env.PENTAD_RESTYLE_SOURCE_TREE||null;
if ([ownerCommit,ownerTree].some(value=>value!==null&&!/^[a-f0-9]{40}$/.test(value))) throw Error('Invalid supplied source identity.');
const manifest = { provenance: {
  checkout, parent:meta('git',['rev-parse','HEAD^']), checkoutMode:checkout.status===0?'git':'archive',
  ownerRecordedSource:{commit:ownerCommit,tree:ownerTree,verifiedByDriver:false},
  kernel:meta('uname',['-srmo']), packages:meta('pacman',['-Q','pentad-quickshell','qt6-base','qt6-declarative','kwin','mesa','python']),
  node:process.version, renderer:'private headless KWin virtual outputs; software GL per existing wrapper',
  fontFiles:[], fixtureHashes:{}, results:[] }, runs:[], comparisons:[],
  limitations:['No platform-level accessibility tree or IME proof from fixture properties alone.',
    'RTL uses real inherited LayoutMirroring and Arabic synthetic city names, not an OS language switch.',
    'No real OS high-contrast mode, hardware GPU, idle PSS or action/frame timing claimed. Owned qs process active-workload raw PSS/RSS/CPU tick samples are retained when available.',
    'Production BarSlot and PluginHost placement contexts, not full compositor-shell/menu workflow in the pilot fixture; full existing fixtures run separately.'] };
for (const file of ['scripts/test-quickshell-headless.mjs','scripts/test-quickshell.mjs','quickshell/tests/restyle-baseline.qml',
  'quickshell/assets/fonts/Geist-Variable.ttf','quickshell/assets/fonts/Geist-Italic-Variable.ttf']) {
  try {manifest.provenance.fixtureHashes[file]=sha(await readFile(path.join(repo,file)));}
  catch(error){manifest.provenance.fixtureHashes[file]={unverified:error.code};}
}
let activeChild=null, interrupted=null;
function signalOwnedTimeout(child) {
  if(!child?.pid)return;
  try { process.kill(-child.pid,'SIGTERM'); }
  catch(error) {
    if(error.code!=='ESRCH') { console.error(error.message); return; }
    try { child.kill('SIGTERM'); } catch(fallback) { if(fallback.code!=='ESRCH')console.error(fallback.message); }
  }
}
for(const signal of ['SIGINT','SIGTERM']) process.on(signal,()=>{
  interrupted=interrupted||signal;
  signalOwnedTimeout(activeChild);
});
const persist=()=>writeFile(path.join(output,'manifest.json'),JSON.stringify(manifest,null,2)+'\n',{mode:0o600});
await persist();
const matrix=[];
for(const appearance of ['dark','light']) for(const scale of ['1','1.25']) {
  matrix.push({id:`${appearance}-${scale}`, flags:['--appearance',appearance,'--scale',scale]});
}
for(const appearance of ['dark','light']) matrix.push({id:`${appearance}-1.25-rtl-narrow-reduced`,
  flags:['--appearance',appearance,'--scale','1.25','--rtl','--narrow','--reduced-motion']});
const pngSuffixes=['.png',...['loading','unavailable','error','keyboard-focus','active','forecast','restored','pointer-hover','pointer-pressed','pointer-active'].map(name=>`.png.${name}.png`)];
async function run(id,scenario,flags) {
  if(interrupted) { await persist(); throw Error(`Interrupted by ${interrupted}; no new fixture launched.`); }
  const report=path.join(output,id+'.json');
  const log=path.join(output,id+'.harness.log');
  const fd=openSync(log,'wx',0o600);
  let result;
  try {
    // Existing wrapper supplies private HOME/XDG, compositor and DBus. All runs sequentially.
    result=await new Promise(resolve=>{
      activeChild=spawn('timeout',['-k','10','300',process.execPath,path.join(repo,'scripts/test-quickshell-headless.mjs'),
        '--scenario',scenario,'--report',report,...flags],{cwd:repo,stdio:['ignore',fd,fd]});
      activeChild.once('error',error=>resolve({error,status:null,signal:null}));
      activeChild.once('close',(status,signal)=>resolve({status,signal}));
      if(interrupted)signalOwnedTimeout(activeChild);
    });
    activeChild=null;
  } finally {closeSync(fd);}
  let parsed=null;
  try{parsed=JSON.parse(await readFile(report,'utf8'));}catch{}
  const paths=await readdir(output);
  const artifacts={}, pngDimensions={};
  for(const name of paths.filter(name=>name.startsWith(id+'.'))){
    const bytes=await readFile(path.join(output,name));
    const suffix=name.slice(id.length); artifacts[suffix]=sha(bytes);
    if(name.endsWith('.png')) pngDimensions[suffix]=bytes.length>=24&&bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))
      ?{width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20)}:null;
  }
  const entry={id,scenario,flags,exit:result.status,signal:result.signal,error:result.error?.message||null,
    status:parsed?.status||'blocked',checks:parsed?.checks||[],artifacts,pngDimensions,resources:parsed?.restyleProcessResources||null};
  if(scenario==='restyle-baseline') entry.traceHash=parsed?.restyleTrace?sha(JSON.stringify(parsed.restyleTrace)):null;
  manifest.runs.push(entry);await persist();
  console.log(id, entry.status, entry.exit);
  return entry;
}
for(const row of matrix) {
  const a=await run(`${row.id}-a`,'restyle-baseline',row.flags);
  const b=await run(`${row.id}-b`,'restyle-baseline',row.flags);
  // Bit-identical original native PNGs are stronger evidence than equal decoded samples.
  // If bytes differ, BLOCK the A/A gate for investigation; do not mask or declare visual parity.
  const images=pngSuffixes.map(suffix=>({suffix,first:a.artifacts['.json'+suffix]||null,second:b.artifacts['.json'+suffix]||null,
    equal:!!a.artifacts['.json'+suffix]&&a.artifacts['.json'+suffix]===b.artifacts['.json'+suffix]}));
  const sameTrace=!!a.traceHash&&a.traceHash===b.traceHash;
  manifest.comparisons.push({id:row.id,images,traceEqual:sameTrace,
    pass:a.exit===0&&b.exit===0&&a.status==='pass'&&b.status==='pass'&&sameTrace&&images.every(image=>image.equal)});
  await persist();
}
// Native negative controls: existing real production fixtures, unchanged. They are NOT
// compared by PNG bytes to the pilot; retain exact outcomes and pre-existing failure identities.
for(const scenario of ['bar','bar-visual','control-center','regulator-b11','sidebar','telemetry-live','clock-timer','capability-dispatch-race'])
  await run(`negative-${scenario}`,scenario,['--appearance','dark','--scale','1']);
manifest.status=manifest.runs.every(run=>run.exit===0&&run.status==='pass')&&manifest.comparisons.every(c=>c.pass)
  ? 'pass-matrix-only' : 'blocked-or-failed';
await persist();
process.exitCode=manifest.status==='pass-matrix-only'?0:1;
