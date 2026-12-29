import React, { useEffect, useState } from 'react';
import { Box, ScrollBox, Text, useInput } from '../ui-engine.js';
import type { TuiActions, TuiState } from '../core/types.js';
import {
  THEME,
  clampIndex,
  fitHeaderPair,
  fitWidth,
  formatClock,
  isModifiedKey,
  visibleRows,
} from './theme.js';

export interface FeatureOverlayProps {
  state: TuiState;
  actions: TuiActions;
  columns: number;
  rows: number;
}

const SIDE_ACTIVE = new Set(['accepted', 'preparing', 'running', 'cancelling']);

export function SideQuestionsOverlay({
  state,
  actions,
  columns,
  rows,
}: FeatureOverlayProps): React.JSX.Element {
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [mode, setMode] = useState<'browse' | 'new' | 'followup'>('browse');
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void actions.refreshSideQuestions?.();
  }, [actions, state.activeConversationId]);

  const panelWidth = Math.max(1, Math.min(columns - 4, 96));
  const innerWidth = Math.max(1, panelWidth - 4);
  const hdr = fitHeaderPair('旁路提问 (/side)', 'Enter 追问 · n 新建 · Esc 关闭', innerWidth);
  const items = state.sideQuestions ?? [];
  const safeIdx = clampIndex(selectedIdx, items.length);
  const selected = items[safeIdx] ?? null;
  const running = selected ? SIDE_ACTIVE.has(selected.status) : false;
  const bodyHeight = Math.max(2, rows - (mode === 'browse' ? 11 : 14));
  const split = innerWidth >= 64;
  const leftWidth = split ? Math.max(18, Math.floor(innerWidth * 0.36)) : innerWidth;
  const rightWidth = split ? Math.max(12, innerWidth - leftWidth - 2) : innerWidth;
  const leftHeight = split ? bodyHeight : Math.max(2, Math.floor(bodyHeight * 0.45));
  const rightHeight = split ? bodyHeight : Math.max(2, bodyHeight - leftHeight - 1);

  useInput(
    (input, key, event) => {
      if (event.isPasted || key.isPasted) {
        if (mode !== 'browse' && input) setDraft((prev) => prev + input.replace(/\r\n?/g, ' '));
        return;
      }
      if (key.escape) {
        if (mode !== 'browse') {
          setMode('browse');
          setDraft('');
        } else {
          actions.setOverlay(null);
        }
        return;
      }
      if (mode !== 'browse') {
        if (key.return) {
          const prompt = draft.trim();
          if (!prompt || busy) return;
          const work =
            mode === 'new'
              ? actions.createSideQuestion?.(prompt)
              : selected
                ? actions.sendSideQuestion?.(selected.id, prompt)
                : undefined;
          if (!work) {
            setMode('browse');
            setDraft('');
            return;
          }
          setBusy(true);
          setMode('browse');
          setDraft('');
          void Promise.resolve(work)
            .catch(() => {})
            .finally(() => setBusy(false));
          return;
        }
        if (key.backspace || key.delete) {
          setDraft((prev) => {
            const chars = Array.from(prev);
            chars.pop();
            return chars.join('');
          });
          return;
        }
        if (isModifiedKey(key)) return;
        if (input) setDraft((prev) => prev + input);
        return;
      }
      if (isModifiedKey(key)) return;
      if (key.upArrow || input === 'k') {
        if (items.length) setSelectedIdx((prev) => (prev - 1 + items.length) % items.length);
        return;
      }
      if (key.downArrow || input === 'j') {
        if (items.length) setSelectedIdx((prev) => (prev + 1) % items.length);
        return;
      }
      if (input === 'n') {
        setMode('new');
        setDraft('');
        return;
      }
      if (input === 'r') {
        void actions.refreshSideQuestions?.();
        return;
      }
      if (!selected) return;
      if (key.return || input === 'f') {
        if (running) {
          actions.showToast('旁路提问正在运行，请先等待或按 c 取消', 'warn');
          return;
        }
        setMode('followup');
        setDraft('');
        return;
      }
      if (input === 'c') {
        void actions.cancelSideQuestion?.(selected.id);
        return;
      }
      if (input === 'd') {
        void actions.deleteSideQuestion?.(selected.id);
        setSelectedIdx(clampIndex(selectedIdx, Math.max(0, items.length - 1)));
      }
    },
    { isActive: true },
  );

  const visibleItems = visibleRows(items, safeIdx, Math.max(1, leftHeight));
  const messageHeight = Math.max(1, rightHeight - 2);

  return (
    <Box
      flexDirection="column"
      flexGrow={1}
      width={columns}
      alignItems="center"
      justifyContent="center"
      paddingX={1}
    >
      <Box
        borderStyle="round"
        borderColor={THEME.border}
        width={panelWidth}
        flexDirection="column"
        paddingX={1}
        gap={1}
      >
        <Box flexDirection="row" justifyContent="space-between" gap={1}>
          <Text bold={true} color={THEME.plum} wrap="truncate-end">
            {hdr.left}
          </Text>
          <Text dim={true} wrap="truncate-end">
            {hdr.right}
          </Text>
        </Box>
        <Box
          flexDirection={split ? 'row' : 'column'}
          gap={split ? 2 : 1}
          height={bodyHeight}
        >
          <Box flexDirection="column" width={split ? leftWidth : undefined} height={leftHeight}>
            {items.length === 0 ? (
              <Text dim={true} wrap="truncate-end">
                {fitWidth(
                  state.sideQuestionsLoading
                    ? '正在读取旁路提问...'
                    : '暂无旁路提问，按 n 新建，或输入 /side <问题> 快速提问。',
                  leftWidth,
                )}
              </Text>
            ) : (
              visibleItems.map(({ item, idx }) => {
                const isSelected = idx === safeIdx;
                return (
                  <Box
                    key={item.id}
                    flexDirection="column"
                    onClick={() => setSelectedIdx(idx)}
                  >
                    <Text
                      bold={isSelected}
                      color={isSelected ? THEME.accent : undefined}
                      wrap="truncate-end"
                    >
                      {fitWidth(
                        `${isSelected ? '▸ ' : '  '}${item.title || '旁路提问'}`,
                        leftWidth,
                      )}
                    </Text>
                    <Text dim={true} wrap="truncate-end">
                      {fitWidth(
                        `   ${item.status}${SIDE_ACTIVE.has(item.status) ? ' · 运行中' : ''}${item.messages.length ? ` · ${item.messages.length} 条` : ''}`,
                        leftWidth,
                      )}
                    </Text>
                  </Box>
                );
              })
            )}
          </Box>
          <Box
            flexDirection="column"
            flexGrow={split ? 1 : 0}
            width={split ? rightWidth : undefined}
            height={rightHeight}
          >
            {selected ? (
              <>
                <Text bold={true} color={THEME.cyan} wrap="truncate-end">
                  {fitWidth(selected.title || '旁路提问', rightWidth)}
                </Text>
                <Text dim={true} wrap="truncate-end">
                  {fitWidth(
                    `状态: ${selected.status}${selected.updatedAt ? ` · ${formatClock(selected.updatedAt)}` : ''}`,
                    rightWidth,
                  )}
                </Text>
                {selected.messages.length === 0 ? (
                  <Text dim={true} wrap="truncate-end">
                    {fitWidth('暂无消息。', rightWidth)}
                  </Text>
                ) : (
                  <ScrollBox
                    flexDirection="column"
                    height={messageHeight}
                  >
                    {selected.messages.map((message) => (
                      <Box key={message.id} flexDirection="column" marginBottom={1}>
                        <Text
                          bold={true}
                          color={message.role === 'user' ? THEME.userText : THEME.emerald}
                        >
                          {message.role === 'user' ? '你' : '助手'}
                        </Text>
                        <Text wrap="wrap">{message.text}</Text>
                      </Box>
                    ))}
                  </ScrollBox>
                )}
              </>
            ) : (
              <Text dim={true} wrap="truncate-end">
                {fitWidth('选择左侧线程查看完整问答。', rightWidth)}
              </Text>
            )}
          </Box>
        </Box>
        {mode !== 'browse' ? (
          <Box paddingX={1}>
            <Text wrap="truncate-end">
              {fitWidth(`${mode === 'new' ? '新旁路提问' : '追问'}: ${draft}▌`, innerWidth)}
            </Text>
          </Box>
        ) : null}
        <Text dim={true} wrap="truncate-end">
          {fitWidth(
            mode !== 'browse'
              ? 'Enter 发送 · Esc 取消'
              : `↑↓ 选择 · Enter 追问 · n 新建 · c 取消 · d 删除 · r 刷新 · ${busy ? '正在发送...' : 'Esc 关闭'}`,
            innerWidth,
          )}
        </Text>
      </Box>
    </Box>
  );
}

export function PluginsOverlay({
  state,
  actions,
  columns,
  rows,
}: FeatureOverlayProps): React.JSX.Element {
  const [tab, setTab] = useState<'installed' | 'market'>('installed');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [inputMode, setInputMode] = useState(false);
  const [sourceDraft, setSourceDraft] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void actions.refreshPlugins?.(true);
  }, [actions]);

  const panelWidth = Math.max(1, Math.min(columns - 4, 96));
  const innerWidth = Math.max(1, panelWidth - 4);
  const hdr = fitHeaderPair('插件与插件市场 (/plugins)', 'Tab 切页 · Enter 启停 · Esc 关闭', innerWidth);
  const installed = state.plugins ?? [];
  const market = state.marketPlugins ?? [];
  const list = tab === 'installed' ? installed : market;
  const safeIdx = clampIndex(selectedIdx, list.length);
  const selectedInstalled = tab === 'installed' ? installed[safeIdx] ?? null : null;
  const selectedMarket = tab === 'market' ? market[safeIdx] ?? null : null;
  const bodyHeight = Math.max(2, rows - (inputMode ? 13 : 11));
  const tabBudget = Math.max(4, Math.floor((innerWidth - 2) / 2));

  const run = (work: Promise<unknown> | undefined) => {
    if (!work) return;
    setBusy(true);
    void Promise.resolve(work)
      .catch(() => {})
      .finally(() => setBusy(false));
  };

  useInput(
    (input, key, event) => {
      if (event.isPasted || key.isPasted) {
        if (inputMode && input) setSourceDraft((prev) => prev + input.replace(/\r\n?/g, ' '));
        return;
      }
      if (key.escape) {
        if (inputMode) {
          setInputMode(false);
          setSourceDraft('');
        } else {
          actions.setOverlay(null);
        }
        return;
      }
      if (inputMode) {
        if (key.return) {
          const source = sourceDraft.trim();
          if (source && !busy) run(actions.installPlugin?.(source));
          setInputMode(false);
          setSourceDraft('');
          return;
        }
        if (key.backspace || key.delete) {
          setSourceDraft((prev) => {
            const chars = Array.from(prev);
            chars.pop();
            return chars.join('');
          });
          return;
        }
        if (isModifiedKey(key)) return;
        if (input) setSourceDraft((prev) => prev + input);
        return;
      }
      if (isModifiedKey(key)) return;
      if (key.tab || key.leftArrow || key.rightArrow) {
        const nextTab = tab === 'installed' ? 'market' : 'installed';
        setTab(nextTab);
        setSelectedIdx(0);
        if (nextTab === 'market' && market.length === 0) void actions.refreshPlugins?.(true);
        return;
      }
      if (key.upArrow || input === 'k') {
        if (list.length) setSelectedIdx((prev) => (prev - 1 + list.length) % list.length);
        return;
      }
      if (key.downArrow || input === 'j') {
        if (list.length) setSelectedIdx((prev) => (prev + 1) % list.length);
        return;
      }
      if (input === 'r') {
        if (selectedInstalled) run(actions.reloadPlugin?.(selectedInstalled.id));
        else void actions.refreshPlugins?.(true);
        return;
      }
      if (input === 'i') {
        if (selectedMarket) {
          if (selectedMarket.installed) {
            actions.showToast('该插件已在已安装列表中', 'info');
            return;
          }
          run(actions.installPlugin?.(selectedMarket.source || selectedMarket.id));
        } else {
          setInputMode(true);
          setSourceDraft('');
        }
        return;
      }
      if (input === 'd') {
        if (selectedInstalled && !busy) run(actions.removePlugin?.(selectedInstalled.id));
        return;
      }
      if (key.return || input === ' ') {
        if (selectedInstalled && !busy) {
          run(actions.setPluginEnabled?.(selectedInstalled.id, !selectedInstalled.enabled));
        } else if (selectedMarket && !selectedMarket.installed && !busy) {
          run(actions.installPlugin?.(selectedMarket.source || selectedMarket.id));
        }
      }
    },
    { isActive: true },
  );

  const visibleList = visibleRows(list, safeIdx, bodyHeight);
  const partial = Math.max(10, innerWidth - 2);

  return (
    <Box
      flexDirection="column"
      flexGrow={1}
      width={columns}
      alignItems="center"
      justifyContent="center"
      paddingX={1}
    >
      <Box
        borderStyle="round"
        borderColor={THEME.border}
        width={panelWidth}
        flexDirection="column"
        paddingX={1}
        gap={1}
      >
        <Box flexDirection="row" justifyContent="space-between" gap={1}>
          <Text bold={true} color={THEME.cyan} wrap="truncate-end">
            {hdr.left}
          </Text>
          <Text dim={true} wrap="truncate-end">
            {hdr.right}
          </Text>
        </Box>
        <Box flexDirection="row" gap={2}>
          <Box
            onClick={() => {
              setTab('installed');
              setSelectedIdx(0);
            }}
          >
            <Text
              bold={tab === 'installed'}
              color={tab === 'installed' ? THEME.accent : THEME.muted}
              wrap="truncate-end"
            >
              {fitWidth(`[已安装 ${installed.length}]`, tabBudget)}
            </Text>
          </Box>
          <Box
            onClick={() => {
              setTab('market');
              setSelectedIdx(0);
              if (market.length === 0) void actions.refreshPlugins?.(true);
            }}
          >
            <Text
              bold={tab === 'market'}
              color={tab === 'market' ? THEME.accent : THEME.muted}
              wrap="truncate-end"
            >
              {fitWidth(`[市场 ${market.length}]`, tabBudget)}
            </Text>
          </Box>
          {state.pluginsLoading ? (
            <Text color={THEME.amber} wrap="truncate-end">
              刷新中...
            </Text>
          ) : null}
        </Box>
        <Box flexDirection="column" height={bodyHeight}>
          {list.length === 0 ? (
            <Text dim={true} wrap="truncate-end">
              {fitWidth(
                state.pluginsLoading
                  ? '正在读取插件数据...'
                  : tab === 'installed'
                    ? '暂无已安装插件，按 i 输入来源安装，或 Tab 查看插件市场。'
                    : '插件市场为空，按 r 刷新。',
                innerWidth,
              )}
            </Text>
          ) : (
            visibleList.map(({ item, idx }) => {
              const selected = idx === safeIdx;
              if (tab === 'installed') {
                const plugin = installed[idx]!;
                const detail = [
                  plugin.name || plugin.id,
                  plugin.version ? `v${plugin.version}` : '',
                  plugin.enabled ? '已启用' : '已停用',
                  plugin.status ?? '',
                  plugin.error ?? '',
                ]
                  .filter(Boolean)
                  .join(' · ');
                return (
                  <Box
                    key={item.id}
                    flexDirection="row"
                    gap={1}
                    onClick={() => setSelectedIdx(idx)}
                  >
                    <Text
                      bold={selected}
                      color={selected ? THEME.accent : plugin.enabled ? THEME.emerald : THEME.muted}
                      wrap="truncate-end"
                    >
                      {fitWidth(
                        `${selected ? '▸ ' : '  '}${plugin.enabled ? '●' : '○'} ${detail}`,
                        innerWidth,
                      )}
                    </Text>
                  </Box>
                );
              }
              const plugin = market[idx]!;
              const detail = [
                plugin.name || plugin.id,
                plugin.version ? `v${plugin.version}` : '',
                plugin.installed ? '已安装' : '未安装',
                plugin.description ?? '',
              ]
                .filter(Boolean)
                .join(' · ');
              return (
                <Box
                  key={item.id}
                  flexDirection="row"
                  gap={1}
                  onClick={() => setSelectedIdx(idx)}
                >
                  <Text
                    bold={selected}
                    color={selected ? THEME.accent : plugin.installed ? THEME.emerald : THEME.muted}
                    wrap="truncate-end"
                  >
                    {fitWidth(
                      `${selected ? '▸ ' : '  '}${plugin.installed ? '✓' : '＋'} ${detail}`,
                      innerWidth,
                    )}
                  </Text>
                </Box>
              );
            })
          )}
        </Box>
        {selectedInstalled ? (
          <Text dim={true} wrap="truncate-end">
            {fitWidth(
              `来源: ${selectedInstalled.source ?? '—'}${selectedInstalled.description ? ` · ${selectedInstalled.description}` : ''}`,
              partial,
            )}
          </Text>
        ) : selectedMarket ? (
          <Text dim={true} wrap="truncate-end">
            {fitWidth(`来源: ${selectedMarket.source ?? selectedMarket.id}`, partial)}
          </Text>
        ) : null}
        {inputMode ? (
          <Box paddingX={1}>
            <Text wrap="truncate-end">
              {fitWidth(`安装来源: ${sourceDraft}▌`, innerWidth)}
            </Text>
          </Box>
        ) : null}
        <Text dim={true} wrap="truncate-end">
          {fitWidth(
            inputMode
              ? 'Enter 安装 · Esc 取消'
              : `Enter/空格 启停 · r 重载 · i 安装 · d 移除 · Tab 切页 · Esc 关闭${busy ? ' · 处理中...' : ''}`,
            innerWidth,
          )}
        </Text>
      </Box>
    </Box>
  );
}

export function ArchiveOverlay({
  state,
  actions,
  columns,
  rows,
}: FeatureOverlayProps): React.JSX.Element {
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [confirmClear, setConfirmClear] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void actions.refreshArchivedConversations?.();
  }, [actions]);

  const panelWidth = Math.max(1, Math.min(columns - 4, 96));
  const innerWidth = Math.max(1, panelWidth - 4);
  const hdr = fitHeaderPair('已归档会话 (/archive)', 'Enter 恢复 · c 清空 · Esc 关闭', innerWidth);
  const items = state.archivedConversations ?? [];
  const safeIdx = clampIndex(selectedIdx, items.length);
  const selected = items[safeIdx] ?? null;
  const bodyHeight = Math.max(2, rows - (confirmClear ? 14 : 11));

  useInput(
    (input, key, event) => {
      if (event.isPasted || key.isPasted) return;
      if (key.escape) {
        if (confirmClear) setConfirmClear(false);
        else actions.setOverlay(null);
        return;
      }
      if (confirmClear) {
        if (input === 'y' || input === 'Y' || key.return) {
          setConfirmClear(false);
          setBusy(true);
          void Promise.resolve(actions.clearArchivedConversations?.())
            .then(() => actions.showToast('已清空归档', 'success'))
            .catch(() => {})
            .finally(() => setBusy(false));
        } else if (input === 'n' || input === 'N') {
          setConfirmClear(false);
        }
        return;
      }
      if (isModifiedKey(key)) return;
      if (key.upArrow || input === 'k') {
        if (items.length) setSelectedIdx((prev) => (prev - 1 + items.length) % items.length);
        return;
      }
      if (key.downArrow || input === 'j') {
        if (items.length) setSelectedIdx((prev) => (prev + 1) % items.length);
        return;
      }
      if (input === 'r') {
        void actions.refreshArchivedConversations?.();
        return;
      }
      if (input === 'c' && items.length > 0 && !busy) {
        setConfirmClear(true);
        return;
      }
      if (key.return && selected && !busy) {
        const target = selected.id;
        setBusy(true);
        void Promise.resolve(actions.restoreConversation?.(target))
          .then(() => actions.showToast(`已恢复「${selected.title || target}」`, 'success'))
          .catch(() => {})
          .finally(() => {
            setBusy(false);
            setSelectedIdx((prev) => clampIndex(prev, Math.max(0, items.length - 1)));
          });
      }
    },
    { isActive: true },
  );

  const visibleItems = visibleRows(items, safeIdx, bodyHeight);

  return (
    <Box
      flexDirection="column"
      flexGrow={1}
      width={columns}
      alignItems="center"
      justifyContent="center"
      paddingX={1}
    >
      <Box
        borderStyle="round"
        borderColor={THEME.border}
        width={panelWidth}
        flexDirection="column"
        paddingX={1}
        gap={1}
      >
        <Box flexDirection="row" justifyContent="space-between" gap={1}>
          <Text bold={true} color={THEME.amber} wrap="truncate-end">
            {hdr.left}
          </Text>
          <Text dim={true} wrap="truncate-end">
            {hdr.right}
          </Text>
        </Box>
        {confirmClear ? (
          <Text color={THEME.coral} wrap="truncate-end">
            {fitWidth(
              `确认永久清空全部 ${items.length} 个已归档会话？不可恢复 · y/Enter 确认 · n/Esc 取消`,
              innerWidth,
            )}
          </Text>
        ) : null}
        <Box flexDirection="column" height={bodyHeight}>
          {items.length === 0 ? (
            <Text dim={true} wrap="truncate-end">
              {fitWidth(
                state.archiveLoading
                  ? '正在读取已归档会话...'
                  : '暂无已归档会话，可在会话选择器中按 Ctrl+A 归档当前会话。',
                innerWidth,
              )}
            </Text>
          ) : (
            visibleItems.map(({ item, idx }) => {
              const isSelected = idx === safeIdx;
              return (
                <Box
                  key={item.id}
                  flexDirection="row"
                  gap={1}
                  onClick={() => setSelectedIdx(idx)}
                >
                  <Text
                    bold={isSelected}
                    color={isSelected ? THEME.accent : undefined}
                    wrap="truncate-end"
                  >
                    {fitWidth(
                      `${isSelected ? '▸ ' : '  '}○ ${item.title || item.id} · ${item.provider ?? item.agentProfileId}${item.model ? `/${item.model}` : ''} · ${formatClock(item.updatedAt)}`,
                      innerWidth,
                    )}
                  </Text>
                </Box>
              );
            })
          )}
        </Box>
        <Text dim={true} wrap="truncate-end">
          {fitWidth(
            `↑↓ 选择 · Enter 恢复 · c 清空归档 · r 刷新 · Esc 关闭${items.length ? ` · 共 ${items.length} 个` : ''}${busy ? ' · 处理中...' : ''}`,
            innerWidth,
          )}
        </Text>
      </Box>
    </Box>
  );
}
