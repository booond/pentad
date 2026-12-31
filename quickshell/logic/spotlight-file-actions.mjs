// Search hits are not a file read. Reuse the drag preview catalog, then let the
// sidebar's normal reader confirm the MIME and the user choose Run.
import { selectionUri } from './spotlight-providers.mjs';
import { guessItems, quickActions } from './file-tools.mjs';
import { toolEntries } from './tool-catalog.mjs';

export const providerId = 'pentad.tools';

function selectedFile(result) {
  const uri = selectionUri(result);
  const path = result?.preview?.path;
  if (!uri || result.id !== 'file-' + path || result.actions?.[0]?.id !== 'open-file'
      || result.actions[0].data?.path !== path) return null;
  return { uri, items: guessItems([{kind:'file', uri}]) };
}

function offers(result, catalog) {
  const selected = selectedFile(result);
  if (!selected) return [];
  const ids = toolEntries(catalog).map(entry => entry.manifest.id);
  return quickActions(selected.items, ids, 100);
}

export function fileToolRows(result, {catalog, revision, token, text}) {
  if (!Number.isInteger(token?.session) || !Number.isInteger(token?.revision)) return [];
  const stamp = JSON.stringify([token.session, token.revision, result?.id]);
  return offers(result, catalog).map(tile => ({
    id: providerId + '/' + tile.portableId, label: text('Set up: {action}', {action:text(tile.label)}),
    shortcut:'', glyph:tile.symbol + '-symbolic.svg', stamp, revision, fields:[]
  }));
}

// Construct a new request from the current trusted catalog; never accept an
// arbitrary preset, parameters or a URI supplied by a menu row or plugin.
export function fileToolInput(result, id, catalog, outputId) {
  if (!outputId || typeof id !== 'string' || !id.startsWith(providerId + '/')) return null;
  const selected = selectedFile(result);
  if (!selected) return null;
  const tile = offers(result, catalog).find(entry => providerId + '/' + entry.portableId === id);
  if (!tile) return null;
  return { outputId, uris:[selected.uri], targetId:tile.toolId,
    preset:{toolId:tile.toolId,actionId:tile.actionId,options:Object.assign({},tile.options),run:false,confirmReplace:true} };
}
