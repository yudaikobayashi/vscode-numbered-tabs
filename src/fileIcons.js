const vscode = require('vscode');
const fs = require('fs');
const path = require('path');

// Icon theme files may have comments and trailing commas.
function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return JSON.parse(text
      .replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, string) => string ?? '')
      .replace(/("(?:\\.|[^"\\])*")|,(?=\s*[}\]])/g, (_, string) => string ?? ''));
  }
}

// Icons of the current file icon theme.
// find(uri) gives { file } for a picture, { char, color, font, size } for a font icon, or undefined.
// fonts lists what the font icons need: { id, file, weight, style }.
function loadFileIcons() {
  const id = vscode.workspace.getConfiguration('workbench').get('iconTheme');
  const kind = vscode.window.activeColorTheme.kind;
  const isLight = kind === vscode.ColorThemeKind.Light || kind === vscode.ColorThemeKind.HighContrastLight;
  const languages = new Map();
  let theme, dir;
  for (const e of vscode.extensions.all) {
    const c = e.packageJSON.contributes;
    for (const l of c?.languages ?? []) {
      for (const x of [...(l.extensions ?? []), ...(l.filenames ?? [])]) languages.set(x.toLowerCase(), l.id);
    }
    const t = id && c?.iconThemes?.find(t => t.id === id);
    if (!t) continue;
    const file = path.join(e.extensionPath, t.path);
    try {
      theme = parse(fs.readFileSync(file, 'utf8'));
      dir = path.dirname(file);
    } catch (e) {
      console.warn('Numbered Tabs: cannot read the icon theme', e);
    }
  }
  if (!theme) return { fonts: [], find: () => undefined };

  const light = isLight ? theme.light : undefined;
  const lookup = (table, key) => light?.[table]?.[key] ?? theme[table]?.[key];

  function find(uri) {
    const name = uri ? path.posix.basename(uri.path).toLowerCase() : '';
    // a.test.js: test.js first, then js
    const endings = name.split('.').slice(1).map((_, i, all) => all.slice(i).join('.'));
    const language = languages.get(name) ?? endings.map(x => languages.get('.' + x)).find(Boolean);
    const icon = theme.iconDefinitions?.[lookup('fileNames', name)
      ?? endings.map(x => lookup('fileExtensions', x)).find(Boolean)
      ?? lookup('languageIds', language) ?? light?.file ?? theme.file];
    if (icon?.iconPath) return { file: path.join(dir, icon.iconPath) };
    if (!icon?.fontCharacter) return undefined;
    const font = theme.fonts?.find(f => f.id === icon.fontId) ?? theme.fonts?.[0];
    return {
      char: icon.fontCharacter.replace(/^\\([0-9a-f]+)$/i, (_, hex) => String.fromCodePoint(parseInt(hex, 16))),
      color: icon.fontColor, font: font?.id, size: icon.fontSize ?? font?.size
    };
  }

  const fonts = (theme.fonts ?? []).map(f => ({
    id: f.id, file: path.join(dir, f.src[0].path), weight: f.weight, style: f.style
  }));
  return { fonts, find };
}

module.exports = { loadFileIcons };
