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
  assert.match(styles, /animation:\s*none\s*!important/);
  assert.doesNotMatch(styles, /:root\[data-power-state='background'\]\s*\*[\s\S]*animation-play-state:\s*paused/);
  assert.match(styles, /:root\[data-power-paused='true'\]\s*\.live-ghost[\s\S]*:root\[data-power-state='background'\]\s*\.live-ghost[\s\S]*display:\s*none\s*!important/);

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
  assert.match(providerSpinner, /isPowerPaused/);
  assert.match(providerSpinner, /subscribePowerState/);

  const orbital = readText('packages/workbench/src/lib-antigravity-orbital.ts');
  assert.match(orbital, /subscribePowerState/);
  assert.match(orbital, /isPowerPaused/);
  assert.match(orbital, /unsubPower\(\)/);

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

  const libMotion = readText('packages/workbench/src/lib-motion.ts');
  assert.doesNotMatch(libMotion, /requestAnimationFrame/);
  assert.match(libMotion, /getPowerState/);
  assert.match(libMotion, /subscribePowerState/);
  assert.match(libMotion, /window\.setTimeout/);

  const liveRowCss = readText('packages/workbench/src/styles-live-row.css');
  assert.doesNotMatch(liveRowCss, /-webkit-mask/);
  assert.doesNotMatch(liveRowCss, /mask-position/);
  assert.match(liveRowCss, /@keyframes\s+live-breathe/);

  const liveRow = readText('packages/workbench/src/ui-live-row.tsx');
  assert.doesNotMatch(liveRow, /setInterval/);
  assert.match(liveRow, /sharedClock\(1000\)/);
  assert.match(liveRow, /getPowerState/);
  assert.match(liveRow, /usePowerState/);
  assert.match(liveRow, /!calm\s*&&\s*ghost/);
  assert.match(liveRow, /calm\s*\|\|\s*\n?\s*Math\.abs\(before - now\)/);

  const transcriptMotion = readText('packages/workbench/src/lib-transcript-motion.ts');
  assert.match(transcriptMotion, /getPowerState\(\)\s*!==\s*'active'/);

  const streamText = readText('packages/workbench/src/lib-stream-text.ts');
  assert.match(streamText, /usePowerState/);
  assert.match(streamText, /powerState\s*!==\s*"active"/);

  const zcodeDots = readText('packages/workbench/src/ui-zcode-dots.tsx');
  assert.match(zcodeDots, /if\s*\(still\)\s*return;/);

  const dailyAvatar = readText('packages/workbench/src/ui-daily-avatar.tsx');
  assert.match(dailyAvatar, /staticThumbnail/);
  assert.match(dailyAvatar, /size <= 36/);

  const effortGalaxy = readText('packages/workbench/src/ui-effort-galaxy.tsx');
  assert.match(effortGalaxy, /subscribePowerState/);
  assert.match(effortGalaxy, /getPowerState/);
});
