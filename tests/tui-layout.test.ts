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
      import { App } from './ui/App.tsx';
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
      export function render(columns, view, overlay) {
        const state = {
          ...store.getState(), connectionPhase:'connected', projects, overlay, view,
          profiles:[{id:'p',name:'默认成员',provider:'codex',revision:1,model:'core',enabled:true}],
          conversations:[{id:'c',projectId:'demo',agentProfileId:'p',title:'讨论布局测试',isRunning:false,status:'idle'}],
          activeConversationId:view==='launchpad'?null:'c', activeProjectId:'demo', selectedProfileId:'p',
          modelsByProfile:{p:[{id:'core',label:'Core',reasoningEfforts:['high']}]},
          cwdResolution:resolveCwdProjects('/demo',projects),
          activeSwarmId:'s', swarmSnapshot:swarm, swarms:[swarm],
          boardMessages:[{seq:1,body:'检查消息',sender:'worker',kind:'status_update',mentions:[]}]
        };
        return frame(
          <TerminalSizeContext.Provider value={{columns,rows:40}}>
            <App store={{...store,getState:()=>state}} onExit={()=>{}}/>
          </TerminalSizeContext.Provider>, columns);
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
const { nested, render } = mod.exports as {
  nested(width: string, direction: string): Frame;
  render(columns: number, view: string, overlay: string | null): Frame;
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
