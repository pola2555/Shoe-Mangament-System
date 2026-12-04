/*
 * CALLING A FUNCTION THAT DOES NOT EXIST.
 *
 * `fetchInvoice()` was called in PurchaseDetailPage and defined nowhere in the app. It
 * shipped, because an undefined identifier is a runtime ReferenceError, not a compile
 * error — `vite build` is perfectly happy with it. It sat inside a try/catch, so the
 * ReferenceError was caught and reported to the user as "duplicating the box failed",
 * while the duplicate sat in the database waiting for a manual page reload.
 *
 * That is the second time this class of bug has cost real time here; the first dropped
 * four imports and rendered a blank page. There is no ESLint in this project, so
 * nothing was watching for it. This watches for the one shape that bites:
 *
 *   a CALL of a bare identifier that is declared nowhere in its own file,
 *   is not imported, and is not a known global.
 *
 * DELIBERATELY CONSERVATIVE. It gathers every binding in the file regardless of scope,
 * so a name declared in some other function still counts as "known". That means it can
 * miss a genuine out-of-scope call — but it will not cry wolf, and a gate that cries
 * wolf gets switched off. Catching the obvious case every time is worth more than
 * catching every case sometimes.
 */
import { readFileSync, readdirSync, statSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { parse } from '@babel/parser';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, '..', 'src');

/** Browser, JS and build-time names that are never declared in a module. */
const GLOBALS = new Set([
  'window', 'document', 'console', 'navigator', 'location', 'history', 'screen',
  'globalThis', 'self', 'process', 'require', 'module', 'exports', 'import',
  'Math', 'JSON', 'Object', 'Array', 'String', 'Number', 'Boolean', 'Date', 'RegExp',
  'Function', 'Symbol', 'Proxy', 'Reflect', 'BigInt', 'Promise', 'Set', 'Map',
  'WeakMap', 'WeakSet', 'Error', 'TypeError', 'RangeError', 'SyntaxError',
  'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURIComponent',
  'decodeURIComponent', 'encodeURI', 'decodeURI', 'structuredClone', 'queueMicrotask',
  'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'requestAnimationFrame',
  'cancelAnimationFrame', 'fetch', 'alert', 'confirm', 'prompt', 'matchMedia',
  'localStorage', 'sessionStorage', 'indexedDB', 'crypto', 'atob', 'btoa',
  'FormData', 'Blob', 'File', 'FileReader', 'Image', 'Audio', 'URL', 'URLSearchParams',
  'AbortController', 'IntersectionObserver', 'ResizeObserver', 'MutationObserver',
  'TextEncoder', 'TextDecoder', 'CustomEvent', 'Event', 'EventSource', 'WebSocket',
  'Worker', 'BroadcastChannel', 'Notification', 'MediaRecorder', 'Intl', 'performance',
  'DataTransfer', 'Audio', 'HTMLElement', 'Node', 'DOMParser', 'XMLHttpRequest',
  // Typed arrays and buffers — ordinary globals, and the barcode/image code uses them.
  'ArrayBuffer', 'SharedArrayBuffer', 'DataView', 'Uint8Array', 'Uint8ClampedArray',
  'Uint16Array', 'Uint32Array', 'Int8Array', 'Int16Array', 'Int32Array',
  'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array',
]);

function walkFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walkFiles(full, out);
    else if (/\.(jsx?|mjs)$/.test(name)) out.push(full);
  }
  return out;
}

/** Every name a pattern binds: plain, destructured, defaulted, rest. */
function bindNames(node, into) {
  if (!node || typeof node !== 'object') return;
  switch (node.type) {
    case 'Identifier': into.add(node.name); break;
    case 'ObjectPattern': node.properties.forEach((p) => bindNames(p.value || p.argument, into)); break;
    case 'ArrayPattern': node.elements.forEach((e) => bindNames(e, into)); break;
    case 'AssignmentPattern': bindNames(node.left, into); break;
    case 'RestElement': bindNames(node.argument, into); break;
    default: break;
  }
}

/** Depth-first over every node, calling visit on each. */
function walkAst(node, visit) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { node.forEach((n) => walkAst(n, visit)); return; }
  if (typeof node.type === 'string') visit(node);
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'leadingComments' || key === 'trailingComments') continue;
    walkAst(node[key], visit);
  }
}

const problems = [];
const files = walkFiles(SRC);

for (const file of files) {
  let ast;
  try {
    ast = parse(readFileSync(file, 'utf8'), {
      sourceType: 'module',
      plugins: ['jsx'],
      errorRecovery: true,
    });
  } catch (e) {
    problems.push({ file, name: '(unparseable)', line: 0, why: e.message });
    continue;
  }

  const declared = new Set();
  const called = [];

  walkAst(ast.program, (n) => {
    switch (n.type) {
      case 'ImportDefaultSpecifier':
      case 'ImportNamespaceSpecifier':
      case 'ImportSpecifier':
        declared.add(n.local.name); break;
      case 'VariableDeclarator': bindNames(n.id, declared); break;
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        if (n.id) declared.add(n.id.name);
        n.params.forEach((p) => bindNames(p, declared));
        break;
      case 'ClassDeclaration':
      case 'ClassExpression':
        if (n.id) declared.add(n.id.name); break;
      case 'CatchClause': if (n.param) bindNames(n.param, declared); break;
      case 'ForOfStatement':
      case 'ForInStatement':
        if (n.left && n.left.type === 'VariableDeclaration') {
          n.left.declarations.forEach((d) => bindNames(d.id, declared));
        }
        break;
      case 'LabeledStatement': declared.add(n.label.name); break;
      case 'CallExpression':
      case 'NewExpression':
        if (n.callee && n.callee.type === 'Identifier') {
          called.push({ name: n.callee.name, line: n.callee.loc?.start.line || 0 });
        }
        break;
      default: break;
    }
  });

  for (const c of called) {
    if (declared.has(c.name) || GLOBALS.has(c.name)) continue;
    problems.push({ file, name: c.name, line: c.line, why: 'called but never declared or imported' });
  }
}

const rel = (f) => path.relative(path.join(HERE, '..', '..'), f).replace(/\\/g, '/');
const line = '='.repeat(60);

console.log('\nundefined calls');
console.log(line);
console.log(`  (${files.length} files parsed)`);

if (problems.length) {
  for (const p of problems) {
    console.log(`  FAIL  ${rel(p.file)}:${p.line}  ${p.name}() — ${p.why}`);
  }
  console.log(line);
  console.log(`${problems.length} FAILED\n`);
  process.exit(1);
}

console.log('  ok    every called identifier is declared, imported or a known global');
console.log(line);
console.log('all passed\n');
