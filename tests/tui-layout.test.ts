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
      import { useState } from 'react';
      import chalk from 'chalk';
      chalk.level = 3;
      import { LaunchpadView } from './ui/LaunchpadView.tsx';
      import { AttachmentDraft } from './ui/AttachmentDraft.ts';
      import { PromptBox } from './ui/PromptBox.tsx';
      import StdinContext from './ink/components/StdinContext.js';
      import CursorDeclarationContext from './ink/components/CursorDeclarationContext.js';
      import { nodeCache } from './ink/node-cache.ts';
      import { DragEvent } from './ink/events/drag-event.ts';
      import { dispatchClick, dispatchDragEvent, findDragTarget } from './ink/hit-test.ts';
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
      function pressCtrl(name) {
        emitter.emit('input', new InputEvent({
          kind: 'key', fn: false, name, ctrl: true, meta: false, shift: false,
          option: false, super: false, sequence: '', raw: '', isPasted: false,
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
        let lastScreen;
        const stage = {
          root,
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
            lastScreen = rendered;
            return Array.from({length: height}, (_, y) =>
              Array.from({length: columns}, (_, x) => cellAt(rendered, x, y).char));
          },
          styleAt(x, y) {
            if (!lastScreen) return '';
            const cell = cellAt(lastScreen, x, y);
            return cell ? stylePool.get(cell.styleId).map(code => code.code).join('') : '';
          },
          mouse(x,y,to){
            if(to===undefined)return dispatchClick(root,x,y,false,0);
            const node=findDragTarget(root,x,y);
            if(!node)throw Error('no drag target');
            dispatchDragEvent(node,new DragEvent('dragstart',to,y,x,y));
            dispatchDragEvent(node,new DragEvent('dragend',to,y,x,y));
          },
          clickText(text) {
            const nodeText = node => node.nodeName === '#text'
              ? (node.nodeValue ?? '')
              : (node.childNodes ?? []).map(nodeText).join('');
            let hit = null;
            const visit = node => {
              if (hit) return;
              const rect = nodeCache.get(node);
              if (rect && typeof node._eventHandlers?.onClick === 'function' && nodeText(node).includes(text)) {
                hit = { node, rect };
                return;
              }
              for (const child of node.childNodes ?? []) visit(child);
            };
            visit(root);
            if (!hit) return false;
            const x = hit.rect.x + Math.floor(Math.max(0, hit.rect.width - 1) / 2);
            const y = hit.rect.y + Math.floor(Math.max(0, hit.rect.height - 1) / 2);
            return dispatchClick(root, x, y, false, 0);
          },
          unmount() {
            reconciler.updateContainerSync(null, container, null, () => {});
            reconciler.flushSyncWork();
            reconciler.flushPassiveEffects?.();
          },
        };
        return stage;
      }
      export function promptCursorReport(value, columns, maxRows, keys = [], active = true, declareCursor) {
        let declaration = null;
        const setDeclaration = (decl, clearIfNode) => {
          if (decl === null && clearIfNode !== undefined && declaration?.node !== clearIfNode) return;
          declaration = decl;
        };
        const stage = createStage();
        const element = <StdinContext.Provider value={stdinValue}>
          <CursorDeclarationContext.Provider value={setDeclaration}>
            <PromptBox value={value} isActive={active} declareCursor={declareCursor} commands={commands} popupPosition="above"
              onChange={()=>{}} onSubmit={()=>{}} width={columns} maxRows={maxRows}/>
          </CursorDeclarationContext.Provider>
        </StdinContext.Provider>;
        let rendered = stage.paint(element, columns);
        const keyMap = { up: ['up', '\\x1b[A'], down: ['down', '\\x1b[B'], left: ['left', '\\x1b[D'], right: ['right', '\\x1b[C'] };
        for (const entry of keys) {
          const mapped = keyMap[entry];
          if (mapped) press(mapped[0], mapped[1], 1);
          rendered = stage.paint(element, columns);
        }
        const rect = declaration ? nodeCache.get(declaration.node) : null;
        const report = declaration && rect ? {
          relativeX: declaration.relativeX,
          relativeY: declaration.relativeY,
          visible: declaration.visible,
          absoluteX: rect.x + declaration.relativeX,
          absoluteY: rect.y + declaration.relativeY,
          rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        } : null;
        stage.unmount();
        return { frame: rendered, declaration: report };
      }
      export function overlayCursorReport(overlay, columns, rows) {
        let declaration = null;
        const setDeclaration = (decl, clearIfNode) => {
          if (decl === null && clearIfNode !== undefined && declaration?.node !== clearIfNode) return;
          declaration = decl;
        };
        const stage = createStage();
        const state = makeState('chat', overlay);
        const element = <StdinContext.Provider value={stdinValue}>
          <CursorDeclarationContext.Provider value={setDeclaration}>
            <Box width={columns} height={rows} flexDirection="column">
              <Overlays state={state} actions={{...store.actions, loadProfileModels: async () => {}}}
                commands={commands} columns={columns} rows={rows} modelPickerTargetMember={null} stagedPrompt={null}
                onCancelNewSession={()=>{}} onNewSessionSubmitted={()=>{}} onOpenNewSession={()=>{}}
                onOpenAgentsFromNewSession={()=>{}} onCloseAgentsManager={()=>{}}/>
            </Box>
          </CursorDeclarationContext.Provider>
        </StdinContext.Provider>;
        const frame = stage.paint(element, columns);
        const rect = declaration ? nodeCache.get(declaration.node) : null;
        const report = declaration && rect ? {
          relativeX: declaration.relativeX,
          relativeY: declaration.relativeY,
          visible: declaration.visible,
          absoluteX: rect.x + declaration.relativeX,
          absoluteY: rect.y + declaration.relativeY,
        } : null;
        stage.unmount();
        return { frame, declaration: report };
      }
      export function chatWithKeys(columns, rows, extra, keys = []) {
        const stage = createStage();
        const state = makeState('chat', null, extra);
        const element = <StdinContext.Provider value={stdinValue}>
          <Box width={columns} height={rows} flexDirection="column">
            <TerminalSizeContext.Provider value={{columns,rows}}>
              <ChatView state={state} actions={store.actions} commands={commands} draft="" setDraft={()=>{}}
                editingInterjectionId={null} setEditingInterjectionId={()=>{}} columns={columns} rows={rows}
                isActive onRequestNewSession={()=>{}} onOpenModelPicker={()=>{}}/>
            </TerminalSizeContext.Provider>
          </Box>
        </StdinContext.Provider>;
        const before = stage.paint(element, columns);
        for (const key of keys) {
          if (key === 'ctrl+t') pressCtrl('t');
          else if (key === 'ctrl+p') pressCtrl('p');
          stage.paint(element, columns);
        }
        const after = stage.paint(element, columns);
        stage.unmount();
        return { before, after };
      }
      export function styledChat(columns, rows, extra = {}) {
        const stage = createStage();
        const state = makeState('chat', null, extra);
        const element = <StdinContext.Provider value={stdinValue}>
          <Box width={columns} height={rows} flexDirection="column">
            <TerminalSizeContext.Provider value={{columns,rows}}>
              <ChatView state={state} actions={store.actions} commands={commands} draft="" setDraft={()=>{}}
                editingInterjectionId={null} setEditingInterjectionId={()=>{}} columns={columns} rows={rows}
                isActive onRequestNewSession={()=>{}} onOpenModelPicker={()=>{}}/>
            </TerminalSizeContext.Provider>
          </Box>
        </StdinContext.Provider>;
        const frame = stage.paint(element, columns);
        const styles = frame.map((row, y) => row.map((_, x) => stage.styleAt(x, y)));
        stage.unmount();
        return { frame, styles };
      }
      export function clickPromptControls(view, columns, rows, text) {
        const stage = createStage();
        const initial = makeState(view === 'launchpad' ? 'launchpad' : 'chat', null);
        let pickerOpened = 0;
        let effortCycles = 0;
        function Probe() {
          const [state, setState] = useState(initial);
          const actions = {
            ...store.actions,
            cycleReasoningEffort: async () => {
              effortCycles += 1;
              setState(prev => view === 'launchpad'
                ? { ...prev, selectedReasoningEffort: 'high' }
                : {
                    ...prev,
                    conversations: prev.conversations.map(c => c.id === prev.activeConversationId
                      ? { ...c, reasoningEffort: 'high' } : c),
                  });
            },
          };
          const onOpenModelPicker = () => { pickerOpened += 1; };
          return view === 'launchpad'
            ? <StdinContext.Provider value={stdinValue}>
                <Box width={columns} height={rows} flexDirection="column">
                  <LaunchpadView state={state} actions={actions} commands={commands} draft="" setDraft={()=>{}}
                    columns={columns} rows={rows} isActive onRequestNewSession={()=>{}} onOpenModelPicker={onOpenModelPicker}/>
                </Box>
              </StdinContext.Provider>
            : <StdinContext.Provider value={stdinValue}>
                <Box width={columns} height={rows} flexDirection="column">
                  <TerminalSizeContext.Provider value={{columns,rows}}>
                    <ChatView state={state} actions={actions} commands={commands} draft="" setDraft={()=>{}}
                      editingInterjectionId={null} setEditingInterjectionId={()=>{}} columns={columns} rows={rows}
                      isActive onRequestNewSession={()=>{}} onOpenModelPicker={onOpenModelPicker}/>
                  </TerminalSizeContext.Provider>
                </Box>
              </StdinContext.Provider>;
        }
        const frame = stage.paint(<Probe/>, columns);
        const clicked = stage.clickText(text);
        const after = stage.paint(<Probe/>, columns);
        stage.unmount();
        return { frame, after, clicked, pickerOpened, effortCycles };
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
      import { Overlays } from './ui/Overlays.tsx';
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
      export async function editKeys(initial,keys,vim=false,attached=false){
        let pending=attached?[new File(['x'],'one.txt')]:[];
        const tray={get files(){return pending},add:list=>pending=pending.concat(list),remove:list=>pending=pending.filter(f=>!list.includes(f))};
        const stage=createStage();
        let draft=initial,expanded=false;
        const sent=[];
        const files=async()=>['src/','file.ts'];
        const paint=()=>stage.paint(<StdinContext.Provider value={stdinValue}>
          <AttachmentDraft.Provider value={tray}>
          <PromptBox value={draft} allowFiles isActive commands={[]} popupPosition="above" width={60} maxRows={attached?3:10}
            vim={vim} expanded={expanded} onExpand={next=>expanded=next}
            history={['new','older']} canQueue listFiles={files}
            onChange={next=>{draft=typeof next==='function'?next(draft):next}}
            onSubmit={(text,mode)=>sent.push([text,mode])}/>
          </AttachmentDraft.Provider>
        </StdinContext.Provider>,60);
        paint();
        await Promise.resolve();
        paint();
        for(const k of keys){
          if(k.startsWith('mouse:')){
            stage.mouse(...k.slice(6).split(',').map(Number));
            paint();
            continue;
          }
          if(k.startsWith('paste:')){
            const raw=k.slice(6);
            emitter.emit('input',new InputEvent({kind:'key',fn:false,name:'',ctrl:false,shift:false,meta:false,
              option:false,super:false,sequence:raw,raw,isPasted:true}));
            paint();
            continue;
          }
          const name=k.split('+').pop();
          emitter.emit('input',new InputEvent({kind:'key',fn:false,name,ctrl:k.startsWith('ctrl+'),
            shift:k.startsWith('shift+'),meta:k.startsWith('alt+'),option:false,super:false,
            sequence:name.length===1?name:'',raw:'',isPasted:false}));
          paint();
        }
        stage.unmount();
        return {draft,sent};
      }
      export async function submitSlash(value,success){
        const stage=createStage();
        const events=[];
        let draft=value;
        const commands=[
          {cmd:'/compact',desc:'压缩',run:async arg=>{events.push(['compact',arg]);return success;}},
          {cmd:'/rename',desc:'重命名',required:true,run:async arg=>{events.push(['rename',arg]);return true;}},
          {cmd:'/context',aliases:['/usage'],desc:'用量',run:()=>{events.push(['context']);}}
        ];
        const element=<StdinContext.Provider value={stdinValue}>
          <PromptBox isActive value={value} commands={commands} width={70} maxRows={20}
            onChange={next=>{draft=typeof next==='function'?next(draft):next;}}
            onSubmit={text=>events.push(['send',text])} onCommandError={()=>events.push(['error'])}
            popupPosition="above"/>
        </StdinContext.Provider>;
        stage.paint(element,70);
        press('return','\\r');
        await Promise.resolve();
        stage.unmount();
        return {draft,events};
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
const {
  editKeys, submitSlash, nested, render, editor, promptCursor, launchpad, questionCarousel, visibleRows,
  promptCursorReport, overlayCursorReport, clickPromptControls, chatWithKeys, styledChat,
} = mod.exports as {
  editKeys(initial:string,keys:string[],vim?:boolean,attached?:boolean):Promise<{draft:string;sent:string[][]}>;
  submitSlash(value:string,success?:boolean):Promise<{draft:string;events:string[][]}>;
  nested(width: string, direction: string): Frame;
  render(columns: number, view: string, overlay: string | null, rows?: number, extra?: object): Frame;
  editor(value: string, columns: number, maxRows: number): Frame;
  promptCursor(value: string, columns: number, maxRows: number, ups: number): Frame;
  launchpad(draft: string, columns: number, rows: number): Frame;
  questionCarousel(columns: number, rows: number, extra: object, downs: number): Frame;
  visibleRows(items: string[], selected: number, limit: number): { item: string; idx: number }[];
  promptCursorReport(
    value: string,
    columns: number,
    maxRows: number,
    keys?: string[],
    active?: boolean,
    declareCursor?: boolean,
  ): {
    frame: Frame;
    declaration: {
      relativeX: number;
      relativeY: number;
      visible?: boolean;
      absoluteX: number;
      absoluteY: number;
      rect: { x: number; y: number; width: number; height: number };
    } | null;
  };
  overlayCursorReport(
    overlay: string,
    columns: number,
    rows: number,
  ): {
    frame: Frame;
    declaration: {
      relativeX: number;
      relativeY: number;
      visible?: boolean;
      absoluteX: number;
      absoluteY: number;
    } | null;
  };
  clickPromptControls(
    view: 'launchpad' | 'chat',
    columns: number,
    rows: number,
    text: string,
  ): { frame: Frame; after: Frame; clicked: boolean; pickerOpened: number; effortCycles: number };
  chatWithKeys(
    columns: number,
    rows: number,
    extra: object,
    keys?: string[],
  ): { before: Frame; after: Frame };
  styledChat(
    columns: number,
    rows: number,
    extra?: object,
  ): { frame: Frame; styles: string[][] };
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
  side_questions: '旁路提问',
  plugins: '插件与插件市场',
  archive: '已归档会话',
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
    assert.match(footer, /[\\/]demo/);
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
  assert.match(footer, /[\\/]demo/);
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

function findCharPos(frame: Frame, char: string): { x: number; y: number } {
  for (let y = 0; y < frame.length; y++) {
    for (let x = 0; x < frame[y]!.length; x++) {
      if (frame[y]![x] === char) return { x, y };
    }
  }
  throw new Error(`char not found: ${char}`);
}

test('prompt reports the native hardware cursor at the caret cell', () => {
  for (const value of ['', 'hello', '中文输入法', '第一行中文\n第二段', '中文输入'.repeat(160) + 'END']) {
    const report = promptCursorReport(value, 24, 12);
    assert.ok(report.declaration, value);
    const marker = findCharPos(report.frame, '▌');
    assert.equal(report.declaration.absoluteX, marker.x, value);
    assert.equal(report.declaration.absoluteY, marker.y, value);
    assert.equal(report.declaration.visible, true, value);
  }

  const midCjk = promptCursorReport('中文输入法测试', 24, 12, ['left', 'left', 'left']);
  assert.ok(midCjk.declaration);
  const inverseCell = findCharPos(midCjk.frame, '法');
  assert.equal(midCjk.declaration.absoluteX, inverseCell.x);
  assert.equal(midCjk.declaration.absoluteY, inverseCell.y);

  const lines = Array.from({ length: 9 }, (_, i) => `第${i + 1}行中文`).join('\n');
  const windowed = promptCursorReport(lines, 24, 12, ['up', 'up']);
  assert.ok(windowed.declaration);
  const windowMarker = findCharPos(windowed.frame, '▌');
  assert.equal(windowed.declaration.absoluteX, windowMarker.x);
  assert.equal(windowed.declaration.absoluteY, windowMarker.y);

  const inactive = promptCursorReport('hello', 24, 12, [], false);
  assert.equal(inactive.declaration, null);

  const suppressed = promptCursorReport('hello', 24, 12, [], true, false);
  assert.equal(suppressed.declaration, null);
});

test('clicking model and effort controls below the prompt works on home and chat', () => {
  for (const view of ['launchpad', 'chat'] as const) {
    const model = clickPromptControls(view, 100, 40, '模型:');
    assert.equal(model.clicked, true, `${view} model click`);
    assert.equal(model.pickerOpened, 1, `${view} model picker`);
    assert.match(linesOf(model.frame), /模型: core/);
    assert.match(linesOf(model.frame), /思考: standard/);

    const effort = clickPromptControls(view, 100, 40, '思考:');
    assert.equal(effort.clicked, true, `${view} effort click`);
    assert.equal(effort.effortCycles, 1, `${view} effort cycle`);
    assert.match(linesOf(effort.after), /思考: high/, `${view} effort updated`);
  }
});

test('modal text inputs also report their native cursor cell', () => {
  for (const overlay of ['command_palette', 'session_picker', 'memory_history']) {
    const report = overlayCursorReport(overlay, 100, 40);
    assert.ok(report.declaration, overlay);
    const marker = findCharPos(report.frame, '▌');
    assert.equal(report.declaration.absoluteX, marker.x, overlay);
    assert.equal(report.declaration.absoluteY, marker.y, overlay);
    assert.equal(report.declaration.visible, true, overlay);
  }
});

test('user prompt text is colored distinctly from assistant markdown', () => {
  const messages = [
    { id: 'u1', role: 'user', text: '用户问题正文' },
    { id: 'a1', role: 'assistant', text: '助手回答正文' },
  ];
  const { frame, styles } = styledChat(100, 30, { messages });
  const userRow = frame.findIndex(row => row.join('').includes('用户问题正文'));
  assert.ok(userRow >= 0);
  const userX = frame[userRow]!.indexOf('用');
  assert.ok(styles[userRow]![userX]!.includes('240;138;93'), styles[userRow]![userX]);
  const prefixX = frame[userRow]!.indexOf('❯');
  assert.ok(prefixX >= 0);
  assert.ok(styles[userRow]![prefixX]!.includes('240;138;93'));
  const assistantRow = frame.findIndex(row => row.join('').includes('助手回答正文'));
  assert.ok(assistantRow >= 0);
  const assistantX = frame[assistantRow]!.indexOf('助');
  assert.ok(!styles[assistantRow]![assistantX]!.includes('240;138;93'));
});

test('completed assistant turns collapse tool activity above the reply and expand with Ctrl+T', () => {
  const messages = [
    { id: 'u1', role: 'user', text: '问题' },
    {
      id: 'a1',
      role: 'assistant',
      text: '最终回答正文',
      status: 'completed',
      toolCalls: [
        {
          id: 't1',
          name: 'read_file',
          status: 'completed',
          summary: 'a.ts',
          inputPreview: '{"path":"a.ts"}',
          outputPreview: 'ok',
          diffText: '+ const x = 1;',
        },
        {
          id: 't2',
          name: 'swarm_post',
          status: 'failed',
          summary: '发送失败',
          inputPreview: '{"body":"hi"}',
          outputPreview: 'error',
        },
      ],
      fileChanges: [
        { path: 'packages/a.ts', added: 12, removed: 3, status: 'modified' },
        { path: 'packages/b.ts', added: 1, removed: 0, status: 'added' },
      ],
    },
  ];
  const { before, after } = chatWithKeys(100, 30, { messages }, ['ctrl+t']);
  const beforeText = linesOf(before);
  assert.match(beforeText, /▸ 2 次工具调用 · 2 个文件改动/);
  assert.match(beforeText, /\(Ctrl\+T 展开\)/);
  assert.match(beforeText, /· 1 失败/);
  assert.ok(beforeText.indexOf('次工具调用') < beforeText.indexOf('最终回答正文'));
  assert.doesNotMatch(beforeText, /read_file|swarm_post|packages\/a\.ts/);

  const afterText = linesOf(after);
  assert.match(afterText, /\(Ctrl\+T 收起\)/);
  assert.match(afterText, /read_file/);
  assert.match(afterText, /swarm_post/);
  assert.match(afterText, /packages\/a\.ts/);
  assert.match(afterText, /\+12/);
  assert.match(afterText, /-3/);
  assert.ok(afterText.indexOf('read_file') < afterText.indexOf('最终回答正文'));
  assert.ok(afterText.indexOf('packages/a.ts') < afterText.indexOf('最终回答正文'));

  const styled = styledChat(100, 30, { messages });
  const failRow = styled.frame.findIndex(row => row.join('').includes('失败'));
  assert.ok(failRow >= 0);
  const failX = styled.frame[failRow]!.indexOf('失');
  assert.ok(styled.styles[failRow]![failX]!.includes('235;101;101'), styled.styles[failRow]![failX]);
});

test('context bar shows usage, threshold colors and an honest unavailable state without overflow', () => {
  for (const [columns, rows] of [[48, 16], [80, 24], [100, 30]] as const) {
    const frame = render(columns, 'chat', null, rows, {
      contextUsage: {
        usedTokens: 11000,
        windowTokens: 1_000_000,
        usedPercent: 1.1,
        quality: 'exact',
      },
    });
    assert.equal(frame.length, rows);
    checkBorders(frame);
    const text = linesOf(frame);
    assert.match(text, /11k\/1\.0M 1\.1%/);
    assert.match(text, /说点什么[\s\S]*11k\/1\.0M 1\.1%[\s\S]*Ctrl\+S/);
  }

  for (const [percent, rgb] of [[10, '214;250;101'], [80, '245;158;11'], [95, '239;68;68']] as const) {
    const { frame, styles } = styledChat(80, 24, {
      contextUsage: {
        usedTokens: 50000,
        windowTokens: 100000,
        usedPercent: percent,
        quality: 'exact',
      },
    });
    let barX = -1;
    let barY = -1;
    outer: for (let y = 0; y < frame.length; y++) {
      for (let x = 0; x < frame[y]!.length; x++) {
        if (frame[y]![x] === '━') {
          barX = x;
          barY = y;
          break outer;
        }
      }
    }
    assert.ok(barX >= 0 && barY >= 0, `bar missing at ${percent}%`);
    assert.ok(styles[barY]![barX]!.includes(rgb), `percent ${percent}: ${styles[barY]![barX]}`);
  }

  for (const contextUsage of [
    null,
    { usedTokens: null, windowTokens: null, usedPercent: null, quality: 'unavailable' },
  ]) {
    const { frame, styles } = styledChat(80, 24, { contextUsage });
    const text = linesOf(frame);
    assert.match(text, /ctx —/);
    assert.doesNotMatch(text, /\d+%/);
    let barCells = 0;
    for (let y = 0; y < frame.length; y++) {
      for (let x = 0; x < frame[y]!.length; x++) {
        if (frame[y]![x] !== '━') continue;
        barCells++;
        assert.ok(styles[y]![x]!.includes('59;66;82'), `${x},${y}: ${styles[y]![x]}`);
      }
    }
    assert.ok(barCells > 0);
  }
});

test('chat footer only shows a remote node when the conversation project is bound to it', () => {
  const remoteNode = { id: 'rainyun', name: 'rainyun', kind: 'ssh', status: 'connected' };
  const local = render(100, 'chat', null, 30, {
    nodes: [remoteNode],
    projects: [{ id: 'demo', name: 'CrossNode', root: '/demo', nodeId: 'local' }],
  });
  assert.doesNotMatch(linesOf(local), /rainyun/);

  const bound = render(100, 'chat', null, 30, {
    nodes: [remoteNode],
    projects: [{ id: 'demo', name: 'CrossNode', root: '/demo', nodeId: 'rainyun' }],
  });
  assert.match(linesOf(bound), /rainyun/);
});

test('Enter uses exact slash commands, keeps rejected drafts and leaves paths alone', async () => {
  assert.deepEqual(await submitSlash('/compact 重点', true), {draft:'',events:[['compact','重点']]});
  assert.equal((await submitSlash('/compact 重点', false)).draft, '/compact 重点');
  assert.deepEqual(await submitSlash('/rename'), {draft:'/rename ',events:[]});
  assert.deepEqual((await submitSlash('/usage')).events, [['context']]);
  assert.deepEqual(await submitSlash('/comp'), {draft:'/comp',events:[['error']]});
  assert.deepEqual((await submitSlash('/tmp/a.ts')).events, [['send','/tmp/a.ts']]);
});

test('prompt editing preserves multiline suffixes and Unicode selections', async () => {
  assert.equal((await editKeys('前\n你好!', ['left','ctrl+u'])).draft, '前\n!');
  assert.equal((await editKeys('A🙂', ['shift+left','x'])).draft, 'Ax');
  assert.equal((await editKeys('A🙂', ['shift+left','x','ctrl+z'])).draft, 'A🙂');
  assert.equal((await editKeys('one two', ['ctrl+w'])).draft, 'one ');
});

test('history restores the previous draft and search never submits', async () => {
  assert.equal((await editKeys('draft', ['up','down'])).draft, 'draft');
  assert.deepEqual(await editKeys('draft', ['ctrl+r','o','return']), {draft:'older',sent:[]});
  assert.equal((await editKeys('draft', ['ctrl+r','escape'])).draft, 'draft');
});

test('expanded draft keeps Enter local and Esc preserves a large pasted draft',async()=>{
  assert.deepEqual(await editKeys('a',['alt+f','return','b','escape']),{draft:'a\nb',sent:[]});
  const paste='中文\n'.repeat(50);
  assert.deepEqual(await editKeys('', ['paste:'+paste,'escape']),{draft:paste,sent:[]});
  assert.deepEqual((await editKeys('', ['paste:'+paste,'return'])).sent,[[paste.trim(),undefined]]);
});

test('mouse selects and replaces text across wide and wrapped cells', async()=>{
  assert.equal((await editKeys('中文abc',['mouse:8,1','x'])).draft,'中文xabc');
  assert.equal((await editKeys('中文abc',['mouse:4,1,8','x'])).draft,'xabc');
  assert.equal((await editKeys('one two',['mouse:9,1','mouse:9,1','x'])).draft,'one x');
  assert.equal((await editKeys('a'.repeat(54)+'bc',['mouse:3,2','x'])).draft,'a'.repeat(54)+'bxc');
});

test('Vim normal mode moves, deletes, undoes and returns to insert', async()=>{
  assert.equal((await editKeys('one two',['escape','0','d','w'],true)).draft,'two');
  assert.equal((await editKeys('one two',['escape','d','d','u','0','i','x'],true)).draft,'xone two');
});

test('attachment-only submissions work after removing and undoing the last file',async()=>{
  assert.deepEqual((await editKeys('', ['backspace','return'],false,true)).sent,[]);
  assert.deepEqual((await editKeys('', ['backspace','ctrl+z','tab'],false,true)).sent,[['','queue']]);
  assert.deepEqual((await editKeys('', ['return'],false,true)).sent,[['',undefined]]);
});

test('Tab completes files before queuing plain text', async () => {
  assert.deepEqual(await editKeys('@fi', ['tab']), {draft:'@file.ts ',sent:[]});
  assert.deepEqual((await editKeys('later', ['tab'])).sent, [['later','queue']]);
});

test('chat task strip collapses to one summary line and expands status symbols', () => {
  const sessionPlan = {
    scope: 'turn',
    title: 'Plan title',
    items: [
      { id: '1', text: 'Inspect files', status: 'completed' },
      { id: '2', text: 'Edit files', activeForm: 'Editing files', status: 'in_progress' },
      { id: '3', text: 'Run tests', status: 'pending' },
      { id: '4', text: 'Skip deploy', status: 'cancelled' },
    ],
  };
  const collapsed = render(100, 'chat', null, 30, { sessionPlan });
  checkBorders(collapsed);
  const collapsedText = linesOf(collapsed);
  assert.match(collapsedText, /Tasks 1\/4 · ▸ Editing files/);
  assert.doesNotMatch(collapsedText, /Inspect files/);

  const expanded = render(100, 'chat', null, 30, { sessionPlan, sessionPlanOpen: true });
  checkBorders(expanded);
  const expandedText = linesOf(expanded);
  assert.match(expandedText, /✓ Inspect files/);
  assert.match(expandedText, /▸ Editing files/);
  assert.match(expandedText, /○ Run tests/);
  assert.match(expandedText, /× Skip deploy/);
});

test('swarm overview renders authorized cross-vendor slots', () => {
  const swarmSnapshot = {
    id: 's',
    title: '协作',
    status: 'active',
    goal: '检查布局',
    decisions: [],
    workstreams: [],
    members: [{ name: 'worker', role: 'worker', provider: 'codex', state: 'working' }],
    recentMessages: [],
    authorizedSlots: [
      {
        slotId: 'slot-1',
        provider: 'claude',
        model: 'claude-opus',
        reasoningEffort: 'high',
        spawnedCount: 2,
        displayLabel: 'Claude Opus',
      },
    ],
  };
  const frame = render(100, 'swarm_overview', null, 40, { swarmSnapshot });
  checkBorders(frame);
  const text = linesOf(frame);
  assert.match(text, /已授权跨厂商槽位 \(1\)/);
  assert.match(text, /Claude Opus · claude · claude-opus · high · spawned 2/);
});
