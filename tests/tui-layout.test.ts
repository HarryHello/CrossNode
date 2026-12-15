import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { compileFunction } from 'node:vm';
import { build } from 'esbuild';

// Bundle TSX and the same React instance used by Ink without loading a TTY.
const bundle = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('../packages/tui/src/', import.meta.url)),
    loader: 'tsx',
    contents: `
      import { renderToScreen } from './ink/render-to-screen.ts';
      import { cellAt } from './ink/screen.ts';
      import { Box, Text } from './ui-engine.ts';
      import { LaunchpadView } from './ui/LaunchpadView.tsx';
      import { PromptBox } from './ui/PromptBox.tsx';
      import StdinContext from './ink/components/StdinContext.js';
      import { EventEmitter } from './ink/events/emitter.js';
      import { InputEvent } from './ink/events/input-event.ts';
      import { LegacyRoot } from 'react-reconciler/constants.js';
      import { createNode } from './ink/dom.ts';
      import { FocusManager } from './ink/focus.ts';
      import Output from './ink/output.ts';
      import reconciler from './ink/reconciler.ts';
      import renderNodeToOutput, { resetLayoutShifted } from './ink/render-node-to-output.ts';
      import { CharPool, HyperlinkPool, StylePool, createScreen } from './ink/screen.ts';
      export { visibleRows } from './ui/theme.ts';
      const commands = Array.from({length: 20}, (_, i) => ({cmd:'/cmd'+i,desc:'指令',run:()=>{}}));
      const emitter = new EventEmitter();
      const stdinValue = {
        stdin: process.stdin, setRawMode(){}, isRawModeSupported: false,
        internal_exitOnCtrlC: true, internal_eventEmitter: emitter, internal_querier: null,
      };
      function press(name, sequence, presses=1) {
        for (let i = 0; i < presses; i++) emitter.emit('input', new InputEvent({
          kind: 'key', fn: false, name, ctrl: false, meta: false, shift: false,
          option: false, super: false, sequence: sequence ?? '', raw: sequence ?? '', isPasted: false,
        }));
      }
      export function editor(value, columns, maxRows) {
        return frame(<PromptBox value={value} isActive commands={commands} popupPosition="above"
          onChange={()=>{}} onSubmit={()=>{}} width={columns} maxRows={maxRows}/>, columns);
      }
      function createStage() {
        const root = createNode('ink-root');
        root.focusManager = new FocusManager(() => false);
        const stylePool = new StylePool();
        const charPool = new CharPool();
        const hyperlinkPool = new HyperlinkPool();
        const container = reconciler.createContainer(root, LegacyRoot, null, false, null, 'tui-layout-stage',
          () => {}, () => {}, () => {}, () => {});
        let output;
        return {
          paint(element, columns) {
            reconciler.updateContainerSync(element, container, null, () => {});
            reconciler.flushSyncWork();
            reconciler.flushPassiveEffects?.();
            root.yogaNode?.setWidth(columns);
            root.yogaNode?.calculateLayout(columns);
            const height = Math.ceil(root.yogaNode?.getComputedHeight() ?? 0);
            const screen = createScreen(columns, Math.max(1, height), stylePool, charPool, hyperlinkPool);
            if (!output) output = new Output({ width: columns, height, stylePool, screen });
            else output.reset(columns, height, screen);
            resetLayoutShifted();
            renderNodeToOutput(root, output, { prevScreen: undefined });
            const rendered = output.get();
            return Array.from({length: height}, (_, y) =>
              Array.from({length: columns}, (_, x) => cellAt(rendered, x, y).char));
          },
          unmount() {
            reconciler.updateContainerSync(null, container, null, () => {});
            reconciler.flushSyncWork();
            reconciler.flushPassiveEffects?.();
          },
        };
      }
      export function promptCursor(value, columns, maxRows, ups) {
        const stage = createStage();
        const element = <StdinContext.Provider value={stdinValue}>
          <PromptBox value={value} isActive commands={commands} popupPosition="above"
            onChange={()=>{}} onSubmit={()=>{}} width={columns} maxRows={maxRows}/>
        </StdinContext.Provider>;
        let rendered = stage.paint(element, columns);
        for (let i = 0; i < ups; i++) {
          press('up', '\\x1b[A', 1);
          rendered = stage.paint(element, columns);
        }
        stage.unmount();
        return rendered;
      }
      import { App } from './ui/App.tsx';
      import { ChatView } from './ui/ChatView.tsx';
      import { TerminalSizeContext } from './ink/components/TerminalSizeContext.js';
      import { createTuiStore, resolveCwdProjects } from './core/store.ts';

      function frame(element, columns) {
        const { screen, height } = renderToScreen(element, columns);
        return Array.from({length: height}, (_, y) =>
          Array.from({length: columns}, (_, x) => cellAt(screen, x, y).char));
      }

      export function nested(width, direction) {
        return frame(
          <Box width={88} height={12} borderStyle="round" paddingX={1} paddingY={1} flexDirection={direction}>
            <Box width={width} height="100%" flexShrink={0} borderStyle="single" justifyContent="space-between">
              <Text>项目管理</Text><Text>Esc 关闭</Text>
            </Box>
          </Box>, 100);
      }

      const store = createTuiStore({cwd:'/demo'});
      const projects = [{id:'demo', name:'CrossNode', root:'/demo', nodeId:'local'}];
      const swarm = {id:'s', title:'协作', status:'active', goal:'检查布局',
        members:[{name:'worker', role:'worker', provider:'codex', state:'working'}],
        workstreams:[], decisions:[], recentMessages:[], landings:[]};
      function makeState(view, overlay, extra={}) {
        return {
          ...store.getState(), connectionPhase:'connected', projects, overlay, view,
          profiles:[{id:'p',name:'默认成员',provider:'codex',revision:1,model:'core',enabled:true}],
          conversations:[{id:'c',projectId:'demo',agentProfileId:'p',title:'讨论布局测试',isRunning:false,status:'idle'}],
          activeConversationId:view==='launchpad'?null:'c', activeProjectId:'demo', selectedProfileId:'p',
          modelsByProfile:{p:[{id:'core',label:'Core',reasoningEfforts:['high']}]},
          cwdResolution:resolveCwdProjects('/demo',projects),
          activeSwarmId:'s', swarmSnapshot:swarm, swarms:[swarm],
          boardMessages:[{seq:1,body:'检查消息',sender:'worker',kind:'status_update',mentions:[]}], ...extra
        };
      }
      export function render(columns, view, overlay, rows=40, extra={}) {
        const state = makeState(view, overlay, extra);
        if (view === 'homeCommands') {
          return frame(<Box width={columns} height={rows} flexDirection="column">
            <LaunchpadView state={state} actions={store.actions} commands={commands} draft="/"
              columns={columns} rows={rows} isActive setDraft={()=>{}} onRequestNewSession={()=>{}}/>
          </Box>, columns);
        }
        return frame(
          <StdinContext.Provider value={stdinValue}>
            <TerminalSizeContext.Provider value={{columns,rows}}>
              <App store={{...store,getState:()=>state}} onExit={()=>{}}/>
            </TerminalSizeContext.Provider>
          </StdinContext.Provider>, columns);
      }
      export function launchpad(draft, columns, rows) {
        const state = makeState('launchpad', null);
        return frame(<Box width={columns} height={rows} flexDirection="column">
          <LaunchpadView state={state} actions={store.actions} commands={commands} draft={draft}
            columns={columns} rows={rows} isActive setDraft={()=>{}} onRequestNewSession={()=>{}}/>
        </Box>, columns);
      }
      export function questionCarousel(columns, rows, extra, downs) {
        const stage = createStage();
        const state = makeState('chat', null, extra);
        const element = <StdinContext.Provider value={stdinValue}>
          <Box width={columns} height={rows} flexDirection="column">
            <TerminalSizeContext.Provider value={{columns,rows}}>
              <ChatView state={state} actions={store.actions} commands={commands} draft="" setDraft={()=>{}}
                editingInterjectionId={null} setEditingInterjectionId={()=>{}} columns={columns} rows={rows}
                isActive onRequestNewSession={()=>{}}/>
            </TerminalSizeContext.Provider>
          </Box>
        </StdinContext.Provider>;
        stage.paint(element, columns);
        press('down', '\\x1b[B', downs);
        const rendered = stage.paint(element, columns);
        stage.unmount();
        return rendered;
      }
    `,
  },
  format: 'cjs',
  platform: 'node',
  write: false,
  bundle: true,
  jsx: 'automatic',
  external: ['ws'],
  define: {
    'import.meta.url': JSON.stringify(import.meta.url),
    'import.meta.dirname': JSON.stringify(import.meta.dirname),
    'process.env.NODE_ENV': '"production"',
  },
});
const mod = { exports: {} };
compileFunction(bundle.outputFiles[0].text, ['require', 'module', 'exports'])(
  createRequire(import.meta.url),
  mod,
  mod.exports,
);
type Frame = string[][];
const { nested, render, editor, promptCursor, launchpad, questionCarousel, visibleRows } = mod.exports as {
  nested(width: string, direction: string): Frame;
  render(columns: number, view: string, overlay: string | null, rows?: number, extra?: object): Frame;
  editor(value: string, columns: number, maxRows: number): Frame;
  promptCursor(value: string, columns: number, maxRows: number, ups: number): Frame;
  launchpad(draft: string, columns: number, rows: number): Frame;
  questionCarousel(columns: number, rows: number, extra: object, downs: number): Frame;
  visibleRows(items: string[], selected: number, limit: number): { item: string; idx: number }[];
};

// Keep the spacer cell after wide glyphs so indexes are terminal columns.
function checkBorders(frame: Frame) {
  const open: number[][] = [];
  let count = 0;
  for (const cells of frame) {
    const row = cells.join('');
    const edges = cells.flatMap((cell, x) => (['╭', '╮', '│', '╰', '╯'].includes(cell) ? [x] : []));
    if (!edges.length && !open.length) continue;
    const outer = open.length ? open.flat() : edges;
    assert.equal(
      cells
        .slice(0, Math.min(...outer))
        .join('')
        .trim(),
      '',
      row,
    );
    assert.equal(
      cells
        .slice(Math.max(...outer) + 1)
        .join('')
        .trim(),
      '',
      row,
    );
    for (const [left, right] of open) {
      assert.ok(['││', '╰╯'].includes(cells[left] + cells[right]), row);
    }
    for (const x of edges) {
      if (cells[x] === '╭') {
        const right = cells.indexOf('╮', x + 1);
        assert.ok(right > x, row);
        open.push([x, right]);
        count++;
      }
    }
    for (let i = open.length - 1; i >= 0; i--) {
      if (cells[open[i][0]] === '╰') open.splice(i, 1);
    }
  }
  assert.ok(count > 0);
  assert.deepEqual(open, []);
}

test('Yoga resolves flow percentages against the content box on both axes', () => {
  for (const direction of ['row', 'column']) {
    for (const [width, right] of [
      ['100%', 85],
      ['50%', 43],
    ] as const) {
      const frame = nested(width, direction);
      assert.equal(frame[2][2], '┌');
      assert.equal(frame[2][right], '┐');
      assert.equal(frame[9][right], '┘');
      assert.equal(frame[3].slice(right - 8, right).join(''), 'Esc 关闭');
      checkBorders(frame);
    }
  }
});

const overlays = {
  project_manager: '项目管理',
  agents_manager: '成员管理',
  new_session: '新建会话',
  command_palette: '命令与会话切换',
  session_picker: '[会话',
  background_supervisor: '全局后台任务监管',
  quota_dashboard: '各厂商额度',
  memory_history: '记忆与历史',
  model_picker: '切换模型',
  node_picker: '执行节点',
  help: '快捷键与命令',
};
for (const columns of [80, 100, 124]) {
  for (const [overlay, title] of Object.entries(overlays)) {
    test(`${overlay} header and borders at ${columns} columns`, () => {
      const frame = render(columns, 'chat', overlay);
      checkBorders(frame);
      const header =
        frame
          .find((row) => row.includes('│'))
          ?.join('')
          .trim() ?? '';
      assert.ok(header.includes(title), header);
      const hint =
        overlay === 'new_session' ? 'Esc 取消' : overlay === 'help' ? 'Esc / ? / q 关闭' : 'Esc 关闭';
      if (overlay === 'session_picker') assert.match(header, /Ctrl\+R 注册(当前目录)? │$/);
      else assert.ok(header.endsWith(hint + ' │'), header);
    });
  }
  for (const [view, marker] of Object.entries({
    chat: '说点什么',
    launchpad: '说点什么',
    swarm_overview: '检查布局',
    swarm_board: '检查消息',
    swarm_inspector: 'worker',
  })) {
    test(`${view} borders at ${columns} columns`, () => {
      const frame = render(columns, view, null);
      checkBorders(frame);
      assert.ok(
        frame.some((row) => row.join('').includes(marker)),
        marker,
      );
    });
  }
}

const linesOf = (frame: Frame) => frame.map(row => row.join('')).join('\n');

test('long chats keep the newest message, composer, footer and notification visible', () => {
  const messages = Array.from({ length: 200 }, (_, i) => ({
    id: String(i), role: 'assistant', text: '中文测试 message ' + i,
  }));
  for (const [columns, rows] of [[48, 16], [80, 24], [124, 40], [210, 58]]) {
    const frame = render(columns, 'chat', null, rows, { messages, connectionError: 'offline' });
    assert.equal(frame.length, rows);
    checkBorders(frame);
    assert.match(linesOf(frame), /message 199[\s\S]*说点什么[\s\S]*Ctrl\+S[\s\S]*offline/);
  }
});

test('soft wraps and multiline drafts keep the caret inside five visible lines', () => {
  for (const value of ['中文输入'.repeat(160), 'draft\n'.repeat(50)]) {
    const frame = editor(value + 'END', 48, 12);
    checkBorders(frame);
    assert.equal(frame.length, 7);
    assert.match(linesOf(frame), /END▌/);
  }
});

test('command suggestions share the available height with the input', () => {
  for (const height of [4, 7, 10, 20]) {
    const frame = editor('/', 48, height);
    checkBorders(frame);
    assert.ok(frame.length <= height);
    assert.match(linesOf(frame), /❯ \/▌/);
    if (height >= 6) assert.match(linesOf(frame), /cmd0/);
  }
});

test('compact launchpad and manager borders fit a 48x16 terminal', () => {
  const home = render(48, 'launchpad', null, 16);
  checkBorders(home);
  assert.match(linesOf(home), /说点什么/);
  for (const overlay of ['project_manager', 'agents_manager', 'new_session']) {
    checkBorders(render(48, 'chat', overlay, 16));
  }
});

test('windowed rows keep absolute click indexes and the last selection', () => {
  const items = ['one', 'two', 'three', 'four'];
  assert.deepEqual(visibleRows(items, 3, 2), [{ item: 'three', idx: 2 }, { item: 'four', idx: 3 }]);
  assert.equal(visibleRows(items, 0, 2)[0].item, 'one');
});

test('home command menu leaves space for quick links and a separate footer', () => {
  for (const [columns, rows] of [[48, 16], [80, 24], [100, 40]]) {
    const frame = render(columns, 'homeCommands', null, rows);
    checkBorders(frame);
    assert.match(linesOf(frame), /cmd0[\s\S]*新建会话[\s\S]*crossnode v/);
    const footer = frame.slice(-2).map(row => row.join('')).join('\n');
    assert.match(footer, /\/demo/);
    assert.doesNotMatch(footer, /Tips|直接输入/);
  }
});

test('narrow 30-column overlays stay inside their borders', () => {
  for (const overlay of Object.keys(overlays)) {
    const frame = render(30, 'chat', overlay, 40);
    assert.equal(frame.length, 40, overlay);
    checkBorders(frame);
  }
});

test('launchpad hero at 36 rows keeps a 4-line draft and footer visible', () => {
  const frame = launchpad('x'.repeat(217) + 'END', 80, 36);
  assert.equal(frame.length, 36);
  checkBorders(frame);
  const text = linesOf(frame);
  assert.match(text, /END▌/);
  const footer = frame.slice(-2).map(row => row.join('')).join('\n');
  assert.match(footer, /\/demo/);
  assert.match(footer, /crossnode v/);
});

test('prompt caret window follows a mid-text cursor across CJK newlines', () => {
  const value = Array.from({ length: 9 }, (_, i) => `第${i + 1}行中文`).join('\n');
  const frame = promptCursor(value, 24, 12, 2);
  assert.equal(frame.length, 7);
  checkBorders(frame);
  const text = linesOf(frame);
  assert.match(text, /第7行中文▌/);
  assert.match(text, /第3行中文[\s\S]*第7行中文▌/);
  assert.doesNotMatch(text, /第1行中文|第2行中文|第8行中文|第9行中文/);
});

test('compact question dock windows long option lists at 48x16', () => {
  const options = Array.from({ length: 12 }, (_, i) => ({
    label: `choice-${String(i + 1).padStart(2, '0')}`,
    description: `detail ${i + 1}`,
  }));
  const pendingQuestions = [{
    id: 'q1',
    projectId: 'demo',
    title: '选择方案',
    items: [{ id: 'item1', question: '请选择一项', options, allowCustom: true }],
  }];
  let frame = questionCarousel(48, 16, { pendingQuestions }, 0);
  assert.equal(frame.length, 16);
  checkBorders(frame);
  let text = linesOf(frame);
  assert.match(text, /choice-01[\s\S]*choice-05[\s\S]*说点什么[\s\S]*Ctrl\+S/);
  assert.doesNotMatch(text, /choice-06/);
  frame = questionCarousel(48, 16, { pendingQuestions }, 6);
  assert.equal(frame.length, 16);
  checkBorders(frame);
  text = linesOf(frame);
  assert.match(text, /choice-03[\s\S]*choice-07/);
  assert.match(text, /▸ \[7\] choice-07/);
  assert.doesNotMatch(text, /choice-01|choice-02|choice-08/);
  assert.match(text, /说点什么[\s\S]*Ctrl\+S/);
});
