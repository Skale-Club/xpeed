import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWorkspace, parseTokens, revision } from './workspace.mjs';
import { scenarios, tokenFile } from './catalog.mjs';

const css = '\uFEFF/* Keep this. */\r\n@layer base {\r\n' +
  '  :root { --brand: /* lead */ 224 86% 60% /* trail */; --paper: #123a; --radius: 12px; --alias: var(--brand); }\r\n' +
  '  .dark { --brand: 250 28% 40%; }\r\n}\r\n' +
  '.dark { --brand: /* dark lead */ 240 30% 50% /* dark trail */; --dark-only: #ddd; }\r\n' +
  ':root { --shadow: rgba(12, 34, 56, .3); --glow: oklch(70% .2 30); }\r\n' +
  '@media (min-width: 400px) { :root { --paper: #fff; } .dark { --brand: 0 0% 0%; } }\r\n';
const client = 'src/';
const components = client + 'components/';
const pages = client + 'pages/';
const buttonFile = components + 'ui/button.tsx';
const styleTokens = client + 'lib/design-tokens.ts';
const brandLogo = components + 'BrandLogo.tsx';
const brandLockup = components + 'BrandLockup.tsx';
const componentCss = components + 'samples/nested/styles.css';

function fixture(t) {
  const testRoot = fs.realpathSync.native(fileURLToPath(new URL('../', import.meta.url)));
  const temp = fs.realpathSync.native(fs.mkdtempSync(path.join(testRoot, '.xpeed-workspace-test-')));
  const project = path.join(temp, 'project');
  const backups = path.join(temp, 'backups');
  const write = (file, content) => {
    const target = path.join(project, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
    return target;
  };
  const remove = (dir) => {
    assert.equal(path.dirname(dir), testRoot);
    assert.match(path.basename(dir), /^\.xpeed-workspace-test-/);
    fs.rmSync(dir, { recursive: true, force: true });
  };
  t.after(() => remove(temp));
  write(tokenFile, css);
  write(pages + 'samples/trips/TripDetails.tsx', 'export default function TripDetails() { return <main>Details</main> }\n');
  write(buttonFile, '\uFEFFimport { cn } from "@/lib/utils";\r\n' +
    'const Button = () => <button className={cn("primary")}>Original</button>;\r\n' +
    'const LABEL = "Label"; const settings = { width: 12 };\r\n' +
    'export { Button, LABEL, settings as Settings };\r\n');
  write(components + 'samples/StatusPill.tsx', 'export { Example as Pill } from "./nested/badges";');
  write(components + 'samples/Field.tsx', 'import ExampleView from "./nested/badges"; ' +
    'export { ExampleView as Input }; export function Field() { return <fieldset/>; }');
  write(components + 'samples/nested/badges.tsx', 'export function Example() { return <div/> }\n' +
    'export default function PrimaryBadge() { return <span/> }\n' +
    'export const PlainNumber = 12;\n' +
    'export const Wrapped = React.forwardRef((props, ref) => <div ref={ref} {...props}/>);');
  write(components + 'samples/Dialog.tsx', 'import * as Primitive from "@radix-ui/react-dialog"; const Dialog = Primitive.Root; export { Dialog };');
  write(componentCss, '.badge {color: red;}');
  write(styleTokens, 'export const PAGE_BASE = "#0b0b0b";\n');
  write(brandLogo, 'export function BrandLogo() { return <img src="/logo.svg" alt="Xpeed"/>; }');
  write(brandLockup, 'import { BrandLogo } from "./BrandLogo"; export const BrandLockup = () => <BrandLogo/>;');
  write(client + 'lib/utils.ts', 'export { cn } from "@shared/class-names.js";\n');
  write('shared/class-names.ts', 'import { tokenize } from "./tokenize.js";\nexport const cn = (s: string) => tokenize(s);\n');
  write('shared/tokenize.ts', 'export const tokenize = (s: string) => s;\n');
  return { temp, project, backups, write, workspace: createWorkspace(project, backups) };
}

test('reads base palette colours inside @layer, skipping conditional selectors, dark overrides and aliases', () => {
  assert.deepEqual(parseTokens(css), [
    { name: '--brand', value: '224 86% 60%', scope: ':root' },
    { name: '--paper', value: '#123a', scope: ':root' },
    { name: '--shadow', value: 'rgba(12, 34, 56, .3)', scope: ':root' },
    { name: '--glow', value: 'oklch(70% .2 30)', scope: ':root' },
  ]);
});

test('reads the effective base declaration when the same colour exists in a style layer', () => {
  const stylesheet = ':root { --accent: /* label */ rgba(3, /* green */ 6, 9, .2) /* alpha */; }\n' +
    '@layer base { :root { --accent: #123; } }\n.dark { --accent: #fff; }\n';
  assert.deepEqual(parseTokens(stylesheet), [{ name: '--accent', value: 'rgba(3,  6, 9, .2)', scope: ':root' }]);
});

test('canonical palette, JavaScript mirror and app logo components are inspectable and read-only', (t) => {
  const { workspace, backups } = fixture(t);
  for (const file of [tokenFile, styleTokens, brandLogo, brandLockup]) {
    const before = workspace.read(file);
    assert.equal(before.readonly, true);
    assert.throws(() => workspace.save(file, before.revision, () => assert.fail('Read-only source reached the write path.')),
      { status: 403 });
    assert.deepEqual(workspace.read(file), before);
  }
  assert.equal(workspace.catalog().tokenWrite, false);
  assert(!fs.existsSync(backups));
});

test('discovers recursive screens, component CSS, palette sources and actual component exports', (t) => {
  const { workspace } = fixture(t);
  const catalog = workspace.catalog();
  assert.equal(catalog.name, 'Xpeed');
  assert.equal(catalog.tokenFile, tokenFile);
  assert(catalog.files.includes(componentCss));
  assert(catalog.files.includes(styleTokens));
  assert(catalog.screens.some((item) => item.name === 'Trip Details' && item.group === 'Samples / Trips' && !item.fixture && item.editable));
  assert.deepEqual(catalog.components.map(({ name }) => name).sort(),
    ['BrandLockup', 'BrandLogo', 'Button', 'Dialog', 'Example', 'Field', 'Input', 'Pill', 'PrimaryBadge', 'Wrapped']);
  assert.equal(catalog.components.find(({ file }) => file === brandLogo).editable, false);
  assert.equal(catalog.components.find(({ file }) => file === buttonFile).editable, true);
  assert(catalog.components.filter(({ file }) => file.startsWith(components + 'samples/')).every(({ fixture }) => !fixture));
});

test('the Xpeed worktree inventory reads real fixture sources and the pinned canonical palette', () => {
  const project = process.env.UI_EXPLORER_PROJECT_ROOT ?? fileURLToPath(new URL('../', import.meta.url));
  const workspace = createWorkspace(project, path.join(project, '.local/ui-explorer/backups'));
  const catalog = workspace.catalog();
  assert(catalog.screens.length > 30);
  assert(catalog.components.length > 50);
  assert(catalog.files.includes(styleTokens));
  assert.deepEqual(catalog.screens.filter((item) => item.fixture).map(({ id }) => id), scenarios.map(({ id }) => id));
  assert(catalog.screens.some((item) => !item.fixture && item.file.startsWith(pages)));
  assert(catalog.components.some((item) => item.file === buttonFile && item.fixture && item.exportName === 'Button'));
  assert(catalog.tokens.every((token) => token.scope === ':root'));
  assert(catalog.tokens.some((token) => token.name === '--primary' && token.value === '54 88% 67%'));
  assert(catalog.tokens.some((token) => token.name === '--background' && token.value === '225 8% 7%'));
  const palette = workspace.read(tokenFile);
  assert.equal(palette.readonly, true);
  assert.equal(catalog.tokenWrite, false);
  assert.throws(() => workspace.save(tokenFile, palette.revision, () => assert.fail('Pinned palette reached save.')), { status: 403 });
  assert.deepEqual(workspace.read(tokenFile), palette);
});

test('never exposes API, dedicated server modules, backups or alternate path spellings', (t) => {
  const { workspace, write } = fixture(t);
  for (const [file, contents] of [
    ['.env.local', 'SECRET=example'],
    [pages + 'api/data.tsx', 'export default () => <main/>;'],
    [pages + 'admin/api.tsx', 'export default () => <main/>;'],
    [components + 'api/panel.tsx', 'export default () => <article/>;'],
    [components + 'server/panel.tsx', 'export default () => <article/>;'],
    [components + 'panel.server.tsx', 'export default () => <article/>;'],
    [components + 'panel.secrets.tsx', 'export default () => <article/>;'],
    [components + 'owner-only.tsx', 'import "server-only"; export default () => <article/>;'],
    [components + 'actions.tsx', '"use server"; export default () => <article/>;'],
    [components + 'backend.tsx', 'export { UserPanel } from "../../../server/UserPanel";'],
    ['server/Root.tsx', 'export default () => <article/>;'],
    ['branding/mark.svg', '<svg/>'],
    ['public/logo.svg', '<svg/>'],
    ['xpeed-sim/src/panel/tokens.rs', 'const WIDTH: i32 = 1;'],
  ]) {
    write(file, contents);
    assert(!workspace.files().includes(file));
    assert.throws(() => workspace.read(file), { status: 403 });
  }
  for (const file of [
    '../.env.local', client + '../src/index.css', client + '/index.css', 'src\\index.css',
    client + 'INDEX.css', components + 'UI/button.tsx', buttonFile + ':stream',
    buttonFile + '.', components + 'CON/card.tsx', null, 'C:/Windows/file.css',
  ]) {
    assert.throws(() => workspace.read(file), { status: 403 });
  }
});

test('excludes hard links under an apparently eligible parent', (t) => {
  const { workspace, temp, project } = fixture(t);
  const outside = path.join(temp, 'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'linked.tsx'), 'export function Linked() { return <main/> }');
  fs.linkSync(path.join(outside, 'linked.tsx'), path.join(project, components, 'hard-linked.tsx'));
  assert.throws(() => workspace.read(components + 'hard-linked.tsx'), { status: 403 });
  assert(!workspace.files().some((file) => file.includes('linked')));
});

test('excludes linked source directories and backup directories', (t) => {
  const { workspace, temp, project } = fixture(t);
  const outside = path.join(temp, 'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'linked.tsx'), 'export function Linked() { return <main/> }');
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  try {
    fs.symlinkSync(outside, path.join(project, components, 'linked'), linkType);
  } catch (error) {
    if (error.code !== 'EPERM') throw error;
    t.skip('The filesystem denied creation of the temporary directory link.');
    return;
  }
  assert.throws(() => workspace.read(components + 'linked/linked.tsx'), { status: 403 });
  assert(!workspace.files().some((file) => file.includes('linked')));
  const source = workspace.read(buttonFile);
  const backupLink = path.join(temp, 'backup-link');
  fs.symlinkSync(outside, backupLink, linkType);
  const linkedBackupWorkspace = createWorkspace(project, path.join(backupLink, 'nested'));
  assert.throws(() => linkedBackupWorkspace.save(source.file, source.revision, () => 'export const Button = () => <button/>;'), { status: 403 });
  assert(!fs.existsSync(path.join(outside, 'nested')));
  assert.equal(workspace.read(source.file).content, source.content);
});

test('catalog revision follows transitive preview dependencies and ignores unrelated source', (t) => {
  const { workspace, write } = fixture(t);
  const old = workspace.catalog().revision;
  write(client + 'lib/unrelated.ts', 'export const unrelated = 1');
  assert.equal(workspace.catalog().revision, old);
  write('shared/tokenize.ts', 'export const tokenize = (s: string) => s.trim();\n');
  const changed = workspace.catalog().revision;
  assert.notEqual(changed, old);
  write('ui-explorer/preview.tsx', 'export default function Preview() { return <div/>; }');
  assert.notEqual(workspace.catalog().revision, changed);
});

test('save stores the exact previous bytes and restores by revision', (t) => {
  const { workspace, backups, project } = fixture(t);
  const source = workspace.read(buttonFile);
  const original = fs.readFileSync(path.join(project, source.file));
  const next = workspace.save(source.file, source.revision, (content) => content.replace('Original', 'New'));
  assert.notEqual(next.revision, source.revision);
  assert.equal(next.revision, revision(next.content));
  assert.deepEqual(fs.readFileSync(path.join(backups, source.revision + '.txt')), original);
  assert.deepEqual(fs.readFileSync(path.resolve(project, next.backup)), original);
  assert.equal(workspace.save(source.file, next.revision, () => source.content).revision, source.revision);
  assert.deepEqual(fs.readFileSync(path.join(project, source.file)), original);
});

test('stale source revisions leave concurrent edits intact', (t) => {
  const { workspace, write } = fixture(t);
  const source = workspace.read(componentCss);
  const outsideEdit = source.content + '/* Another session. */\r\n';
  write(source.file, outsideEdit);
  assert.throws(() => workspace.save(source.file, source.revision, (content) => content.replace('red', 'blue')), { status: 409 });
  const current = workspace.read(source.file);
  assert.throws(() => workspace.save(current.file, current.revision, (content) => {
    write(current.file, outsideEdit + '/* Concurrent edit. */\r\n');
    return content.replace('red', 'blue');
  }), { status: 409 });
  assert.match(workspace.read(source.file).content, /\/\* Concurrent edit\. \*\//);
});

test('checks editable CSS and TSX syntax and rejects invalid source before backing it up', (t) => {
  const { workspace, backups } = fixture(t);
  for (const [file, value, status] of [
    [buttonFile, 'export function Broken( {', 422],
    [componentCss, ':root{color:red', 422],
    [componentCss, 'a\0b', 400],
    [componentCss, '\uD800', 400],
    [componentCss, 'x'.repeat(1024 * 1024 + 1), 400],
    [buttonFile, 'import "server-only";\nexport const Button = () => <button/>;', 403],
  ]) {
    const old = workspace.read(file);
    assert.throws(() => workspace.save(file, old.revision, () => value), { status });
    assert.deepEqual(workspace.read(file), old);
  }
  assert(!fs.existsSync(backups));
});
