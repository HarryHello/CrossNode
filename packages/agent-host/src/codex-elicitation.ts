import {
  elicitationApprovalMetaSchema,
  elicitationSchema,
  validateElicitationResponse,
  type Elicitation,
  type ElicitationApprovalMeta,
  type ElicitationApprovalParam,
  type ElicitationPersistScope,
} from '../../contracts/src/elicitation.ts';

const record = (value:unknown):value is Record<string,unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const optional = new Set(['$schema','required','title','description','default','format','minLength','maxLength',
  'minimum','maximum','enumNames','minItems','maxItems']);
function omitNullOptions(value:Record<string,unknown>):Record<string,unknown> {
  return Object.fromEntries(Object.entries(value).filter(([key,item])=>item!==null || !optional.has(key)));
}

function nonEmptyString(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed.slice(0, maxLength) : undefined;
}

function normalizeApprovalMeta(rawMeta: unknown): ElicitationApprovalMeta | undefined {
  if (!record(rawMeta) || rawMeta.codex_approval_kind !== 'mcp_tool_call') return undefined;
  const persistOptions: ElicitationPersistScope[] = [];
  if (Array.isArray(rawMeta.persist)) {
    const limit = Math.min(rawMeta.persist.length, 16);
    for (let i = 0; i < limit; i++) {
      const entry = rawMeta.persist[i];
      if ((entry === 'session' || entry === 'always') && !persistOptions.includes(entry)) {
        persistOptions.push(entry);
        if (persistOptions.length >= 2) break;
      }
    }
  }
  const paramsDisplay: ElicitationApprovalParam[] = [];
  if (Array.isArray(rawMeta.tool_params_display)) {
    const limit = Math.min(rawMeta.tool_params_display.length, 128);
    for (let i = 0; i < limit; i++) {
      if (paramsDisplay.length >= 32) break;
      const item = rawMeta.tool_params_display[i];
      if (!record(item)) continue;
      const name = nonEmptyString(item.name, 128);
      if (!name || typeof item.value !== 'string') continue;
      const displayName = nonEmptyString(item.display_name, 256);
      paramsDisplay.push({
        name,
        ...(displayName ? { display_name: displayName } : {}),
        value: item.value.slice(0, 1024),
      });
    }
  }
  const connectorId = nonEmptyString(rawMeta.connector_id, 128);
  const connectorName = nonEmptyString(rawMeta.connector_name, 256);
  const toolName = nonEmptyString(rawMeta.tool_name, 256);
  const subtitle = nonEmptyString(rawMeta.subtitle, 2048);
  const riskLevel = nonEmptyString(rawMeta.riskLevel ?? rawMeta.risk_level, 64);
  const parsed = elicitationApprovalMetaSchema.safeParse({
    kind: 'mcp_tool_call',
    ...(connectorId ? { connector_id: connectorId } : {}),
    ...(connectorName ? { connector_name: connectorName } : {}),
    ...(toolName ? { tool_name: toolName } : {}),
    ...(subtitle ? { subtitle } : {}),
    ...(riskLevel ? { risk_level: riskLevel } : {}),
    ...(persistOptions.length > 0 ? { persist_options: persistOptions } : {}),
    ...(paramsDisplay.length > 0 ? { params_display: paramsDisplay } : {}),
  });
  return parsed.success ? parsed.data : undefined;
}

/** Rust serializes omitted optional MCP fields as null. Preserve real typed
 * values (including false/0/empty string), property names and choice ordering. */
export function normalizeCodexElicitation(request:Record<string,unknown>):Elicitation {
  const common={server_name:request.serverName,message:request.message};
  if(request.mode==='url') return elicitationSchema.parse({...common,mode:'url',url:request.url,elicitation_id:request.elicitationId});
  if(!['form','openai/form','openaiForm'].includes(String(request.mode)) || !record(request.requestedSchema))
    throw new Error('The native elicitation form is not supported.');
  const approval = normalizeApprovalMeta(request._meta);
  const schema=omitNullOptions(request.requestedSchema);
  if (schema.properties === undefined && approval) schema.properties = {};
  if(record(schema.properties)) schema.properties=Object.fromEntries(Object.entries(schema.properties).map(([name,raw])=>{
    if(!record(raw))return[name,raw];
    const field=omitNullOptions(raw);
    if(record(field.items))field.items=omitNullOptions(field.items);
    return[name,field];
  }));
  return elicitationSchema.parse({
    ...common,
    ...(approval?.connector_name ? { display_name: approval.connector_name } : {}),
    mode:'form',
    requested_schema:schema,
    ...(approval ? { approval } : {}),
  });
}

/** App-server uses content:null for URL/decline/cancel, unlike Claude's omitted content. */
export function codexElicitationResponse(request:Elicitation,value:unknown) {
  const result=validateElicitationResponse(request,value);
  return {
    action:result.action,
    content:result.content??null,
    ...(result.persist ? { _meta: { persist: result.persist } } : {}),
  };
}
