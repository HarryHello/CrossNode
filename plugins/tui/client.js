export default function (cn) {
  const { h, React, ui } = cn;
  const { useEffect, useState } = React;

  function useTuiPlugin() {
    const [state, setState] = useState({ loading: true, data: null, error: null, busy: null });
    const load = () => {
      setState((previous) => ({ ...previous, loading: true, error: null }));
      cn.host('status').then(
        (data) => setState((previous) => ({ ...previous, loading: false, data })),
        (error) =>
          setState((previous) => ({
            ...previous,
            loading: false,
            error: error && error.message ? error.message : String(error),
          })),
      );
    };
    useEffect(() => {
      load();
    }, []);
    const run = (method, okText) => {
      setState((previous) => ({ ...previous, busy: method, error: null }));
      cn.host(method).then(
        (data) => {
          setState((previous) => ({ ...previous, busy: null, data }));
          cn.toast(okText, 'ok');
        },
        (error) => {
          const message = error && error.message ? error.message : String(error);
          setState((previous) => ({ ...previous, busy: null, error: message }));
          cn.toast(message, 'bad');
        },
      );
    };
    return {
      ...state,
      reload: load,
      install: () => run('install_path', '已加入环境变量 PATH'),
      remove: () => run('remove_path', '已从环境变量 PATH 移除'),
    };
  }

  function copy(text, label) {
    if (!text) return;
    const promise =
      typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText
        ? navigator.clipboard.writeText(text)
        : Promise.reject(new Error('当前环境不支持剪贴板写入'));
    promise.then(
      () => cn.toast('已复制' + label, 'ok'),
      () => cn.toast('复制失败，请手动选择文本复制', 'bad'),
    );
  }

  function CodeBlock({ label, value }) {
    return h(
      'div',
      { className: 'tui-plugin-command' },
      h(
        'div',
        { className: 'tui-plugin-command-head' },
        h('span', { className: 'tui-plugin-command-label' }, label),
        h(
          ui.Button,
          { small: true, variant: 'quiet', onClick: () => copy(value, label) },
          '复制命令',
        ),
      ),
      h('pre', { className: 'tui-plugin-code' }, value || '（未生成）'),
    );
  }

  function RuntimeFacts({ data }) {
    if (!data) return null;
    const runtime = data.runtime || {};
    const items = [
      ['命令入口路径', data.wrapper_path || '—'],
      ['环境变量 PATH', data.path_configured ? '已配置' : '尚未配置'],
      ['当前位置是否可用', data.path_in_process_env ? '当前终端可直接使用' : '需要新开终端或刷新 PATH'],
      ['随包运行时', runtime.packaged ? '是（已打包运行时）' : '否（开发或源码环境）'],
      ['Host 入口', runtime.workbenchEntry || '由终端工作台自动定位'],
      ['数据目录', runtime.installedData || '默认安装数据目录'],
      ['平台', data.platform || '—'],
      ['运行时定位文件', data.runtime_locator_path || '—'],
    ];
    return h(
      'div',
      { className: 'tui-plugin-grid' },
      items.map(([label, value]) =>
        h(
          'div',
          { key: label, className: 'tui-plugin-fact' },
          h('span', { className: 'tui-plugin-fact-label' }, label),
          h('code', { className: 'tui-plugin-fact-value' }, String(value)),
        ),
      ),
    );
  }

  function StatusNotice({ view }) {
    if (view.error)
      return h(ui.Notice, { tone: 'muted', title: '读取状态失败' }, view.error);
    if (!view.data && view.loading)
      return h(ui.Notice, { tone: 'muted', title: '正在读取终端工作台状态' }, '请稍候…');
    if (!view.data) return null;
    if (view.data.error_message)
      return h(ui.Notice, { tone: 'muted', title: '需要处理' }, view.data.error_message);
    return h(
      ui.Notice,
      { tone: 'muted', title: '终端工作台已就绪' },
      '可在桌面版里管理命令入口，也可以复制下方命令在终端中启动。',
    );
  }

  function PathActions({ view }) {
    return h(
      'div',
      { className: 'tui-plugin-actions' },
      h(
        ui.Button,
        {
          variant: 'primary',
          busy: view.busy === 'install_path',
          disabled: !!view.busy || !view.data || !!view.data.conflict,
          onClick: view.install,
        },
        '加入环境变量 PATH',
      ),
      h(
        ui.Button,
        {
          busy: view.busy === 'remove_path',
          disabled: !!view.busy || !view.data || !view.data.wrapper_exists,
          onClick: view.remove,
        },
        '从 PATH 移除',
      ),
      h(
        ui.Button,
        { variant: 'quiet', disabled: !!view.busy, onClick: view.reload },
        '刷新状态',
      ),
    );
  }

  function TopbarPanel({ close }) {
    const view = useTuiPlugin();
    const data = view.data;
    return h(
      'div',
      { className: 'tui-plugin tui-plugin-compact' },
      h(
        'div',
        { className: 'tui-plugin-head' },
        h('strong', { className: 'tui-plugin-title' }, '终端工作台'),
        h(
          'span',
          { className: 'tui-plugin-badge', 'data-ok': data && data.path_configured ? '1' : undefined },
          data && data.path_configured ? 'PATH 已配置' : 'PATH 未配置',
        ),
      ),
      h(StatusNotice, { view }),
      h(RuntimeFacts, { data }),
      h(PathActions, { view }),
      h(
        'div',
        { className: 'tui-plugin-actions' },
        h(
          ui.Button,
          {
            small: true,
            variant: 'quiet',
            onClick: () => {
              if (close) close();
              cn.openPage('main');
            },
          },
          '打开终端工作台页面',
        ),
      ),
    );
  }

  function Page() {
    const view = useTuiPlugin();
    const commands = (view.data && view.data.manual_commands) || {};
    return h(
      'div',
      { className: 'page tui-plugin-page' },
      h(
        'header',
        { className: 'page-head' },
        h('h1', { className: 'h1' }, '终端工作台'),
        h(
          'p',
          { className: 'muted' },
          '管理 crossnode 命令入口，或在任意终端里直接启动终端工作台。',
        ),
      ),
      h(
        'section',
        { className: 'panel pad stack tui-plugin' },
        h(StatusNotice, { view }),
        h(RuntimeFacts, { data: view.data }),
        h(PathActions, { view }),
        h(
          'div',
          { className: 'tui-plugin-tip' },
          '提示：在插件页启用后，顶栏会出现终端图标，左侧栏会新增「终端工作台」页面。免安装便携包请直接使用包内的 crossnode-tui.cmd。',
        ),
      ),
      h(
        'section',
        { className: 'panel pad stack tui-plugin' },
        h('h2', { className: 'h2' }, '免安装启动命令'),
        h(
          'p',
          { className: 'muted' },
          '复制后粘贴到对应终端即可运行；如需在任意终端直接输入 crossnode，请先点击上方「加入环境变量 PATH」。',
        ),
        h(CodeBlock, { label: 'Windows 命令提示符（CMD）', value: commands.windows_cmd }),
        h(CodeBlock, { label: 'Windows PowerShell', value: commands.windows_powershell }),
        h(CodeBlock, { label: 'macOS / Linux 终端', value: commands.posix }),
      ),
    );
  }

  cn.addPage({ id: 'main', title: '终端工作台', icon: 'terminal', render: Page });
  const addTopbar =
    typeof cn.addTopbar === 'function'
      ? cn.addTopbar.bind(cn)
      : typeof cn.addTitlebarItem === 'function'
        ? cn.addTitlebarItem.bind(cn)
        : null;
  if (addTopbar) {
    addTopbar({
      id: 'main',
      title: '终端工作台',
      icon: 'terminal',
      width: 460,
      render: TopbarPanel,
    });
  }
}
