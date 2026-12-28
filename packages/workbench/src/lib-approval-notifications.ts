export type NotifyMode = 'never' | 'background' | 'always';

export interface ActionNotification {
  title: string;
  body: string;
  isComputerUse: boolean;
  isApproval: boolean;
}

type DesktopPowerSnapshot = {
  occluded?: boolean;
  minimized?: boolean;
  focused?: boolean;
  visible?: boolean;
};

const COMPUTER_USE_PATTERN = /computer[\s_-]?use/i;

function stringField(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function isWindowBackgroundOrOccluded(): boolean {
  if (typeof document === 'undefined') return false;
  if (document.visibilityState !== 'visible') return true;
  if (typeof document.hasFocus === 'function' && !document.hasFocus()) return true;
  const desktop =
    typeof window !== 'undefined'
      ? (window as Window & { __crossnodeDesktopPowerState?: DesktopPowerSnapshot })
          .__crossnodeDesktopPowerState
      : undefined;
  if (!desktop) return false;
  return (
    desktop.occluded === true ||
    desktop.minimized === true ||
    desktop.visible === false ||
    desktop.focused === false
  );
}

export function shouldSendActionNotification(input: {
  notifyMode: NotifyMode;
  windowHiddenOrUnfocused: boolean;
  isComputerUse: boolean;
  isOtherProject: boolean;
}): boolean {
  if (input.notifyMode === 'never') return false;
  if (input.notifyMode === 'always') return true;
  return input.windowHiddenOrUnfocused || input.isOtherProject || input.isComputerUse;
}

export function classifyActionNotification(
  kind: string,
  payload: unknown,
  translate: (zh: string, en: string) => string,
): ActionNotification | null {
  const record =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {};

  if (kind === 'approval.requested') {
    const tool = stringField(record, 'tool');
    return {
      title: translate('Crossnode · 需要权限审批', 'Crossnode · Approval Required'),
      body: tool
        ? translate(`操作 ${tool} 正在等待你的确认`, `Operation ${tool} is waiting for your approval.`)
        : translate('有新的权限请求正在等待你的确认', 'A new permission request is waiting for your approval.'),
      isComputerUse: false,
      isApproval: true,
    };
  }

  if (kind !== 'question.requested') return null;

  const nativeTool = stringField(record, 'native_tool');
  const serverName = stringField(record, 'server_name');
  const connectorId = stringField(record, 'connector_id');
  const connectorName = stringField(record, 'connector_name');
  const toolName = stringField(record, 'tool_name');
  const title = stringField(record, 'title');
  const subtitle = stringField(record, 'subtitle');
  const message = stringField(record, 'message');
  const approvalKind = stringField(record, 'approval_kind');

  const isComputerUse = [serverName, connectorId, connectorName, toolName, title].some(
    (value) => value !== null && COMPUTER_USE_PATTERN.test(value),
  );

  if (isComputerUse) {
    return {
      title: translate('Crossnode · Computer Use 请求权限', 'Crossnode · Computer Use Approval'),
      body:
        subtitle ??
        message ??
        title ??
        translate('Codex 请求桌面控制权限，请返回确认', 'Codex is requesting desktop control permission.'),
      isComputerUse: true,
      isApproval: true,
    };
  }

  if (nativeTool === 'mcp_elicitation' || approvalKind === 'mcp_tool_call' || serverName) {
    const label = connectorName ?? title ?? serverName;
    return {
      title: translate('Crossnode · 需要授权确认', 'Crossnode · Authorization Required'),
      body:
        subtitle ??
        message ??
        (label
          ? translate(`${label} 正在等待你的授权确认`, `${label} is waiting for your authorization.`)
          : translate('有新的工具授权请求等待确认', 'A new authorization request is waiting for your response.')),
      isComputerUse: false,
      isApproval: true,
    };
  }

  return {
    title: translate('Crossnode · 等待你的回复', 'Crossnode · Input Required'),
    body: translate('Agent 有新的问题等待你确认', 'An agent has a question waiting for your input.'),
    isComputerUse: false,
    isApproval: false,
  };
}
