import { execFile } from 'node:child_process';
import { openAsBlob } from 'node:fs';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const types: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/markdown',
  json: 'application/json',
};

export async function localFile(input: string) {
  const name = input
    .trim()
    .replace(/^(['"])(.*)\1$/, '$2')
    .replace(/\\ /g, ' ');
  const path = name.startsWith('file://')
    ? fileURLToPath(name)
    : resolve(name.startsWith('~/') ? join(homedir(), name.slice(2)) : name);
  if (!(await stat(path)).isFile()) throw Error('请选择文件，目录可用 @ 引用');
  const type = types[extname(path).slice(1).toLowerCase()] ?? 'application/octet-stream';
  return new File([await openAsBlob(path)], basename(path), { type });
}

// Only native clipboard file objects are opened. Plain text that resembles a path stays text.
const mac = String.raw`
ObjC.import('AppKit')
function run() {
  const p=$.NSPasteboard.generalPasteboard
  const files=p.pasteboardItems
  const paths=[]
  for(let i=0;i<files.count;i++){
    const value=files.objectAtIndex(i).stringForType('public.file-url')
    if(value && !value.isNil())paths.push(ObjC.unwrap(value))
  }
  if(paths.length)return JSON.stringify({paths})
  const image=p.dataForType('public.png')
  if(image && !image.isNil())return JSON.stringify({png:ObjC.unwrap(image.base64EncodedStringWithOptions(0))})
  const tiff=p.dataForType('public.tiff')
  if(tiff && !tiff.isNil()){
    const bitmap=$.NSBitmapImageRep.imageRepWithData(tiff)
    const png=bitmap.representationUsingTypeProperties($.NSBitmapImageFileTypePNG,$.NSDictionary.dictionary)
    return JSON.stringify({png:ObjC.unwrap(png.base64EncodedStringWithOptions(0))})
  }
  return JSON.stringify({text:ObjC.unwrap(p.stringForType('public.utf8-plain-text')) || ''})
}`;
const windows = String.raw`
Add-Type -AssemblyName System.Windows.Forms
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$c=[Windows.Forms.Clipboard]
if($c::ContainsFileDropList()){ @{paths=@($c::GetFileDropList())} }
elseif($c::ContainsImage()){
  $m=New-Object IO.MemoryStream
  $c::GetImage().Save($m,[Drawing.Imaging.ImageFormat]::Png)
  @{png=[Convert]::ToBase64String($m.ToArray())}
}else{ @{text=$c::GetText()} }
`;

type Clip = { paths?: string[]; png?: string; text?: string };
export async function decodeClipboard(clip: Clip): Promise<File[] | string> {
  if (clip.paths?.length) return Promise.all(clip.paths.map(localFile));
  if (clip.png)
    return [
      new File([Uint8Array.from(Buffer.from(clip.png, 'base64'))], 'clipboard.png', {
        type: 'image/png',
      }),
    ];
  return clip.text ?? '';
}
export async function clipboard() {
  const options = { maxBuffer: Infinity, encoding: 'buffer' as const };
  if (process.platform === 'darwin' || process.platform === 'win32') {
    const { stdout } =
      process.platform === 'darwin'
        ? await execute('/usr/bin/osascript', ['-l', 'JavaScript', '-e', mac], options)
        : await execute(
            'powershell.exe',
            ['-NoProfile', '-STA', '-Command', '& {' + windows + '} | ConvertTo-Json -Compress'],
            options,
          );
    return decodeClipboard(JSON.parse(stdout.toString().replace(/^\uFEFF/, '')));
  }
  const wayland = !!process.env.WAYLAND_DISPLAY;
  const read = async (type?: string) =>
    (
      await execute(
        wayland ? 'wl-paste' : 'xclip',
        wayland
          ? type
            ? ['--no-newline', '--type', type]
            : ['--list-types']
          : ['-selection', 'clipboard', '-o', '-t', type ?? 'TARGETS'],
        options,
      )
    ).stdout;
  const formats = (await read()).toString().split(/\s+/);
  if (formats.includes('text/uri-list')) {
    const paths = (await read('text/uri-list'))
      .toString()
      .split(/\r?\n/)
      .filter((p) => p.startsWith('file://'));
    if (paths.length) return decodeClipboard({ paths });
  }
  if (formats.includes('image/png'))
    return [
      new File([Uint8Array.from(await read('image/png'))], 'clipboard.png', { type: 'image/png' }),
    ];
  return (await read(formats.find((t) => t.startsWith('text/plain')) ?? 'UTF8_STRING')).toString();
}

export async function preview(file: File) {
  if (!file.type.startsWith('image/')) throw Error('请选择图片附件');
  const dir = await mkdtemp(join(tmpdir(), 'crossnode-preview-'));
  try {
    const path = join(dir, 'preview' + extname(file.name));
    await writeFile(path, file.stream());
    if (process.platform === 'darwin') await execute('/usr/bin/qlmanage', ['-p', path]);
    else if (process.platform === 'win32') await execute('mspaint.exe', [path]);
    else await execute('display', [path]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
