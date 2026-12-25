// A build without premium/ is not the official app: it must never install the official app's update over itself.
// Source text on purpose: electron-updater only runs in a packaged app. Same rule on macOS and Windows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const main = fs.readFileSync(new URL('../../main.ts', import.meta.url), 'utf8').replaceAll('\r\n', '\n');

test('a core-only build neither installs updates nor looks for them by itself', () => {
  const gate = main.slice(main.indexOf('function canAutoInstall(): boolean {'));
  assert.match(gate.slice(0, 160), /if \(!app\.isPackaged \|\| isCoreOnlyBuild\(\)\) return false/, 'before any platform is considered');
  const at = main.indexOf('autoUpdater.checkForUpdatesAndNotify().catch');
  assert.match(main.slice(at - 900, at), /\} else if \(isCoreOnlyBuild\(\)\) \{/);
});
