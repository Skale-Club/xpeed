import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import ts from 'typescript';
import postcss from 'postcss';
import { componentFixtures, scenarios, tokenFile } from './catalog.mjs';

const maxBytes = 1024 * 1024;
const clientRoot = 'src/';
const pagesRoot = clientRoot + 'pages/';
const componentsRoot = clientRoot + 'components/';
const uiRoots = [pagesRoot, componentsRoot];
const readonlyFiles = new Set([
  tokenFile,
  clientRoot + 'lib/design-tokens.ts',
  componentsRoot + 'BrandLogo.tsx',
  componentsRoot + 'BrandLockup.tsx',
]);
const excludedSegment = /^(?:\.|node_modules$|api$|server$|__tests__$|tests?$|__mocks__$|__fixtures__$|secrets?$|credentials?$)/i;
const excludedFile = /(?:^|[.-])(?:test|spec|api|server|secrets?|credentials?)(?:\.|$)/i;

export const revision = (text) => createHash('sha256').update(text).digest('hex');

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

const number = String.raw`[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?`;
const hue = `${number}(?:deg|grad|rad|turn)?`;
const percent = `${number}%`;
const channel = `${number}%?`;
const alpha = `(?:\\s*/\\s*${channel})?`;
const hslChannels = `${hue}\\s+${percent}\\s+${percent}`;
const hslTriplet = new RegExp(`^${hslChannels}${alpha}$`, 'i');
const fullColor = new RegExp([
  String.raw`#(?:[a-f\d]{3,4}|[a-f\d]{6}|[a-f\d]{8})`,
  `(?:rgb|rgba)\\(\\s*${channel}\\s+${channel}\\s+${channel}${alpha}\\s*\\)`,
  `(?:rgb|rgba)\\(\\s*${channel}\\s*,\\s*${channel}\\s*,\\s*${channel}(?:\\s*,\\s*${channel})?\\s*\\)`,
  `(?:hsl|hsla)\\(\\s*${hslChannels}${alpha}\\s*\\)`,
  `(?:hsl|hsla)\\(\\s*${hue}\\s*,\\s*${percent}\\s*,\\s*${percent}(?:\\s*,\\s*${channel})?\\s*\\)`,
  `oklch\\(\\s*${channel}\\s+${channel}\\s+${hue}${alpha}\\s*\\)`,
].map((pattern) => `(?:${pattern})`).join('|').replace(/^/, '^(?:') + ')$', 'i');

function isColor(value) {
  return value.length <= 200 && (hslTriplet.test(value) || fullColor.test(value));
}

function parseCss(content, file) {
  try {
    return postcss.parse(content, { from: file });
  } catch (error) {
    fail(422, 'CSS syntax error: ' + error.reason);
  }
}

function baseDeclarations(content) {
  const layered = new Map();
  const unlayered = new Map();
  const stylesheet = parseCss(content, tokenFile);
  stylesheet.walkRules(/^:root$/, (rule) => {
    for (let parent = rule.parent; parent.type !== 'root'; parent = parent.parent) {
      if (parent.type !== 'atrule' || parent.name !== 'layer') return;
    }
    const declarations = rule.parent.type === 'root' ? unlayered : layered;
    for (const node of rule.nodes) {
      if (node.type === 'decl' && /^--[\w-]+$/.test(node.prop)) declarations.set(node.prop, node);
    }
  });
  return [...new Map([...layered, ...unlayered]).values()].filter((decl) => isColor(decl.value.trim()));
}

export function parseTokens(content) {
  return baseDeclarations(content).map(({ prop, value, parent }) => ({
    name: prop,
    value: value.trim(),
    scope: parent.selector,
  }));
}

function portablePath(file) {
  return typeof file === 'string' && file.length > 0 && file.length <= 1024 &&
    file.split('/').every((segment) =>
      /^[\w()[\]@.+-]+$/.test(segment) &&
      !segment.endsWith('.') &&
      !/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(segment) &&
      !excludedSegment.test(segment),
    ) && !excludedFile.test(path.posix.basename(file));
}

function inventoryPath(file) {
  if (!portablePath(file)) return false;
  return readonlyFiles.has(file) ||
    (uiRoots.some((root) => file.startsWith(root)) && /\.(?:tsx|css)$/.test(file));
}

function statOrMissing(file) {
  try {
    return fs.lstatSync(file, { throwIfNoEntry: false });
  } catch (error) {
    if (error.code === 'ENOTDIR') return undefined;
    throw error;
  }
}

function checkedPath(root, file, directory = false) {
  let target = root;
  const segments = file.split('/');
  for (const [index, segment] of segments.entries()) {
    target = path.join(target, segment);
    const info = statOrMissing(target);
    if (!info || info.isSymbolicLink()) return null;
    if (directory || index < segments.length - 1) {
      if (!info.isDirectory()) return null;
    } else if (!info.isFile() || info.nlink !== 1 || info.size > maxBytes) {
      return null;
    }
  }
  return fs.realpathSync.native(target) === target ? target : null;
}

function parseTs(file, content) {
  return ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true);
}

function serverModule(source) {
  function serverImport(specifier) {
    return specifier && ts.isStringLiteral(specifier) &&
      /^(?:server-only$|node:|@server\/)|(?:^|\/)server(?:\/|$)/.test(specifier.text);
  }
  return source.statements.some((statement) =>
    ((ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) &&
      serverImport(statement.moduleSpecifier)) ||
    (ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression) &&
      statement.expression.text === 'use server'),
  );
}

function utf8(bytes) {
  const content = bytes.toString('utf8');
  if (content.includes('\0') || !Buffer.from(content).equals(bytes)) return null;
  return content;
}

function sourceRecord(root, file) {
  const target = checkedPath(root, file);
  if (!target) return null;
  const bytes = fs.readFileSync(target);
  const content = bytes.length <= maxBytes && utf8(bytes);
  if (typeof content !== 'string') return null;
  const ast = /\.(?:tsx?|jsx?|mjs)$/.test(file) ? parseTs(file, content) : null;
  if (ast && serverModule(ast)) return null;
  return { target, bytes, content, ast, revision: revision(bytes) };
}

const title = (segment) => segment.replace(/([a-z\d])([A-Z])/g, '$1 $2').split(/[-_\s]+/)
  .filter(Boolean).map((word) => word[0].toUpperCase() + word.slice(1)).join(' ');

function discoveredScreen(file) {
  const segments = file.slice(pagesRoot.length).split('/');
  const name = title(path.posix.basename(segments.pop(), '.tsx'));
  const group = segments.map(title).join(' / ') || 'General';
  return { id: file, name, group, kind: 'screen', file, editable: true };
}

function localModule(file, request, load) {
  const relative = request.startsWith('.')
    ? path.posix.join(path.posix.dirname(file), request)
    : request.startsWith('@/') ? clientRoot + request.slice(2)
      : request.startsWith('@shared/') ? 'shared/' + request.slice('@shared/'.length) : '';
  if (!relative.startsWith(clientRoot) && !relative.startsWith('shared/') && !relative.startsWith('ui-explorer/')) return null;
  const extensions = ['.tsx', '.ts', '.jsx', '.js', '.mjs', '.css'];
  const ext = path.posix.extname(relative);
  const candidates = ext ? [relative] : extensions.flatMap((suffix) => [relative + suffix, relative + '/index' + suffix]);
  if (ext === '.js' || ext === '.jsx') candidates.push(relative.slice(0, -ext.length) + '.ts', relative.slice(0, -ext.length) + '.tsx');
  if (ext && !extensions.includes(ext)) return null;
  return candidates.find((candidate) => portablePath(candidate) && load(candidate)) ?? null;
}

function unwrap(expression) {
  while (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression) ||
    ts.isSatisfiesExpression(expression) || ts.isNonNullExpression(expression)) {
    expression = expression.expression;
  }
  return expression;
}

function componentExpression(initializer, localComponents, primitiveNamespaces) {
  if (!initializer) return false;
  const expression = unwrap(initializer);
  if (ts.isArrowFunction(expression) || ts.isFunctionExpression(expression)) return true;
  if (ts.isIdentifier(expression)) return localComponents.has(expression.text);
  if (ts.isPropertyAccessExpression(expression) && ts.isIdentifier(expression.expression)) {
    return primitiveNamespaces.has(expression.expression.text) && /^[A-Z]/.test(expression.name.text);
  }
  if (!ts.isCallExpression(expression)) return false;
  const callee = expression.expression;
  const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : '';
  return ['memo', 'forwardRef', 'lazy', 'dynamic'].includes(name);
}

function componentExports(file, load, cache, inProgress = new Set()) {
  if (cache.has(file)) return cache.get(file);
  if (inProgress.has(file)) return new Map();
  const source = load(file)?.ast;
  if (!source) return new Map();
  inProgress.add(file);
  const locals = new Set();
  const primitiveNamespaces = new Set();
  const exports = new Map();
  const modifier = (node, kind) => ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((entry) => entry.kind === kind);
  const byName = (name) => /^[A-Z][\w$]*$/.test(name);
  const add = (name, display = name) => {
    if (name === 'default' || byName(name)) exports.set(name, display);
  };

  const aliasNames = new Set();
  for (const node of source.statements) {
    if (ts.isVariableStatement(node)) {
      for (const declaration of node.declarationList.declarations) {
        if (!declaration.initializer) continue;
        const expression = unwrap(declaration.initializer);
        if (ts.isIdentifier(expression)) aliasNames.add(expression.text);
      }
    }
    if (ts.isExportAssignment(node) && ts.isIdentifier(node.expression)) aliasNames.add(node.expression.text);
    if (ts.isExportDeclaration(node) && !node.moduleSpecifier && node.exportClause && ts.isNamedExports(node.exportClause)) {
      for (const element of node.exportClause.elements) aliasNames.add((element.propertyName ?? element.name).text);
    }
  }
  for (const node of source.statements) {
    if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier) ||
      !node.importClause || node.importClause.isTypeOnly) continue;
    const { name, namedBindings } = node.importClause;
    const request = node.moduleSpecifier.text;
    if (request.startsWith('@radix-ui/react-') && namedBindings && ts.isNamespaceImport(namedBindings)) {
      primitiveNamespaces.add(namedBindings.name.text);
      continue;
    }
    const bindings = namedBindings && ts.isNamedImports(namedBindings)
      ? namedBindings.elements.filter((element) => !element.isTypeOnly && aliasNames.has(element.name.text))
      : [];
    if (!(name && aliasNames.has(name.text)) && !bindings.length) continue;
    const module = localModule(file, request, load);
    if (!module) continue;
    const upstream = componentExports(module, load, cache, inProgress);
    if (name && upstream.has('default')) locals.add(name.text);
    for (const element of bindings) {
      if (upstream.has((element.propertyName ?? element.name).text)) locals.add(element.name.text);
    }
  }
  for (const node of source.statements) {
    if ((!ts.isFunctionDeclaration(node) || !node.body) &&
      (!ts.isClassDeclaration(node) || !node.members.some((member) => member.name?.getText(source) === 'render'))) continue;
    const name = node.name?.text;
    if (name) locals.add(name);
    if (!modifier(node, ts.SyntaxKind.ExportKeyword)) continue;
    if (modifier(node, ts.SyntaxKind.DefaultKeyword)) add('default', name ?? title(path.posix.basename(file, '.tsx')));
    else add(name);
  }
  for (const node of source.statements) {
    if (!ts.isVariableStatement(node)) continue;
    for (const declaration of node.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || !componentExpression(declaration.initializer, locals, primitiveNamespaces)) continue;
      const name = declaration.name.text;
      locals.add(name);
      if (modifier(node, ts.SyntaxKind.ExportKeyword)) add(name);
    }
  }
  for (const node of source.statements) {
    if (ts.isExportAssignment(node) && !node.isExportEquals && componentExpression(node.expression, locals, primitiveNamespaces)) {
      add('default', ts.isIdentifier(node.expression) ? node.expression.text : title(path.posix.basename(file, '.tsx')));
    }
    if (!ts.isExportDeclaration(node) || node.isTypeOnly || !node.exportClause || !ts.isNamedExports(node.exportClause)) continue;
    const module = node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)
      ? localModule(file, node.moduleSpecifier.text, load)
      : null;
    const upstream = module ? componentExports(module, load, cache, inProgress) : null;
    for (const element of node.exportClause.elements) {
      if (element.isTypeOnly) continue;
      const original = (element.propertyName ?? element.name).text;
      const exported = element.name.text;
      if (node.moduleSpecifier ? upstream?.has(original) : locals.has(original)) {
        add(exported, exported === 'default' ? upstream?.get(original) ?? original : exported);
      }
    }
  }
  inProgress.delete(file);
  cache.set(file, exports);
  return exports;
}

function sourceDependencies(file, record, load) {
  const imports = record.ast
    ? ts.preProcessFile(record.content, true, true).importedFiles.map((item) => item.fileName)
    : [...record.content.matchAll(/@import\s+["']([^"']+)["']/g)].map((match) => match[1]);
  return imports.map((request) => localModule(file, request, load)).filter(Boolean);
}

function writeBackup(backupRoot, record) {
  let parent = backupRoot;
  while (!statOrMissing(parent)) parent = path.dirname(parent);
  if (fs.realpathSync.native(parent) !== parent) fail(403, 'Linked backup directories are outside the workspace.');
  fs.mkdirSync(backupRoot, { recursive: true });
  if (fs.realpathSync.native(backupRoot) !== backupRoot) fail(403, 'Linked backup directories are outside the workspace.');
  const backup = path.join(backupRoot, record.revision + '.txt');
  try {
    fs.writeFileSync(backup, record.bytes, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const info = fs.lstatSync(backup);
    if (!info.isFile() || info.nlink !== 1 || info.size !== record.bytes.length ||
      !fs.readFileSync(backup).equals(record.bytes)) fail(409, 'The previous source could not be verified in the backup.');
  }
  return backup;
}

export function createWorkspace(projectRoot, backupDirectory) {
  const root = fs.realpathSync.native(projectRoot);
  const backupRoot = path.resolve(backupDirectory);

  function locate(file) {
    const record = inventoryPath(file) && sourceRecord(root, file);
    if (!record) fail(403, 'This file is outside the UI source inventory.');
    return record;
  }

  function inventory(load) {
    const files = [];
    function walk(dir) {
      const target = checkedPath(root, dir, true);
      if (!target) return;
      for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
        const file = dir + '/' + entry.name;
        if (!portablePath(file)) continue;
        if (entry.isDirectory()) walk(file);
        else if (entry.isFile() && inventoryPath(file) && load(file)) files.push(file);
      }
    }
    for (const dir of uiRoots) walk(dir.slice(0, -1));
    for (const file of readonlyFiles) if (load(file)) files.push(file);
    return [...new Set(files)].sort();
  }

  function read(file) {
    const { content, revision } = locate(file);
    return { file, content, revision, readonly: readonlyFiles.has(file) };
  }

  function catalog() {
    const records = new Map();
    const load = (file) => {
      if (!records.has(file)) records.set(file, sourceRecord(root, file));
      return records.get(file);
    };
    const files = inventory(load);
    const screens = files.filter((file) => file.endsWith('.tsx') &&
      (file.startsWith(pagesRoot) || scenarios.some((scenario) => scenario.file === file)))
      .flatMap((file) => {
        const fixtures = scenarios.filter((scenario) => scenario.file === file);
        return fixtures.length
          ? fixtures.map((scenario) => ({ ...scenario, editable: !readonlyFiles.has(file) }))
          : [discoveredScreen(file)];
      });
    // Put runnable previews first, matching the original workbench's useful
    // default gallery; source-only route inventory remains searchable below.
    const scenarioOrder = new Map(scenarios.map(({ id }, index) => [id, index]));
    screens.sort((a, b) => Number(!!b.fixture) - Number(!!a.fixture) ||
      (a.fixture ? scenarioOrder.get(a.id) - scenarioOrder.get(b.id) : a.name.localeCompare(b.name)));
    const cache = new Map();
    const components = files.filter((file) => file.startsWith(componentsRoot) && file.endsWith('.tsx')).flatMap((file) =>
      [...componentExports(file, load, cache)].map(([exportName, name]) => ({
        id: file + ':' + exportName,
        name,
        exportName,
        kind: 'component',
        group: file.slice(componentsRoot.length).split('/').slice(0, -1).map(title).join(' / ') || 'Shared',
        file,
        fixture: componentFixtures.get(file)?.has(exportName) ?? false,
        editable: !readonlyFiles.has(file),
      })),
    ).sort((a, b) => Number(b.fixture) - Number(a.fixture) || a.name.localeCompare(b.name));
    const revisionFiles = new Set(files);
    const pending = [tokenFile, 'ui-explorer/preview.tsx', 'ui-explorer/catalog.mjs',
      ...screens.filter((screen) => screen.fixture).map(({ file }) => file),
      ...components.filter((component) => component.fixture).map(({ file }) => file)];
    const visited = new Set();
    while (pending.length) {
      const file = pending.pop();
      if (visited.has(file)) continue;
      visited.add(file);
      const record = load(file);
      if (!record) continue;
      revisionFiles.add(file);
      pending.push(...sourceDependencies(file, record, load));
    }
    const sourceRevision = revision(JSON.stringify([...revisionFiles].sort().map((file) => [file, load(file).revision])));
    const colorSource = load(tokenFile);
    return { name: 'Xpeed', revision: sourceRevision, screens, components, files, tokenFile, tokenWrite: false,
      tokens: colorSource ? parseTokens(colorSource.content) : [] };
  }

  function save(file, expected, transform) {
    const original = locate(file);
    if (readonlyFiles.has(file)) fail(403, 'This source is read-only in UI Explorer.');
    const conflict = () => fail(409, 'This file changed in another session. Reload the source before saving.');
    if (original.revision !== expected) conflict();
    const content = transform(original.content);
    if (typeof content !== 'string' || Buffer.byteLength(content) > maxBytes ||
      content.includes('\0') || Buffer.from(content).toString('utf8') !== content) {
      fail(400, 'Source must be UTF-8 text under 1 MB.');
    }
    if (file.endsWith('.css')) {
      parseCss(content, file);
    } else {
      const ast = parseTs(file, content);
      if (ast.parseDiagnostics.length) {
        fail(422, 'Syntax error: ' + ts.flattenDiagnosticMessageText(ast.parseDiagnostics[0].messageText, ' '));
      }
      if (serverModule(ast)) fail(403, 'Server-only modules are outside the editable UI inventory.');
    }
    if (locate(file).revision !== expected) conflict();
    const backup = writeBackup(backupRoot, original);
    if (content !== original.content) {
      const temp = path.join(path.dirname(original.target), '.' + path.basename(file) + '.' + randomUUID() + '.tmp');
      try {
        fs.writeFileSync(temp, content, { flag: 'wx', mode: fs.statSync(original.target).mode & 0o777 });
        if (locate(file).revision !== expected) conflict();
        fs.renameSync(temp, original.target);
      } finally {
        if (statOrMissing(temp)) fs.unlinkSync(temp);
      }
    }
    return { file, content, revision: revision(content), backup: path.relative(root, backup).replaceAll('\\', '/') };
  }

  return { read, save, files: () => inventory((file) => sourceRecord(root, file)), catalog };
}
