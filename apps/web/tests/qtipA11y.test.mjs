import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, '..');

function readWebFile(relPath) {
  return fs.readFileSync(path.join(WEB_ROOT, relPath), 'utf8');
}

function extractQTipSource(src) {
  const start = src.indexOf('export const QTip:');
  assert.ok(start >= 0, 'QTip export should exist in SettingsVisualCards.tsx');
  const end = src.indexOf('export const WrapModeVisualCards:', start);
  assert.ok(end > start, 'WrapModeVisualCards should follow QTip');
  return src.slice(start, end);
}

test('QTip renders native button with concise accessible name, useId aria-describedby link, and role="tooltip" portal', () => {
  const src = readWebFile('src/components/SettingsVisualCards.tsx');
  const qtip = extractQTipSource(src);

  assert.match(qtip, /useId\(\)/);
  assert.match(qtip, /<button[\s\S]*?type="button"[\s\S]*?className=\{`pref-qtip/);
  assert.doesNotMatch(qtip, /<span[^>]*className=\{`pref-qtip/);
  assert.match(qtip, /aria-label=\{label\}/);
  assert.match(qtip, /aria-describedby=\{open \? tooltipId : undefined\}/);
  assert.match(qtip, /<span className="pref-qtip-badge" aria-hidden="true">/);
  assert.match(qtip, /id=\{tooltipId\}[\s\S]*?role="tooltip"/);
});

test('QTip preserves focus on Escape and supports hoverable portal with close delay and click toggle', () => {
  const src = readWebFile('src/components/SettingsVisualCards.tsx');
  const qtip = extractQTipSource(src);

  // Escape dismissal must never blur the trigger button
  assert.doesNotMatch(qtip, /triggerRef\.current\?\.blur\(\)/);
  assert.match(qtip, /dismissedByEscapeRef\.current\s*=\s*true/);
  assert.match(qtip, /e\.key !== 'Escape'/);
  assert.match(qtip, /e\.stopImmediatePropagation\(\)/);

  // Close-delay timer and portal hover handlers keep tooltip open across gap
  assert.match(src, /const QTIP_CLOSE_DELAY_MS\s*=\s*150/);
  assert.match(qtip, /isPortalHoveredRef\.current\s*=\s*true/);
  assert.match(qtip, /isPortalHoveredRef\.current\s*=\s*false/);
  assert.match(qtip, /scheduleClose\(\)/);
  assert.match(qtip, /onPointerDown=\{/);
  assert.match(qtip, /onClick=\{/);
  assert.match(qtip, /data-placement=\{pos\.placement\}/);
});

test('PreferencesModal capture-phase Escape guard defers to open .pref-qtip-portal before clearing search or closing modal', () => {
  const src = readWebFile('src/components/PreferencesModal.tsx');
  assert.match(
    src,
    /document\.querySelector\(['"][^'"]*\.tg-select-menu[^'"]*\.pref-qtip-portal[^'"]*['"]\)/
  );
});

test('ToggleSwitch decouples interactive help controls from <label htmlFor={switchId}> and all 3 nested QTip sites use help prop', () => {
  const toggleSrc = readWebFile('src/components/ToggleSwitch.tsx');
  assert.match(toggleSrc, /help\?:\s*React\.ReactNode/);
  assert.match(toggleSrc, /const switchId = useId\(\)/);
  assert.match(toggleSrc, /<div className=\{rootClass\} title=\{title\}>/);
  assert.match(toggleSrc, /<label className="tg-switch-label" htmlFor=\{switchId\}>/);
  assert.match(toggleSrc, /id=\{switchId\}/);

  // Verify the 3 call sites pass QTip via help= rather than nesting inside label=
  const settingsPanelSrc = readWebFile('src/components/sidebar/SettingsPanel.tsx');
  assert.match(
    settingsPanelSrc,
    /<ToggleSwitch[\s\S]*?label=\{<span className="cs-lbl">固定小数位补零<\/span>\}[\s\S]*?help=\{<QTip/
  );

  const cardsSrc = readWebFile('src/components/SettingsVisualCards.tsx');
  assert.match(
    cardsSrc,
    /<ToggleSwitch[\s\S]*?label="显示词条状态标记"[\s\S]*?help=\{<QTip/
  );
  assert.match(
    cardsSrc,
    /<ToggleSwitch[\s\S]*?label="启动时恢复上次未关闭的工作"[\s\S]*?help=\{\s*<QTip/
  );
});

test('preferences.css enforces 24x24px minimum target on .pref-qtip, 14x14px .pref-qtip-badge, and pointer-events: auto on .pref-qtip-portal', () => {
  const css = readWebFile('src/styles/preferences.css');

  const qtipMatch = css.match(/\.pref-qtip\s*\{([^}]*)\}/);
  assert.ok(qtipMatch, '.pref-qtip rule should exist');
  assert.match(qtipMatch[1], /min-width:\s*24px/);
  assert.match(qtipMatch[1], /min-height:\s*24px/);

  const badgeMatch = css.match(/\.pref-qtip-badge\s*\{([^}]*)\}/);
  assert.ok(badgeMatch, '.pref-qtip-badge rule should exist');
  assert.match(badgeMatch[1], /width:\s*14px/);
  assert.match(badgeMatch[1], /height:\s*14px/);

  const portalMatch = css.match(/\.pref-qtip-portal\s*\{([^}]*)\}/);
  assert.ok(portalMatch, '.pref-qtip-portal rule should exist');
  assert.match(portalMatch[1], /pointer-events:\s*auto/);
  assert.doesNotMatch(portalMatch[1], /pointer-events:\s*none/);
});
