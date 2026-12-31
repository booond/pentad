import { fileUri } from './local-file-uri.mjs';

// Desktop files that only differ by file name (copies such as code.desktop and vscode.desktop with
// the same Name and Exec) collapse into one entry; field codes like %F do not count.
const launchKey = app => app.name.trim().toLowerCase() + '\n'
  + app.exec.replace(/%[a-zA-Z%]/g, ' ').trim().replace(/\s+/g, ' ');
const program = exec => (exec.trim().split(/\s+/)[0] || '').split('/').pop();
const applicationKey = app => app.exec.trim() ? launchKey(app) : 'id\n' + app.id;

// Of duplicates, keep the one in the launch history, then the one named after its program, then the shortest id.
function preferredCopy(current, candidate, preferred) {
  const rank = app => [preferred.has('app-' + app.id) ? 0 : 1,
    app.id === program(app.exec) + '.desktop' ? 0 : 1, app.id.length];
  const a = rank(current), b = rank(candidate);
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return b[i] < a[i] ? candidate : current;
  return candidate.id < current.id ? candidate : current;
}

// Only membership of exact application IDs affects duplicate selection.
// A primitive key lets the QML catalog ignore history counts, timestamps,
// ordering and non-application launches, without retaining desktop objects.
export function catalogPreferenceKey(history, duplicateIds = null) {
  const preferred = new Set();
  for (const id of Array.isArray(history?.pinned) ? history.pinned : [])
    if (typeof id === 'string' && id.startsWith('app-') && (!duplicateIds || duplicateIds.has(id))) preferred.add(id);
  for (const entry of Array.isArray(history?.recent) ? history.recent : []) {
    const id = entry?.id;
    if (typeof id === 'string' && id.startsWith('app-') && (!duplicateIds || duplicateIds.has(id))) preferred.add(id);
  }
  return JSON.stringify(Array.from(preferred).sort());
}

function readApplications(entries) {
  const apps = [];
  const seen = new Set();
  for (let i = 0; entries && i < Math.min(entries.length, 2000); i++) {
    const entry = entries[i];
    if (!entry || entry.noDisplay || typeof entry.id !== 'string' || !entry.id
        || typeof entry.name !== 'string' || !entry.name.trim() || seen.has(entry.id)) continue;
    seen.add(entry.id);
    const keywords = [];
    for (let k = 0; entry.keywords && k < Math.min(entry.keywords.length, 100); k++) {
      if (typeof entry.keywords[k] === 'string') keywords.push(entry.keywords[k]);
    }
    if (entry.genericName) keywords.push(String(entry.genericName));
    const categories = [];
    for (let k = 0; entry.categories && k < Math.min(entry.categories.length, 32); k++) {
      if (typeof entry.categories[k] === 'string') categories.push(entry.categories[k]);
    }
    // Quickshell 0.3 reports the command as an argument list; execString is empty there.
    const command = Array.isArray(entry.command) || (entry.command && typeof entry.command.length === 'number')
      ? Array.from(entry.command).map(String).join(' ') : '';
    apps.push({ id: entry.id + '.desktop', name: entry.name, comment: String(entry.comment || ''),
      iconName: String(entry.icon || ''), exec: String(entry.execString || command), keywords, categories,
      startupClass: String(entry.startupClass || '') });
  }
  return apps;
}

export function indexApplications(entries, preferredIds = []) {
  const preferred = new Set(Array.isArray(preferredIds) ? preferredIds : []);
  const apps = readApplications(entries);
  const unique = new Map();
  for (const app of apps) {
    const key = applicationKey(app);
    unique.set(key, unique.has(key) ? preferredCopy(unique.get(key), app, preferred) : app);
  }
  return Array.from(unique.values()).sort(catalogOrder);
}

function catalogOrder(a, b) {
  return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
}

// Bound the extra retained plain-data snapshot, including pathological desktop
// metadata. The existing direct catalog remains the fallback for large input.
function snapshotBudget(apps) {
  let units = 0, slots = 0;
  for (const app of apps) {
    for (const field of [app.id, app.name, app.comment, app.iconName, app.exec, app.startupClass]) {
      if (typeof field !== 'string') return null;
      units += field.length;
    }
    slots += app.keywords.length + app.categories.length;
    if (slots > 40000 || units > 1048576) return null;
    for (const words of [app.keywords, app.categories])
      for (const word of words) {
        if (typeof word !== 'string') return null;
        units += word.length;
        if (units > 1048576) return null;
      }
  }
  return { rows: apps.length, slots, units };
}

// The returned closures retain only owned records and duplicate IDs, not the
// native entries, transient grouping lookup or any published mutable rows.
function catalogPlan(groups, duplicateIds, budget) {
  return {
    prepared: true,
    preferenceKey: history => catalogPreferenceKey(history, duplicateIds),
    resolve(preferredIds) {
      const preferred = new Set(Array.isArray(preferredIds) ? preferredIds : []);
      return groups.map(group => Array.isArray(group)
        ? group.reduce((current, candidate) => preferredCopy(current, candidate, preferred))
        : group).sort(catalogOrder)
        .map(app => Object.assign({}, app, { keywords: app.keywords.slice(), categories: app.categories.slice() }));
    },
    stats() { return { rows: budget.rows, slots: budget.slots, units: budget.units,
      groups: groups.length, duplicateIds: duplicateIds.size }; },
  };
}

export function prepareApplicationCatalog(entries) {
  const apps = readApplications(entries);
  const budget = snapshotBudget(apps);
  if (!budget) return { prepared: false, preferenceKey: catalogPreferenceKey };
  const groups = [], slots = Object.create(null), duplicateIds = new Set();
  // A separate group array retains the exact first-key insertion order of Map.
  // Never depend on object key enumeration order, including integer-like keys.
  for (const app of apps) {
    const key = applicationKey(app), slot = slots[key];
    if (slot === undefined) {
      slots[key] = groups.length;
      groups.push(app);
    } else {
      const current = groups[slot];
      if (Array.isArray(current)) current.push(app);
      else {
        duplicateIds.add('app-' + current.id);
        groups[slot] = [current, app];
      }
      duplicateIds.add('app-' + app.id);
    }
  }
  return catalogPlan(groups, duplicateIds, budget);
}

// Icons to try, in order, for a launcher entry. Steam writes `steam_icon_<appid>` into game shortcuts
// but only some icon themes ship those, so a game then uses the icon Steam cached for it (a path from
// `steamIcons`, appid to file), then the Steam icon, before the generic one.
export function iconCandidates(name, steamIcons = {}) {
  const icon = String(name || '').trim();
  const names = [icon];
  if (icon && !icon.includes('/') && !icon.startsWith('file:')) {
    const stem = icon.replace(/\.(png|svg|xpm)$/i, '');
    if (stem !== icon) names.push(stem);
    if (stem.toLowerCase() === 'chromium') names.push('chromium', 'chromium-browser');
    if (stem === 'chromium-browser') names.push('chromium');
  }
  const game = /^steam_icon_(\d+)$/.exec(icon);
  if (game) {
    const cached = Object.prototype.hasOwnProperty.call(steamIcons || {}, game[1]) ? steamIcons[game[1]] : '';
    if (typeof cached === 'string' && cached.startsWith('/')) names.push(cached);
    names.push('steam');
  }
  names.push('application-x-executable');
  return [...new Set(names.filter(Boolean))];
}

// A newly installed app can be on disk before the theme cache picks it up.
// Only probe plain icon names under the XDG data roots, never paths from a desktop file.
export function resolveIcon(name, steamIcons, themeIcon, locate, failed = []) {
  for (const candidate of iconCandidates(name, steamIcons)) {
    if (candidate === 'application-x-executable') break;
    const path = candidate.startsWith('/') ? fileUri(candidate)
      : candidate.startsWith('file:') ? candidate : themeIcon(candidate);
    if (path && !failed.includes(path)) return path;
    if (!/^[a-zA-Z0-9._-]+$/.test(candidate)) continue;
    for (const size of ['scalable', '128x128', '64x64', '48x48']) {
      const url = locate(`icons/hicolor/${size}/apps/${candidate}.${size === 'scalable' ? 'svg' : 'png'}`);
      if (url && !failed.includes(url)) return url;
    }
  }
  return '';
}

// A desktop ID is an identity, not a search query. Punctuation and namespaces matter:
// org.one.Viewer and org.two.Viewer are not the same app.
const token = value => String(value || '').trim().toLowerCase();
const desktopKey = app => token(app.id).replace(/\.desktop$/, '');
const wrappers = new Set(['env', 'flatpak', 'snap', 'sh', 'bash', 'python', 'python3', 'wine', 'electron', 'java', 'gtk-launch', 'xdg-open']);

function aliases(app) {
  const full = desktopKey(app), startup = token(app.startupClass);
  const names = new Set([full]);
  if (startup) names.add(startup);
  const short = full.split('.').pop();
  if (short && short !== 'desktop') names.add(short);
  const exec = String(app.exec || ''), name = token(program(exec));
  if (name && !wrappers.has(name) && !/:\/\//.test(exec)) names.add(name);
  return names;
}

// Build once per catalog, not once per launcher row/window binding. A short class is a fallback
// only if no second desktop entry claims it. A full desktop ID always beats a shared alias.
let priorCatalog = null, priorOwners = null;
function ownersOf(catalog) {
  if (catalog === priorCatalog && priorOwners) return priorOwners;
  const owners = new Map(), exact = new Map(), declared = new Map();
  for (const app of catalog) {
    if (!app || !app.id) continue;
    const id = desktopKey(app);
    exact.set(id, id);
    const startup = token(app.startupClass);
    if (startup) declared.set(startup, !declared.has(startup) || declared.get(startup) === id ? id : null);
    for (const key of aliases(app)) {
      if (!owners.has(key)) owners.set(key, id);
      else if (owners.get(key) !== id) owners.set(key, null);
    }
  }
  for (const [key, id] of exact) owners.set(key, declared.has(key) && declared.get(key) !== id ? null : id);
  priorCatalog = catalog; priorOwners = owners;
  return owners;
}

export function appWindow(app, windows, apps = []) {
  return appWindows(app, windows, apps)[0] || null;
}

// Order previews by recency, never infer a specific window from that order.
export function appWindows(app, windows, apps = [], ambiguousOnly = false) {
  if (!app || typeof app.id !== 'string' || !Array.isArray(windows)) return [];
  const id = desktopKey(app), keys = aliases(app), owners = ownersOf(Array.isArray(apps) ? apps : []);
  const found = [];
  for (const window of windows) {
    if (!window || typeof window.address !== 'string' || !/^0x[0-9a-f]{1,16}$/i.test(window.address)) continue;
    // A native app ID or current class owned by another entry wins over its old startup class.
    const values = [window.appId, window.class, window.initialClass].map(token).filter(Boolean);
    let match = false;
    for (const key of values) {
      if (owners.has(key)) {
        match = ambiguousOnly ? owners.get(key) === null && keys.has(key) : owners.get(key) === id;
        break;
      }
      if (keys.has(key)) { match = !ambiguousOnly; break; }
    }
    if (!match) continue;
    const order = Number.isInteger(window.focusHistoryID) && window.focusHistoryID >= 0 ? window.focusHistoryID : Infinity;
    found.push({ window, order });
  }
  return found.sort((a, b) => a.order === b.order ? 0 : a.order < b.order ? -1 : 1).map(item => item.window);
}
