// Sensei Hakuun — his hands and his Scroll (main process). Loaded by core.js.
// Tools Sensei's mind can use on the PC, his memory, timers and watchers, live machine stats,
// the wake-word ears, and the Scroll window. Everything idles when not in use: the stats loop only
// runs while the Scroll is open, and the window watcher only while a "when … opens" rule exists.
module.exports = function mind(ctx) {
  const { electron, app, ipcMain, broadcast, log, webPath, PRELOAD, settings, saveSettings, publicSettings, psRun, launchItem, getOverlay, EARS_DIR, whisperExe, ensureEars, download, say: sayInfo } = ctx;
  const { BrowserWindow, screen, shell, clipboard, Notification, desktopCapturer } = electron;
  const path = require('path'), fs = require('fs'), os = require('os');
  const { spawn, execFile } = require('child_process');
  const UD = app.getPath('userData');
  const isWin = process.platform === 'win32';

  /* ---------------- small helpers ---------------- */
  const readJSON = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return d; } };
  const writeJSON = (f, v) => { try { fs.writeFileSync(f, JSON.stringify(v, null, 2)); } catch (e) { log('write', f, e); } };
  // run a PowerShell script once; text values travel in environment variables so nothing needs quoting
  function ps1(script, env = {}, timeout = 15000) {
    if (!isWin) return Promise.resolve('');
    return new Promise(res => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { windowsHide: true, timeout, maxBuffer: 4 << 20, env: { ...process.env, ...env } }, (e, out, err) => { if (e) log('ps1', e.message, String(err || '').slice(-300)); res(String(out || '').trim()); }));
  }
  const speak = text => { const o = getOverlay(); if (o && !o.isDestroyed()) o.webContents.send('say', { kind: 'speak', text }); };
  const toast = (title, body) => { try { new Notification({ title, body, silent: true }).show(); } catch (e) {} };
  const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

  /* ---------------- the Scroll's log of what Sensei heard and did ---------------- */
  const agentLog = [];
  function agentEvent(ev) { ev = { ...ev, t: Date.now() }; agentLog.push(ev); while (agentLog.length > 60) agentLog.shift(); broadcast('agent', ev); }
  ipcMain.on('agent:event', (e, ev) => agentEvent(ev));
  ipcMain.handle('agent:log', () => agentLog);
  ipcMain.on('agent:ask', (e, text) => { const o = getOverlay(); if (o && !o.isDestroyed() && text) o.webContents.send('ask-text', String(text).slice(0, 500)); });

  /* ---------------- memory: things Gabriel tells Sensei to keep ---------------- */
  const MEM = path.join(UD, 'memory.json');
  let memory = readJSON(MEM, []);
  const pushMem = () => { writeJSON(MEM, memory); broadcast('memory', memory); };
  function remember(fact) { fact = String(fact || '').trim().slice(0, 200); if (!fact) return 'nothing to remember';
    if (memory.some(m => norm(m.fact) === norm(fact))) return 'already remembered';
    memory.push({ fact, at: Date.now() }); while (memory.length > 60) memory.shift(); pushMem(); return 'remembered'; }
  function forget(q) { const n = norm(q); const before = memory.length;
    memory = memory.filter(m => !(norm(m.fact).includes(n) || (n.length > 3 && n.includes(norm(m.fact))))); pushMem(); return before - memory.length ? `forgot ${before - memory.length}` : 'nothing matched'; }
  ipcMain.handle('memory:list', () => memory);
  ipcMain.handle('memory:remove', (e, i) => { memory.splice(i, 1); pushMem(); return memory; });

  /* ---------------- timers & reminders ---------------- */
  const TIM = path.join(UD, 'timers.json');
  let timers = readJSON(TIM, []).filter(t => t.at > Date.now() - 60000);
  const pushTimers = () => { writeJSON(TIM, timers); broadcast('timers', timers); };
  function addTimer(label, at) { const t = { id: Math.random().toString(36).slice(2, 9), label: String(label || 'Timer').slice(0, 60), at }; timers.push(t); timers.sort((a, b) => a.at - b.at); pushTimers(); return t; }
  function atClock(hhmm) { const m = String(hhmm || '').trim().toLowerCase().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/); if (!m) return null;
    let h = +m[1], mi = +(m[2] || 0); if (m[3] === 'pm' && h < 12) h += 12; if (m[3] === 'am' && h === 12) h = 0; if (h > 23 || mi > 59) return null;
    const d = new Date(); d.setHours(h, mi, 0, 0); if (d.getTime() <= Date.now() + 5000) d.setDate(d.getDate() + 1); return d.getTime(); }
  setInterval(() => { const now = Date.now(), due = timers.filter(t => t.at <= now); if (!due.length) return;
    timers = timers.filter(t => t.at > now); pushTimers();
    due.forEach(t => { toast('Sensei Hakuun', t.label); speak(`${t.label}. The time has come, my student.`); agentEvent({ type: 'timer', text: t.label }); }); }, 1000);
  ipcMain.handle('timers:list', () => timers);
  ipcMain.handle('timers:cancel', (e, id) => { timers = timers.filter(t => t.id !== id); pushTimers(); return timers; });
  ipcMain.handle('timers:add', (e, label, minutes) => { addTimer(label, Date.now() + Math.max(.1, +minutes || 5) * 60000); return timers; });

  /* ---------------- windows on the PC ---------------- */
  async function listWindows() {
    const out = await ps1(`@(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } | ForEach-Object { @{ id = $_.Id; p = $_.ProcessName; t = $_.MainWindowTitle } }) | ConvertTo-Json -Compress -Depth 3`);
    try { const j = JSON.parse(out || '[]'); return (Array.isArray(j) ? j : [j]).filter(w => w && w.t && !/^(Sensei|Settings — Sensei|Sensei's mind)/.test(w.t) && !/^(TextInputHost|ApplicationFrameHost)$/i.test(w.p)); } catch (e) { return []; }
  }
  async function findWindow(q) { const n = norm(q).replace(/^(the|my)\s+/, ''); if (!n) return null; const ws = await listWindows(); let best = null, bs = 0;
    for (const w of ws) { const t = norm(w.t), p = norm(w.p); const s = p === n ? 5 : t === n ? 5 : p.startsWith(n) ? 4 : p.includes(n) ? 3.5 : t.includes(n) ? 3 : n.split(' ').filter(x => x.length > 2 && (t.includes(x) || p.includes(x))).length; if (s > bs) { bs = s; best = w; } }
    return bs >= 1 ? best : null; }
  const USER32 = `Add-Type -Name W -Namespace U -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h,int c);[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);'`;
  async function focusWindow(q) { const w = await findWindow(q); if (!w) return `no open window matches "${q}"`;
    await ps1(`${USER32}; $p=Get-Process -Id $env:SM_PID; [U.W]::ShowWindow($p.MainWindowHandle,9)|Out-Null; (New-Object -ComObject WScript.Shell).AppActivate($p.Id)|Out-Null; [U.W]::SetForegroundWindow($p.MainWindowHandle)|Out-Null`, { SM_PID: String(w.id) });
    return `switched to ${w.t}`; }
  async function minimizeWindow(q) { const w = await findWindow(q); if (!w) return `no open window matches "${q}"`;
    await ps1(`${USER32}; $p=Get-Process -Id $env:SM_PID; [U.W]::ShowWindow($p.MainWindowHandle,6)|Out-Null`, { SM_PID: String(w.id) }); return `minimized ${w.t}`; }
  async function closeWindow(q) { const w = await findWindow(q); if (!w) return `no open window matches "${q}"`;
    await ps1(`$p=Get-Process -Id $env:SM_PID; $p.CloseMainWindow()|Out-Null`, { SM_PID: String(w.id) }); return `asked ${w.t} to close`; }

  /* ---------------- sound & media (media keys through the shell's user32 helper) ---------------- */
  const Z = '[UIntPtr]::Zero';
  const tap = (vk, n = 1) => psRun(`for($i=0;$i -lt ${n};$i++){[SM]::keybd_event(${vk},0,0,${Z});[SM]::keybd_event(${vk},0,2,${Z})}`);
  function setVolume(pct) { pct = Math.max(0, Math.min(100, Math.round(+pct))); tap(174, 50); tap(175, Math.round(pct / 2)); return `volume ${pct}%`; }
  function volume(dir, steps) { const n = Math.max(1, Math.min(25, Math.round(+steps || 5))); tap(dir === 'down' ? 174 : 175, n); return `volume ${dir === 'down' ? 'down' : 'up'} ${n * 2}%`; }
  function media(a) { const vk = { play_pause: 179, pause: 179, play: 179, next: 176, previous: 177, prev: 177, mute: 173, stop: 178 }[a]; if (!vk) return 'unknown media action'; tap(vk); return a.replace('_', '/'); }

  /* ---------------- screen ---------------- */
  async function grab(maxW) { const d = screen.getPrimaryDisplay(), sz = d.size, sc = d.scaleFactor || 1; const w = Math.round(sz.width * sc), h = Math.round(sz.height * sc);
    const k = maxW ? Math.min(1, maxW / w) : 1;
    const src = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: Math.round(w * k), height: Math.round(h * k) } });
    const s = src.find(x => String(x.display_id) === String(d.id)) || src[0]; if (!s) throw new Error('no screen'); return s.thumbnail; }
  async function screenshot() { const img = await grab(0); const dir = path.join(app.getPath('pictures'), 'Sensei Screenshots'); fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, 'Screenshot ' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-') + '.png'); fs.writeFileSync(f, img.toPNG()); return f; }
  // hide Sensei and the Scroll for a moment so he sees what is behind them
  async function look() { const o = getOverlay(), wasScroll = scrollWin && !scrollWin.isDestroyed() && scrollWin.isVisible();
    try { if (o && !o.isDestroyed()) o.setOpacity(0); if (wasScroll) scrollWin.setOpacity(0); await new Promise(r => setTimeout(r, 120));
      return (await grab(1280)).toJPEG(72).toString('base64'); }
    finally { if (o && !o.isDestroyed()) o.setOpacity(1); if (wasScroll) scrollWin.setOpacity(1); } }

  /* ---------------- machine stats ---------------- */
  let cpuPrev = os.cpus();
  function cpuPct() { const now = os.cpus(); let idle = 0, tot = 0; now.forEach((c, i) => { const p = cpuPrev[i] || c; const a = Object.values(c.times).reduce((x, y) => x + y, 0), b = Object.values(p.times).reduce((x, y) => x + y, 0); tot += a - b; idle += c.times.idle - p.times.idle; }); cpuPrev = now; return tot > 0 ? Math.round((1 - idle / tot) * 100) : 0; }
  let gpuPct = null, lastTitles = [];
  function nowPlaying(ws) {
    const sp = ws.find(w => /^spotify$/i.test(w.p) && !/^spotify( premium| free)?$/i.test(w.t)); if (sp) return { title: sp.t, source: 'Spotify' };
    const br = ws.find(w => /^(chrome|msedge|firefox|brave|opera|vivaldi|arc)$/i.test(w.p) && / - YouTube( Music)?\b/.test(w.t));
    if (br) { const m = br.t.match(/^(.*?) - (YouTube Music|YouTube)\b/); return { title: m ? m[1].replace(/^\(\d+\)\s*/, '') : br.t, source: m ? m[2] : 'Browser' }; }
    const sc = ws.find(w => /soundcloud/i.test(w.t)); if (sc) return { title: sc.t.replace(/\s*\|\s*.*$/, ''), source: 'SoundCloud' };
    return null; }
  function stats() { return { cpu: cpuPct(), gpu: gpuPct, ramUsed: +((os.totalmem() - os.freemem()) / 2 ** 30).toFixed(1), ramTotal: Math.round(os.totalmem() / 2 ** 30), playing: nowPlaying(lastTitles) }; }
  // one PowerShell loop feeds GPU load and window titles, only while the Scroll is open
  let statProc = null, statT = null;
  function statsOn() {
    if (statT) return; statT = setInterval(() => broadcast('stats', stats()), 2000); broadcast('stats', stats());
    if (!isWin || statProc) return;
    const script = `while($true){ $g=$null; try { $g=((Get-Counter '\\GPU Engine(*engtype_3D)\\Utilization Percentage' -ErrorAction Stop).CounterSamples | Measure-Object CookedValue -Sum).Sum } catch {}; $w=@(Get-Process | Where-Object { $_.MainWindowTitle } | ForEach-Object { @{ p=$_.ProcessName; t=$_.MainWindowTitle } }); [Console]::Out.WriteLine((@{ gpu=$g; win=$w } | ConvertTo-Json -Compress -Depth 3)); [Console]::Out.Flush(); Start-Sleep -Seconds 2 }`;
    statProc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    let buf = ''; statProc.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); try { const j = JSON.parse(line); gpuPct = j.gpu == null ? null : Math.round(Math.min(100, j.gpu)); lastTitles = Array.isArray(j.win) ? j.win : j.win ? [j.win] : []; } catch (e) {} } });
    statProc.on('exit', () => { statProc = null; }); statProc.on('error', () => { statProc = null; });
  }
  function statsOff() { clearInterval(statT); statT = null; if (statProc) { try { statProc.kill(); } catch (e) {} statProc = null; } }
  app.on('will-quit', statsOff);
  ipcMain.handle('stats', () => stats());

  /* ---------------- watchers: "when Deadlock opens, set the volume to 30" ---------------- */
  let watchers = [], watchT = null;
  const MAIN_TOOLS = new Set(['media', 'set_volume', 'volume', 'say', 'set_timer', 'screenshot', 'minimize_window', 'focus_window']);
  function addWatcher(match, then) { then = (Array.isArray(then) ? then : []).filter(a => a && MAIN_TOOLS.has(a.tool)).slice(0, 4); if (!match || !then.length) return 'nothing to watch for';
    watchers.push({ match: String(match), then, until: Date.now() + 3 * 3600e3 }); broadcast('watchers', watchers.map(w => w.match));
    if (!watchT) watchT = setInterval(watchTick, 4000); return `watching for ${match}`; }
  async function watchTick() { watchers = watchers.filter(w => w.until > Date.now()); if (!watchers.length) { clearInterval(watchT); watchT = null; broadcast('watchers', []); return; }
    const ws = await listWindows(); const left = [];
    for (const w of watchers) { const n = norm(w.match); const hit = ws.find(x => norm(x.p).includes(n) || norm(x.t).includes(n));
      if (hit) { agentEvent({ type: 'watch', text: `${w.match} opened` }); for (const a of w.then) await runTool(a.tool, a.args || {}); } else left.push(w); }
    watchers = left; broadcast('watchers', watchers.map(w => w.match)); }

  /* ---------------- the tools ---------------- */
  const FOLDERS = { downloads: 'downloads', documents: 'documents', desktop: 'desktop', pictures: 'pictures', music: 'music', videos: 'videos' };
  async function runTool(name, a = {}) {
    try {
      switch (name) {
        case 'media': return media(a.action);
        case 'set_volume': return setVolume(a.percent);
        case 'volume': return volume(a.direction, a.steps);
        case 'say': speak(String(a.text || '').slice(0, 300)); return 'said';
        case 'list_windows': return (await listWindows()).map(w => `${w.p}: ${w.t}`).slice(0, 40).join('\n') || 'no windows';
        case 'focus_window': return await focusWindow(a.match);
        case 'minimize_window': return await minimizeWindow(a.match);
        case 'close_window': return await closeWindow(a.match);
        case 'minimize_all': await ps1('(New-Object -ComObject Shell.Application).MinimizeAll()'); return 'minimized everything';
        case 'restore_all': await ps1('(New-Object -ComObject Shell.Application).UndoMinimizeALL()'); return 'restored windows';
        case 'screenshot': { const f = await screenshot(); return 'saved ' + path.basename(f); }
        case 'read_clipboard': return (clipboard.readText() || '(clipboard is empty)').slice(0, 4000);
        case 'copy_text': clipboard.writeText(String(a.text || '')); return 'copied';
        case 'system_stats': { const s = stats(); return `CPU ${s.cpu}%, ${s.gpu == null ? 'GPU unknown' : 'GPU ' + s.gpu + '%'}, RAM ${s.ramUsed}/${s.ramTotal} GB, uptime ${Math.round(os.uptime() / 3600)} h` + (s.playing ? `, playing ${s.playing.title} (${s.playing.source})` : ''); }
        case 'set_timer': { const m = Math.max(.1, Math.min(24 * 60, +a.minutes || 0)); if (!m) return 'how many minutes?'; const t = addTimer(a.label || `${m} minute timer`, Date.now() + m * 60000); return `timer "${t.label}" for ${m} min`; }
        case 'set_reminder': { const at = atClock(a.at); if (!at) return `could not read the time "${a.at}"`; const t = addTimer(a.label || 'Reminder', at); return `reminder "${t.label}" at ${new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`; }
        case 'cancel_timer': { const n = norm(a.label); const before = timers.length; timers = timers.filter(t => n && !norm(t.label).includes(n)); if (!n) timers = []; pushTimers(); return `cancelled ${before - timers.length}`; }
        case 'list_timers': return timers.map(t => `${t.label} at ${new Date(t.at).toLocaleTimeString()}`).join('\n') || 'no timers';
        case 'remember': return remember(a.fact);
        case 'forget': return forget(a.fact);
        case 'when_window_opens': return addWatcher(a.match, a.then);
        case 'open_folder': { const k = FOLDERS[norm(a.which)] || (norm(a.which) === 'screenshots' ? 'screens' : null); if (!k) return 'unknown folder';
          const p = k === 'screens' ? path.join(app.getPath('pictures'), 'Sensei Screenshots') : app.getPath(k); fs.mkdirSync(p, { recursive: true }); shell.openPath(p); return 'opened ' + a.which; }
        case 'lock_pc': if (isWin) execFile('rundll32.exe', ['user32.dll,LockWorkStation'], { windowsHide: true }); return 'locked';
        case 'open_scroll': toggleScroll(true); return 'opened the Scroll';
        default: return 'unknown tool ' + name;
      }
    } catch (e) { log('tool', name, e); return 'failed: ' + e.message; }
  }
  ipcMain.handle('tool', (e, name, args) => runTool(name, args));
  ipcMain.handle('look', async () => { try { return await look(); } catch (e) { log('look', e); return null; } });
  ipcMain.handle('windows', () => listWindows());

  /* ---------------- wake word ears: a tiny whisper model that only runs when someone speaks ---------------- */
  const WAKE_MODEL = path.join(EARS_DIR, 'ggml-tiny.en.bin');
  const wakeReady = () => !!(whisperExe() && fs.existsSync(WAKE_MODEL));
  let wakeSetup = null;
  function ensureWake() {
    if (wakeReady()) return Promise.resolve(true); if (wakeSetup) return wakeSetup;
    wakeSetup = (async () => { try { if (!(await ensureEars())) return false;
        if (!fs.existsSync(WAKE_MODEL)) { sayInfo('Sharpening my ears for my name… (one time, about 75 MB)', 'setup');
          await download('https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.en.bin', WAKE_MODEL + '.part', p => broadcast('setup-progress', { what: 'wake', p })); fs.renameSync(WAKE_MODEL + '.part', WAKE_MODEL); }
        broadcast('settings', publicSettings()); return true; } catch (e) { log('wake setup', e); sayInfo('My ears could not learn my name: ' + e.message, 'error'); return false; } finally { wakeSetup = null; } })();
    return wakeSetup; }
  let wakeBusy = false;
  ipcMain.handle('wake:ready', () => wakeReady());
  ipcMain.handle('wake:setup', () => ensureWake());
  ipcMain.handle('wake:transcribe', async (e, wav) => {
    if (wakeBusy || !wakeReady()) return null; wakeBusy = true;
    const f = path.join(os.tmpdir(), 'sensei-wake-' + Date.now() + '.wav'); fs.writeFileSync(f, Buffer.from(wav));
    try { return await new Promise(res => execFile(whisperExe(), ['-m', WAKE_MODEL, '-f', f, '-nt', '-np', '-l', 'en', '-bs', '1', '-t', '2', '--prompt', 'Hey Sensei.'], { windowsHide: true, timeout: 20000, maxBuffer: 1 << 20 },
      (err, out) => res(String(out || '').replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim()))); }
    finally { wakeBusy = false; fs.rmSync(f, { force: true }); }
  });
  if (settings.wakeWord) setTimeout(ensureWake, 10000);

  /* ---------------- the Scroll window ---------------- */
  let scrollWin = null;
  function createScroll() {
    const d = screen.getPrimaryDisplay().workArea, W = 400, H = Math.min(820, d.height - 40);
    scrollWin = new BrowserWindow({ width: W, height: H, x: d.x + d.width - W - 16, y: d.y + Math.round((d.height - H) / 2), frame: false, transparent: true, resizable: false, show: false,
      skipTaskbar: true, alwaysOnTop: true, backgroundColor: '#00000000', title: 'The Scroll — Sensei', webPreferences: { preload: PRELOAD } });
    scrollWin.setAlwaysOnTop(true, 'floating'); scrollWin.loadFile(webPath('scroll.html'));
    scrollWin.on('show', statsOn); scrollWin.on('hide', statsOff); scrollWin.on('closed', () => { statsOff(); scrollWin = null; });
  }
  function toggleScroll(show) {
    if (!scrollWin || scrollWin.isDestroyed()) createScroll();
    const vis = scrollWin.isVisible(); if (show === false || (show === undefined && vis)) { scrollWin.hide(); return; }
    if (!vis) { if (scrollWin.webContents.isLoading()) scrollWin.once('ready-to-show', () => scrollWin.show()); else scrollWin.show(); } scrollWin.focus();
  }
  ipcMain.on('scroll', (e, show) => toggleScroll(show));

  return { toggleScroll, ensureWake, wakeReady, runTool, reloadScroll: () => { if (scrollWin && !scrollWin.isDestroyed()) scrollWin.loadFile(webPath('scroll.html')); } };
};
