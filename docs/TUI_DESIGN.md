# CrossNode Full-Screen TUI Design (`packages/tui`)

> Branch: `feat/crossnode-tui` · Base UI engine: [ccch1mneyyy/dsh-TUI](https://github.com/ccch1mneyyy/dsh-TUI) (`v0.21.2`, commit `3c94e1d92ef5f10190d27b93fb4bd2dc6665e811`, **MIT License**).

## 1. Goals & Architectural Boundaries

1. **Single CLI Entrypoint (`crossnode`)**: Running `crossnode` opens the full-screen TUI directly without requiring the desktop app (`Crossnode.app`).
2. **Same Backend, Zero Duplicate Runtime**: `packages/tui` is a pure terminal frontend consuming `packages/client` (`CrossnodeClient` + `WorkbenchWsClient` + `EventMuxClient`) over loopback HTTP + WebSocket. It never imports `packages/coordinator`, `packages/p0-host`, `packages/agent-host`, or vendor CLI SDKs.
3. **Transparent On-Demand Host with Auto-Idle Exit (No Manual Daemon Babysitting)**:
   - If the desktop app or a headless Host is already running, `crossnode` attaches immediately so GUI and TUI stay live-synchronized.
   - If no Host is running, `crossnode` spawns a detached headless Host (`scripts/workbench.ts --headless-daemon`) holding `host.lock`.
   - When the user exits the TUI (`Ctrl+C × 2` or `/exit`):
     - If no turns, Swarms, Squads, or quota auto-continue tasks are active and no clients remain connected, the headless Host exits automatically after a short idle grace period (default `30s`) and releases `host.lock`.
     - If background work is still running, the headless Host stays alive until all active work settles and no clients remain, then exits automatically.
   - If the user later opens Desktop `Crossnode.app` while a headless Host is alive, Desktop can attach cleanly via a Bearer-minted one-time launch code instead of failing on `host.lock`.
4. **MIT License Compliance & Clean Pruning**:
   - Preserve `dsh-TUI` MIT license & `THIRD_PARTY_LICENSES` in `packages/tui/THIRD_PARTY_NOTICES.md`.
   - Keep `src/ink/` + `src/native-ts/yoga-layout/` + selected `src/utils/` + UI components/screens (`PromptEditor`, `StreamingMarkdown`, `SplitDiffView`, `ModelPicker`, `EffortSlider`, `SubagentDashboard`, `SubagentDetailScene`, `SessionSupervisor`, `sidePanel`, `questions`, `approvals`, theme/i18n).
   - Remove all `dsh-adapter/`, `backends/`, `vendor/dsh-std/`, `cordis*`, standalone OAuth/updater/Windows-installer code — zero `@deepseek-ai/*`, `@dsh-std/*`, or `cordis` runtime dependencies.

## 2. M0 Contract: Local Daemon Discovery & Bearer Transport

### 2.1 Discovery File (`<state_dir>/workbench-runtime/daemon-endpoint.json`, mode `0600`)
```json
{
  "version": 1,
  "pid": 12345,
  "mode": "desktop",
  "endpoint": "http://127.0.0.1:43120",
  "token": "<64-hex>",
  "started_at": "2026-12-14T12:00:00.000Z"
}
```
- Written atomically (temp file + rename, `0600`) when `WorkbenchServer.listen()` succeeds; unlinked on shutdown only if owned by the same `(pid, token)`.
- `token` is a dedicated 32-byte random secret strictly separate from the browser `crossnode_owner` session cookie.

### 2.2 Security Rules (`WorkbenchServer` + `WorkbenchWsTransport`)
- Accept `Authorization: Bearer <token>` on `/api/v1/*` and `/api/v1/ws` **only when**:
  1. `req.headers.host === new URL(this.endpoint).host` (loopback only), AND
  2. **`req.headers.origin` is absent** (blocks all browser Fetch/XHR/WebSocket cross-origin replay), AND
  3. constant-time token comparison succeeds.
- `POST /api/v1/tui/launch-code` (Bearer-only, no Origin): mints a one-time `/launch/<code>` URL so Desktop can attach to an existing headless daemon without exposing cookies.
- `GET /api/v1/tui/status` (Bearer-only, no Origin): returns `{ pid, mode, active_clients, active_work, idle_since }` for fast health/liveness checks and `crossnode status`.

### 2.3 Node 24 Client Support (`packages/client`)
- `CrossnodeClient`: optional `bearerToken?: string` option attaches `Authorization: Bearer <token>` and `X-Crossnode-Control: 1` on HTTP requests.
- `WorkbenchWsClient`: accepts Node `ws` via existing `createWebSocket` option with Bearer auth header on upgrade.

## 3. Full-Screen Information Architecture (4-Layer Multi-Agent Monitoring)

1. **Layer 1 — Top Pulse Strip (1 line)**:
   - Single-agent: `project [node] · provider/model·effort · tok/s · ctx%`
   - Swarm/Squad: `⚡ Swarm: N working · M waiting · K failed` + `[Bg X]` cross-session active badge.
2. **Layer 2 — In-Session 4 Views (`1`–`4` or `Tab`)**:
   - `[1] Chat`: Main conversation stream + collapsible right Swarm/context rail (`>=110` cols, `Ctrl+B` toggle) + Interjection Queue strip above composer (`Alt+Enter` queue/steer toggle, `↑` on empty composer to edit last queued item).
   - `[2] Overview & Roster`: Workstreams / Squad Stages + Member Telemetry table (inline sanitized `last_error` for failed members) + direct actions (`Enter` inspector, `c` member lightweight chat, `m` switch model/effort, `x` cancel turn, `K` kill, `L` land plan/execute).
   - `[3] Board`: Live Swarm Board stream (`seq`, kind/sender filter `f`, `Enter` expands `host_attested_evidence`).
   - `[4] Live Inspector`: Split view (member list on left, live tool/diff/output stream on right, `F` follow-active toggle).
3. **Layer 3 — Global Background Supervisor (`Ctrl+G`)**:
   - Cross-project live list of running chats, Swarms/Squads, blocked questions/approvals, and usage-limit auto-continue countdowns; `Enter` jumps directly, `Ctrl+O` returns.
4. **Layer 4 — Overlays**:
   - `Ctrl+K` command/project/session switcher, `Ctrl+D` 7-provider quota & context breakdown, `Ctrl+M` persistent memory search/read/revert, inline question & approval dock above composer.

## 4. Milestones

- **M0**: `daemon-endpoint.ts` + `WorkbenchServer`/`WorkbenchWsTransport` Bearer auth & idle detection + `scripts/workbench.ts --headless-daemon` + `packages/client` Bearer/Node `ws` adapter + `tests/tui-daemon-transport.test.ts`.
- **M1**: Pruned `dsh-TUI` `src/ink/` + core UI imported into `packages/tui` + `crossnode` CLI launcher + live Chat / Launchpad / Project & Session switch / Model & Effort picker / Tool & Diff folding / Interjection queue / Inline questions.
- **M2**: 4-layer Swarm & Squad views (Overview, Roster actions, Board, Live Inspector, Member Chat) + Global Supervisor (`Ctrl+G`) + SSH node status + Dashboard (`Ctrl+D`) + Memory (`Ctrl+M`).
- **M3**: `build-installed-runtime.ts` & macOS `.dmg` integration, Desktop attach-to-running-daemon handoff, CLI symlink installer, narrow-screen & light/dark terminal theme polish.
