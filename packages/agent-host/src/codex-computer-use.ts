import type { NativeControls } from './native-controls.ts';
import type { NativeComputerUsePolicy } from './profile.ts';
import type { SwarmRuntimeControls } from './swarm-controls.ts';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const COMPUTER_USE_PLUGIN_PATTERN = /(?:^|[/@_-])computer[-_]?use(?:$|[/@_-])/i;
const COMPUTER_USE_SERVER_NAMES = new Set(['cua_repl', 'node_repl', 'computer_use', 'computer-use']);
const COMPUTER_USE_COMMAND_PATTERN =
  /(?:cua_node[/\\]bin[/\\]node_repl|codex-computer-use(?:\.exe)?|Codex Computer Use\.app|@oai\/sky|@oai\/cua)/i;

/** Normalize execution node identity to local vs remote for Computer Use policy and standby keys. */
export function codexComputerUseExecutionScope(executionNode?: string): 'local' | 'remote' {
  return executionNode === 'local' ? 'local' : 'remote';
}

/**
 * Determine whether native Codex Computer Use must be disabled for this session/turn.
 *
 * Default (`'auto'` / omitted) keeps Codex's own local Computer Use plugins/MCP active
 * in interactive local writable sessions, where per-app approval is gated on demand through
 * `mcpServer/elicitation/request`. Remote/unspecified nodes, read-only/plan turns, unresolved
 * sandboxes, unattended Swarm workers, strict non-native sessions, and explicit profile opt-out
 * always disable it (fail-closed).
 */
export function shouldDisableCodexComputerUse(options: {
  nativeControls?: NativeControls;
  executionNode?: string;
  nativeComputerUse?: NativeComputerUsePolicy;
  swarm?: SwarmRuntimeControls;
  mode?: 'default' | 'plan';
  sandbox?: string;
  /** Spawn-time only: defer sandbox check until `openSession` probes `codex_permissions`. */
  allowUnresolvedCodexPermissions?: boolean;
}): boolean {
  if (!options.nativeControls) return true;
  if (options.nativeComputerUse === 'disabled') return true;
  if (codexComputerUseExecutionScope(options.executionNode) !== 'local') return true;
  if (options.swarm?.unattended === true) return true;
  if (options.mode === 'plan') return true;
  const effectiveSandbox =
    options.sandbox ?? options.nativeControls.sandbox_mode ?? options.nativeControls.permission_mode;
  if (effectiveSandbox === 'read-only' || effectiveSandbox === 'crossnode_read_only') return true;
  if (!effectiveSandbox && !options.allowUnresolvedCodexPermissions) return true;
  return false;
}

export function isCodexComputerUsePlugin(pluginName: string): boolean {
  return COMPUTER_USE_PLUGIN_PATTERN.test(pluginName);
}

export function isCodexComputerUseMcpServer(serverName: string, serverConfig: unknown): boolean {
  const normalizedName = serverName.trim().toLowerCase();
  if (COMPUTER_USE_SERVER_NAMES.has(normalizedName) || COMPUTER_USE_PLUGIN_PATTERN.test(normalizedName)) {
    return true;
  }
  if (!isRecord(serverConfig)) return false;
  if (typeof serverConfig.command === 'string' && COMPUTER_USE_COMMAND_PATTERN.test(serverConfig.command))
    return true;
  if (
    Array.isArray(serverConfig.args) &&
    serverConfig.args.some((arg) => typeof arg === 'string' && COMPUTER_USE_COMMAND_PATTERN.test(arg))
  ) {
    return true;
  }
  const env = isRecord(serverConfig.env) ? serverConfig.env : undefined;
  if (!env) return false;
  for (const key of ['SKY_CUA_SERVICE_PATH', 'NODE_REPL_TRUSTED_SERVICES', 'NODE_REPL_JS_BANNER']) {
    if (typeof env[key] === 'string' && env[key].trim().length > 0) return true;
  }
  return false;
}

export function isCodexComputerUseElicitation(params: unknown): boolean {
  if (!isRecord(params)) return false;
  const meta = isRecord(params._meta) ? params._meta : undefined;
  if (typeof meta?.connector_id === 'string' && COMPUTER_USE_PLUGIN_PATTERN.test(meta.connector_id.trim())) {
    return true;
  }
  if (typeof params.serverName === 'string') {
    const normalizedServer = params.serverName.trim().toLowerCase();
    if (
      COMPUTER_USE_SERVER_NAMES.has(normalizedServer) ||
      COMPUTER_USE_PLUGIN_PATTERN.test(normalizedServer)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Produce Codex `thread/start` config overrides that cleanly disable native Computer Use
 * without touching unrelated user plugins or MCP servers.
 */
export function codexComputerUseConfigOverrides(
  readConfig: unknown,
  disable: boolean,
): Record<string, unknown> {
  if (!disable) return {};
  const overrides: Record<string, unknown> = {
    'features.computer_use': false,
  };
  const config = isRecord(readConfig) ? readConfig : {};
  const plugins = isRecord(config.plugins) ? config.plugins : {};
  for (const name of Object.keys(plugins)) {
    if (isCodexComputerUsePlugin(name)) {
      overrides['plugins.' + name + '.enabled'] = false;
    }
  }
  const mcpServers = isRecord(config.mcp_servers) ? config.mcp_servers : {};
  for (const [name, serverConfig] of Object.entries(mcpServers)) {
    if (isCodexComputerUseMcpServer(name, serverConfig)) {
      overrides['mcp_servers.' + name + '.enabled'] = false;
    }
  }
  return overrides;
}
