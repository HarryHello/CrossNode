import { canonical } from '../../p0-host/src/hash.ts';
import { fail } from '../../contracts/src/index.ts';
import { agentProfileSchema } from '../../agent-host/src/profile.ts';
import type { AgentProfile, AgentProfileRecord } from '../../agent-host/src/profile.ts';
import type { AgentLoadResult } from '../../agent-host/src/agent-loader.ts';
import { sameRefreshIdentity, withoutDshConfigurationPins } from './agent-profiles.ts';
import type { AgentProfiles } from './agent-profiles.ts';

type MetadataLoader = (profile: AgentProfile) => Promise<Pick<AgentLoadResult, 'profile' | 'configuration_ready' | 'issues'>>;

/** Strict DSH refreshes only data pins. Explicit auto-refresh also accepts
 * loader-resolved DSH routes and launcher updates, never a new storage root. */
export async function refreshDshAgentConfiguration(
  profiles: AgentProfiles,
  profileId: string,
  load: MetadataLoader,
): Promise<AgentProfileRecord> {
  const original = profiles.get(profileId);
  const native = original.native_config;
  if (original.archived_at || (native?.kind !== 'dsh' && native?.kind !== 'codex')) return original;
  const auto = native.drift_policy === 'auto_refresh';
  if (!auto && native.kind === 'codex') return original;
  const { revision, created_at: _created, updated_at: _updated, archived_at: _archived, ...before } = original;
  const loaded = await load(before);
  if (!loaded.configuration_ready)
    fail('NATIVE_CONFIG_UNAVAILABLE', 'The current native configuration could not be loaded.');
  const resolved = loaded.profile.native_config;
  if (resolved?.kind !== native.kind ||
      (resolved.kind === 'codex' ? !resolved.config_sha256 : !resolved.provider_sha256 || !resolved.catalog_sha256))
    fail('NATIVE_CONFIG_UNAVAILABLE', 'Missing native configuration fingerprint.');
  const next = agentProfileSchema.parse({
    ...(resolved.kind === 'codex' ? before : loaded.profile),
    native_config: { ...resolved, ...(native.drift_policy ? { drift_policy: native.drift_policy } : {}) },
    id: original.id, name: original.name,
  });
  const compatible = auto
    ? sameRefreshIdentity(before, next)
    : canonical(withoutDshConfigurationPins(next)) === canonical(withoutDshConfigurationPins(before));
  if (!compatible)
    fail('NATIVE_CONFIG_CHANGED', 'The native connection binding changed. Review and reload the Agent configuration.');
  const current = profiles.get(profileId);
  const { revision: currentRevision, created_at: _currentCreated, updated_at: _currentUpdated,
    archived_at: _currentArchived, ...currentConfig } = current;
  if (current.archived_at || (currentRevision !== revision && canonical(currentConfig) !== canonical(next)))
    fail('VERSION_CONFLICT', 'The Agent profile changed while reading native configuration.');
  if (canonical(currentConfig) === canonical(next)) return current;
  return profiles.update(profileId, revision, next);
}
