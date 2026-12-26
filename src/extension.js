const vscode = require('vscode');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { loadFileIcons } = require('./fileIcons');
const { ClaudeTabs, isClaude } = require('./claudeTabs');

const GROUP_COMMANDS = ['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Eighth']
  .map(n => `workbench.action.focus${n}EditorGroup`);
const run = (cmd, ...args) => vscode.commands.executeCommand(cmd, ...args);
const uriOf = tab => tab.input?.uri ?? tab.input?.modified;

function activate(context) {
  const groups = () => vscode.window.tabGroups.all;
  const groupAt = column => groups().find(g => g.viewColumn === column);
  const tabAt = row => groupAt(row.column)?.tabs[row.index];
  let view;
  let fileIcons = loadFileIcons();

  let timer;
  function refresh() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!view) return;
      const url = file => view.webview.asWebviewUri(vscode.Uri.file(file)).toString();
      view.webview.postMessage({
        fonts: fileIcons.fonts.map(f => ({ ...f, url: url(f.file) })),
        groups: groups().map(g => ({
          name: groups().length > 1 ? `Group ${g.viewColumn}` : '',
          rows: g.tabs.map((t, i) => rowOf(t, g.viewColumn, i, url))
        }))
      });
    }, 30);
  }

  const claude = new ClaudeTabs(path.dirname(context.globalStorageUri.fsPath), refresh);

  function iconOf(tab, url) {
    const logo = isClaude(tab) && claude.icon(tab);
    if (logo) return { url: logo };
    const icon = fileIcons.find(uriOf(tab));
    return icon?.file ? { url: url(icon.file) } : icon;
  }

  // Folder relative to the workspace, empty for its root.
  function dirOf(uri) {
    const dir = path.dirname(uri.fsPath);
    const root = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
    return root && path.relative(root, dir) === '' ? '' : vscode.workspace.asRelativePath(dir);
  }

  function rowOf(tab, column, index, url) {
    const uri = uriOf(tab);
    const file = uri?.scheme === 'file';
    return {
      column, index, file, untitled: uri?.scheme === 'untitled',
      dir: file ? dirOf(uri) : '',
      label: tab.label,
      title: file ? uri.fsPath : tab.label,
      active: tab.isActive && groupAt(column).isActive,
      dirty: tab.isDirty,
      icon: iconOf(tab, url)
    };
  }

  async function open({ column, index }) {
    const group = groupAt(column);
    if (!group) return;
    if (!group.isActive) await run(GROUP_COMMANDS[groups().indexOf(group)]);
    await run('workbench.action.openEditorAtIndex', index);
  }

  // Only the active editor can be moved, so go back to the one that was in front afterwards.
  async function move({ column, index: from, to }) {
    const front = groupAt(column)?.tabs.findIndex(t => t.isActive);
    if (front === undefined || from === to) return;
    await open({ column, index: from });
    await run('moveActiveEditor', { to: 'position', by: 'tab', value: to + 1 });
    if (front === from) return;
    const shift = from < front && to >= front ? -1 : from > front && to <= front ? 1 : 0;
    await open({ column, index: front + shift });
  }

  const close = tabs => vscode.window.tabGroups.close(tabs.filter(Boolean));

  const provider = {
    resolveWebviewView(webviewView) {
      view = webviewView;
      view.onDidDispose(() => { if (view === webviewView) view = undefined; });
      const actions = { open, move, close: row => close([tabAt(row)]), ready: refresh };
      view.webview.onDidReceiveMessage(m => actions[m.type]?.(m));
      view.webview.options = {
        enableScripts: true,
        localResourceRoots: vscode.extensions.all
          .filter(e => e.packageJSON.contributes?.iconThemes).map(e => e.extensionUri)
      };
      view.webview.html = fs.readFileSync(path.join(__dirname, 'view.html'), 'utf8')
        .replaceAll('{{nonce}}', crypto.randomUUID()).replaceAll('{{source}}', view.webview.cspSource);
    }
  };

  // Right-click menu. Each command gets the row that was clicked.
  const withFile = cmd => row => run(cmd, uriOf(tabAt(row)));
  const commands = {
    openToSide: row => run('vscode.open', uriOf(tabAt(row)), vscode.ViewColumn.Beside),
    revealWindows: withFile('revealFileInOS'),
    revealMac: withFile('revealFileInOS'),
    revealLinux: withFile('revealFileInOS'),
    reopenWith: async row => { await open(row); await run('workbench.action.reopenWithEditor'); },
    copyPath: row => vscode.env.clipboard.writeText(uriOf(tabAt(row)).fsPath),
    copyRelativePath: row => vscode.env.clipboard.writeText(
      vscode.workspace.asRelativePath(uriOf(tabAt(row)), false).replaceAll('/', path.sep)),
    save: async row => { await open(row); await run('workbench.action.files.save'); },
    revert: async row => { await open(row); await run('workbench.action.files.revert'); },
    compareSaved: withFile('workbench.files.action.compareWithSaved'),
    selectForCompare: withFile('selectForCompare'),
    compareSelected: withFile('compareFiles'),
    close: row => close([tabAt(row)]),
    closeOthers: row => close(groupAt(row.column).tabs.filter((t, i) => i !== row.index && !t.isPinned)),
    closeSaved: row => close(groupAt(row.column).tabs.filter(t => !t.isDirty && !t.isPinned)),
    closeAll: () => run('workbench.action.closeAllEditors'),
    // The ... menu of the title
    newUntitled: () => run('workbench.action.files.newUntitledFile'),
    saveAll: () => run('workbench.action.files.saveAll'),
    closeAllEditors: () => run('workbench.action.closeAllEditors')
  };
  for (const [name, action] of Object.entries(commands)) {
    context.subscriptions.push(vscode.commands.registerCommand(`numberedTabs.${name}`, action));
  }

  function reloadIcons() {
    fileIcons = loadFileIcons();
    refresh();
  }
  const watchClaude = () => claude.setWatching(
    vscode.workspace.getConfiguration('numberedTabs').get('claudeStatus'));

  context.subscriptions.push(
    claude,
    { dispose: () => clearTimeout(timer) },
    vscode.window.registerWebviewViewProvider('numberedTabs', provider, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.window.tabGroups.onDidChangeTabs(refresh),
    vscode.window.tabGroups.onDidChangeTabGroups(refresh),
    vscode.window.onDidChangeActiveColorTheme(reloadIcons),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('workbench.iconTheme')) reloadIcons();
      if (e.affectsConfiguration('numberedTabs.claudeStatus')) watchClaude();
    })
  );
  watchClaude();
}

module.exports = { activate };
