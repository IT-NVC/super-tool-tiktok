// Thông báo hệ thống + mở thư mục (lấy từ multi-muse-ai). Windows: toast, macOS: Notification Center, Linux: notify-send.
const { execFile, spawn } = require('child_process');
const path = require('path');

const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';

function systemNotify(title, msg, subtitle = '') {
  const clean = t => String(t || '').replace(/["'`\\$<>&]/g, '').slice(0, 250);
  if (IS_MAC) {
    execFile('/usr/bin/osascript', ['-e', `display notification "${clean(msg)}" with title "${clean(title)}" subtitle "${clean(subtitle)}" sound name "Glass"`], () => {});
  } else if (IS_WIN) {
    const ps = `
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] > $null
$x = New-Object Windows.Data.Xml.Dom.XmlDocument
$x.LoadXml('<toast><visual><binding template="ToastGeneric"><text>${clean(title)}</text><text>${clean(msg)}</text><text>${clean(subtitle)}</text></binding></visual></toast>')
$app = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show([Windows.UI.Notifications.ToastNotification]::new($x))`;
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps], { windowsHide: true }, () => {});
  } else {
    execFile('notify-send', [clean(title), clean(msg)], () => {});
  }
}

function revealPath(target, isFile = false) {
  const opts = { detached: true, stdio: 'ignore', windowsHide: false };
  let cmd, args;
  if (IS_MAC) { cmd = 'open'; args = isFile ? ['-R', target] : [target]; }
  else if (IS_WIN) { cmd = 'explorer.exe'; args = isFile ? ['/select,', target] : [path.resolve(target)]; }
  else { cmd = 'xdg-open'; args = [isFile ? path.dirname(target) : target]; }
  try { spawn(cmd, args, opts).on('error', () => {}).unref(); } catch (e) {}
}

function openBrowser(url) {
  const cmd = IS_MAC ? 'open' : IS_WIN ? 'explorer.exe' : 'xdg-open';
  try { spawn(cmd, [url], { detached: true, stdio: 'ignore', windowsHide: true }).on('error', () => {}).unref(); } catch (e) {}
}

module.exports = { systemNotify, revealPath, openBrowser };
