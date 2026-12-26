const vscode = require('vscode');
const fs = require('fs');
const os = require('os');
const path = require('path');

const isClaude = tab => tab.input instanceof vscode.TabInputWebview && tab.input.viewType.includes('claudeVSCodePanel');
const svgUri = svg => `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;

// Icons of Claude Code tabs. The API does not give an extension the icon of another extension's tab,
// so the running, waiting and unread marks come from files Claude Code keeps for itself. They are not
// a public interface: when they cannot be read, the plain logo is shown.
class ClaudeTabs {
  constructor(storageDir, onChange) {
    this.sessionsDir = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'sessions');
    this.storageDir = storageDir;
    this.onChange = onChange;
    this.watchers = [];
    this.clear();
  }

  clear() {
    this.sessions = new Map(); // name -> { id, status }
    this.unread = new Set(); // ids
  }

  setWatching(on) {
    this.dispose();
    this.clear();
    if (on) {
      this.watch(this.sessionsDir, () => true, () => this.readSessions());
      this.watch(this.storageDir, file => file?.startsWith('state.vscdb'), () => this.readUnread());
      this.readSessions();
      this.readUnread();
    }
    this.onChange();
  }

  watch(dir, matches, read) {
    let wait;
    try {
      const watcher = fs.watch(dir, (_, file) => {
        if (!matches(file)) return;
        clearTimeout(wait);
        wait = setTimeout(read, 200);
      });
      watcher.on('error', () => { });
      this.watchers.push(() => { clearTimeout(wait); watcher.close(); });
    } catch { } // no Claude Code here
  }

  dispose() {
    for (const stop of this.watchers.splice(0)) stop();
  }

  readSessions() {
    const next = new Map();
    let files = [];
    try { files = fs.readdirSync(this.sessionsDir).filter(f => f.endsWith('.json')); } catch { }
    for (const f of files) {
      try {
        const s = JSON.parse(fs.readFileSync(path.join(this.sessionsDir, f), 'utf8'));
        if (s.name) next.set(s.name, { id: s.sessionId, status: s.status });
      } catch { } // being rewritten; the next event reads it again
    }
    const same = JSON.stringify([...next]) === JSON.stringify([...this.sessions]);
    this.sessions = next;
    if (!same) this.onChange();
  }

  readUnread() {
    const next = new Set();
    let db;
    try {
      const { DatabaseSync } = require('node:sqlite');
      db = new DatabaseSync(path.join(this.storageDir, 'state.vscdb'), { readOnly: true });
      const row = db.prepare('select value from ItemTable where key = ?').get('Anthropic.claude-code');
      for (const [key, ids] of Object.entries(JSON.parse(row.value))) {
        if (key.startsWith('sessionUnread:')) for (const id of ids) next.add(id);
      }
    } catch {
      return; // busy; the next event reads it again
    } finally {
      db?.close();
    }
    const same = next.size === this.unread.size && [...next].every(id => this.unread.has(id));
    this.unread = next;
    if (!same) this.onChange();
  }

  // Long tab titles are cut with an ellipsis, so those match by prefix.
  sessionOf(tab) {
    if (this.sessions.has(tab.label)) return this.sessions.get(tab.label);
    const cut = tab.label.match(/^(.+?)\s*(?:…|\.\.\.)$/);
    return cut ? [...this.sessions].find(([name]) => name.startsWith(cut[1]))?.[1] : undefined;
  }

  icon(tab) {
    const claude = vscode.extensions.getExtension('anthropic.claude-code');
    if (!claude) return undefined;
    const svg = name => fs.readFileSync(path.join(claude.extensionPath, 'resources', name), 'utf8');
    const { id, status } = this.sessionOf(tab) ?? {};
    try {
      if (status === 'busy') {
        // The done and pending icons are this logo with a filled dot; a running session has a ring instead.
        const d = svg('claude-logo.svg').match(/<path[^>]*? d="([^"]+)"/)[1];
        return svgUri('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><mask id="gap"><rect width="24" height="24" fill="white"/>'
          + `<circle cx="19.5" cy="4.5" r="6.5"/></mask><path mask="url(#gap)" fill="#d97757" d="${d}"/>`
          + '<circle cx="19.5" cy="4.5" r="3.5" fill="none" stroke="#d97757" stroke-width="2"/></svg>');
      }
      return svgUri(svg(status && status !== 'idle' ? 'claude-logo-pending.svg'
        : this.unread.has(id) ? 'claude-logo-done.svg' : 'claude-logo.svg'));
    } catch {
      return undefined;
    }
  }
}

module.exports = { ClaudeTabs, isClaude };
