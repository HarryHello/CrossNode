import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { resolvePowerState } from '../packages/workbench/src/lib-power.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const readText = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('resolvePowerState classifies active, background, and paused tiers', () => {
  assert.equal(resolvePowerState({ documentHidden: false, documentHasFocus: true, desktop: null }), 'active');
  assert.equal(resolvePowerState({ documentHidden: false, documentHasFocus: false, desktop: null }), 'background');
  assert.equal(resolvePowerState({ documentHidden: true, documentHasFocus: true, desktop: null }), 'paused');

  assert.equal(
    resolvePowerState({
      documentHidden: false,
      documentHasFocus: true,
      desktop: { occluded: true, minimized: false, focused: true, visible: true },
    }),
    'paused',
  );
  assert.equal(
    resolvePowerState({
      documentHidden: false,
      documentHasFocus: true,
      desktop: { occluded: false, minimized: true, focused: true, visible: true },
    }),
    'paused',
  );
  assert.equal(
    resolvePowerState({
      documentHidden: false,
      documentHasFocus: true,
      desktop: { occluded: false, minimized: false, focused: true, visible: false },
    }),
    'paused',
  );
  assert.equal(
    resolvePowerState({
      documentHidden: false,
      documentHasFocus: true,
      desktop: { occluded: false, minimized: false, focused: false, visible: true },
    }),
    'background',
  );
  assert.equal(
    resolvePowerState({
      documentHidden: false,
      documentHasFocus: false,
      desktop: { occluded: false, minimized: false, focused: true, visible: true },
    }),
    'active',
  );
});

test('global and component CSS pause decorative animations and drop expensive compositor hints', () => {
  const styles = readText('packages/workbench/src/styles.css');
  assert.match(styles, /:root\[data-power-paused='true'\]\s*\*/);
  assert.match(styles, /:root\[data-power-state='background'\]\s*\*/);
  assert.match(styles, /animation-play-state:\s*paused\s*!important/);

  const providerCss = readText('packages/workbench/src/styles-provider-spinner.css');
  assert.doesNotMatch(providerCss, /@keyframes\s+pv-shimmer/);
  assert.match(providerCss, /@keyframes\s+pv-label-breathe/);

  const swarmPane = readText('packages/workbench/src/ui-swarm-pane.tsx');
  assert.match(swarmPane, /animated=\{false\}/);
  assert.match(swarmPane, /data-live=\{live > 0 \? 'true' : undefined\}/);

  const sessionVideo = readText('packages/workbench/src/ui-session-video-layer.tsx');
  assert.match(sessionVideo, /usePowerState/);
  assert.match(sessionVideo, /powerPausedVideo/);

  const swarmCss = readText('packages/workbench/src/styles-swarm.css');
  assert.doesNotMatch(swarmCss, /@keyframes\s+swarm-flow/);
  assert.doesNotMatch(swarmCss, /stroke-dashoffset/);
  assert.match(swarmCss, /animation:\s*swarm-breathe/);
  const hintBlock = swarmCss.match(/\.swarm-post-expand-hint\s*\{[^}]*\}/);
  assert.ok(hintBlock, 'expected .swarm-post-expand-hint rule');
  assert.doesNotMatch(hintBlock[0], /backdrop-filter/);

  const agCss = readText('packages/workbench/src/styles-antigravity-spinner.css');
  const agDotBlock = agCss.match(/\.ag-spinner-dot\s*\{[^}]*\}/);
  assert.ok(agDotBlock, 'expected .ag-spinner-dot rule');
  assert.doesNotMatch(agDotBlock[0], /will-change/);
  assert.match(agCss, /\.ag-gem-stage\[data-offscreen='1'\]\s*\*\s*\{[^}]*animation-play-state:\s*paused\s*!important/);

  const claudeCss = readText('packages/workbench/src/styles-claude-spinner.css');
  const claudeDotBlock = claudeCss.match(/\.claude-spinner-dot\s*\{[^}]*\}/);
  assert.ok(claudeDotBlock, 'expected .claude-spinner-dot rule');
  assert.doesNotMatch(claudeDotBlock[0], /will-change/);
});

test('workbench entrypoint, timers, and animation loops wire into lib-power and sharedClock', () => {
  const app = readText('packages/workbench/src/app.tsx');
  assert.match(app, /import\s*\{\s*initPowerLifecycle\s*\}\s*from\s*'\.\/lib-power\.ts'/);
  assert.match(app, /initPowerLifecycle\(\);/);

  const libClock = readText('packages/workbench/src/lib-clock.ts');
  assert.match(libClock, /isPowerPaused/);
  assert.match(libClock, /subscribePowerState/);

  const libHooks2 = readText('packages/workbench/src/lib-hooks2.ts');
  assert.match(libHooks2, /getPowerState/);
  assert.match(libHooks2, /subscribePowerState/);
  assert.match(libHooks2, /ms\s*\*\s*2/);

  const dashboard = readText('packages/workbench/src/ui-dashboard-speed.tsx');
  const dragon = dashboard.slice(dashboard.indexOf('export function DragonSprite'));
  assert.doesNotMatch(dragon, /requestAnimationFrame/);
  assert.match(dragon, /window\.setTimeout/);
  assert.match(dragon, /isPowerPaused/);
  assert.match(dragon, /isPowerBackground/);
  assert.match(dragon, /IntersectionObserver/);

  const providerSpinner = readText('packages/workbench/src/ui-provider-spinner.tsx');
  assert.doesNotMatch(providerSpinner, /requestAnimationFrame/);
  assert.match(providerSpinner, /MutationObserver/);
  assert.match(providerSpinner, /IntersectionObserver/);
  assert.match(providerSpinner, /sharedClock\(1000\)/);
  assert.match(providerSpinner, /useElapsedSeconds\(startedAt,\s*!hideElapsed\)/);

  const orbital = readText('packages/workbench/src/lib-antigravity-orbital.ts');
  assert.match(orbital, /subscribePowerState/);
  assert.match(orbital, /isPowerPaused/);
  assert.match(orbital, /unsubPower\(\)/);

  const agSpinner = readText('packages/workbench/src/ui-antigravity-spinner.tsx');
  assert.match(agSpinner, /data-offscreen/);
  assert.match(agSpinner, /sharedClock\(1000\)/);
  assert.doesNotMatch(agSpinner, /setInterval/);

  const claudeSpinner = readText('packages/workbench/src/ui-claude-spinner.tsx');
  assert.match(claudeSpinner, /subscribePowerState/);
  assert.match(claudeSpinner, /sharedClock\(1000\)/);

  const audience = readText('packages/workbench/src/ui-call-audience.tsx');
  assert.match(audience, /subscribePowerState/);

  const bgTasks = readText('packages/workbench/src/ui-background-tasks.tsx');
  assert.match(bgTasks, /sharedClock\(1000\)/);
  assert.match(bgTasks, /subscribePowerState/);

  const changesCard = readText('packages/workbench/src/ui-changes-card.tsx');
  assert.match(changesCard, /subscribePowerState/);
  assert.match(changesCard, /9000/);

  const steps = readText('packages/workbench/src/ui-steps.tsx');
  assert.match(steps, /subscribePowerState/);
  assert.match(steps, /isPowerPaused/);
});
