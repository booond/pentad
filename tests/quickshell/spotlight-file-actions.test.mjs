import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileToolIds, quickActions, guessItems, quickActionManifest, mergeFiles } from '../../quickshell/logic/file-tools.mjs';
import { fileToolRows, fileToolInput, providerId } from '../../quickshell/logic/spotlight-file-actions.mjs';
import { selectionUri } from '../../quickshell/logic/spotlight-providers.mjs';
import { sameOffer } from '../../quickshell/logic/spotlight-contributions.mjs';

const catalog = Object.fromEntries(fileToolIds.map(id=>[id,{manifest:{id,name:id,tool:{},allowedSlots:['sidebar-left']}}]));
const hit = path => ({id:'file-'+path,category:'file',preview:{type:'file',path},actions:[{id:'open-file',data:{path}}]});
const args = {catalog,revision:7,token:{session:1,revision:2},text:(s,args)=>args?s.replace('{action}',args.action):s};

test('Spotlight, sidebar and Ring share exactly the same ordered contextual presets', () => {
  for (const name of ['photo.PNG','paper.pdf','clip.mp4','sound.wav','data.zip','note.txt','unknown']) {
    const result = hit('/fixture/'+name);
    const tiles = quickActions(guessItems([{kind:'file',uri:selectionUri(result)}]),fileToolIds,100);
    const rows = fileToolRows(result,args);
    assert.deepEqual(rows.map(r=>r.id),tiles.map(t=>providerId+'/'+t.portableId));
    for (let i=0;i<rows.length;i++) {
      const row=rows[i], tile=tiles[i];
      assert.equal(row.label,'Set up: '+tile.label);
      const input=fileToolInput(result,row.id,catalog,'virtual-2');
      assert.deepEqual(input,{uris:[selectionUri(result)],outputId:'virtual-2',targetId:tile.toolId,
        preset:{toolId:tile.toolId,actionId:tile.actionId,options:tile.options,run:false,confirmReplace:true}});
      assert.ok(!JSON.stringify(row).includes('/fixture/') || row.stamp.includes('/fixture/'));
      assert.ok(sameOffer(row,fileToolRows(result,args)[i]));
      assert.ok(!sameOffer(row,fileToolRows(result,{...args,revision:8})[i]));
      assert.ok(!sameOffer(row,fileToolRows(result,{...args,token:{session:2,revision:2}})[i]));
    }
  }
});

test('missing tools, invalid results, forged action IDs and folders fail closed; Unicode paths are encoded once', () => {
  const result=hit('/fixture/дані %2F & #.png');
  const id=providerId+'/image.convert.format.v-webp';
  assert.equal(fileToolInput(result,id,catalog,'out').uris[0],'file:///fixture/%D0%B4%D0%B0%D0%BD%D1%96%20%252F%20%26%20%23.png');
  assert.equal(fileToolInput(result,id,{},'out'),null);
  assert.equal(fileToolInput(result,id,catalog,''),null);
  assert.equal(fileToolInput(result,providerId+'/pdf.lock',catalog,'out'),null);
  for (const fake of [null,{...result,category:'clipboard'},{...result,id:'fake'},
    {...result,preview:{...result.preview,kind:'folder'}},{...result,actions:[{id:'open-file',data:{path:'/other'}}]},hit('//server/file.png'),hit('/fixture/../file.png')]) {
    assert.deepEqual(fileToolRows(fake,args),[]);
    assert.equal(fileToolInput(fake,id,catalog,'out'),null);
  }
  assert.deepEqual(fileToolRows(result,{...args,catalog:{}}),[]);
});

test('portable manifest exposes only setup and stable option-specific identities, never file paths', () => {
  const manifest=quickActionManifest(fileToolIds);
  assert.equal(manifest.protocol,1);
  assert.equal(manifest.actions.length,23);
  assert.equal(new Set(manifest.actions.map(x=>x.id)).size,23);
  for (const action of manifest.actions) {
    assert.match(action.id,/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/);
    assert.deepEqual(action.effects,['launch']);
    assert.ok(!action.input.mimeTypes.includes('application/x-pentad-local-file'));
  }
  assert.deepEqual(quickActionManifest(['pentad.pdf']).actions.map(x=>x.id),
    ['pdf.merge','pdf.compress','pdf.extract','pdf.images','pdf.text','pdf.lock']);
});

test('receiving an existing draft requires an explicit decision; no preset can auto-run', () => {
  const old=guessItems([{kind:'file',uri:'file:///fixture/old.png'}]);
  const incoming=guessItems([{kind:'file',uri:'file:///fixture/new.png'}]);
  assert.equal(mergeFiles(old,incoming,['image/*']).reason,'choose-replace-or-append');
  assert.deepEqual(mergeFiles(old,incoming,['image/*'],'replace').files.map(x=>x.uri),['file:///fixture/new.png']);
  assert.equal(mergeFiles(old,incoming,['image/*'],'append').files.length,2);
  const sidebar=readFileSync(new URL('../../quickshell/features/sidebar/SidebarView.qml',import.meta.url),'utf8');
  assert.match(sidebar,/!root\.toolState\.preset\.confirmReplace\) choice = 'replace'/);
  assert.match(sidebar,/if \(!root\.toolState\.preset\?\.confirmReplace\) root\.toolState\.preset = null/);
  const view=readFileSync(new URL('../../quickshell/features/sidebar/FileToolView.qml',import.meta.url),'utf8');
  assert.match(view,/offered\?\.confirmReplace.*toolId[\s\S]*?Files\.availableActions\(toolId, merged.files\)[\s\S]*?return false;[\s\S]*?setFiles\(merged.files\)/);
  const host=readFileSync(new URL('../../quickshell/services/Spotlight.qml',import.meta.url),'utf8');
  assert.match(host,/return handOff\(\(\) => \{\n\s*if \(workspace\.picked \|\| workspace\.pendingInput/);
});
