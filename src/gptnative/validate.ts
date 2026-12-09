import ts from 'typescript';

/**
 * CF-09: статическая проверка сгенерированного кода (AST). НЕ заменяет изоляцию — это первая линия, отсекающая
 * заведомо недопустимое до запуска: чужие импорты, сеть, динамическое исполнение, доступ к глобалям, недетерминизм.
 */
export const ALLOWED_IMPORTS = new Set(['react', 'remotion', '@cf/kit']);
const FORBIDDEN_IDS = new Set([
  'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'Worker', 'SharedWorker', 'ServiceWorker', 'importScripts', 'eval', 'Function',
  'window', 'document', 'globalThis', 'self', 'top', 'parent', 'frames', 'process', 'require', 'module', 'exports', 'global', 'Buffer',
  'localStorage', 'sessionStorage', 'indexedDB', 'navigator', 'location', 'history', 'cookie', 'setTimeout', 'setInterval', 'requestAnimationFrame',
  'Reflect', 'Proxy', 'WebAssembly', 'Atomics', 'SharedArrayBuffer', 'postMessage', 'open', 'alert', 'confirm', 'prompt', 'Image', 'Audio', 'Blob', 'URL', 'FileReader',
]);
const FORBIDDEN_MEMBERS = new Set(['constructor', '__proto__', 'prototype', 'innerHTML', 'outerHTML', 'dangerouslySetInnerHTML', 'srcdoc', 'contentWindow', 'ownerDocument']);
const FORBIDDEN_JSX_TAGS = new Set(['script', 'iframe', 'object', 'embed', 'link', 'style', 'meta', 'base', 'form', 'audio', 'video', 'img', 'image', 'foreignObject', 'use', 'a']);
export const MAX_COMPONENT_CHARS = 24_000;

/** Индексы массивов: число, идентификатор (счётчик) или арифметика из них — без строк. */
function isNumeric(e: ts.Expression): boolean {
  if (ts.isNumericLiteral(e) || ts.isIdentifier(e)) return true;
  if (ts.isParenthesizedExpression(e)) return isNumeric(e.expression);
  if (ts.isPrefixUnaryExpression(e)) return isNumeric(e.operand);
  if (ts.isBinaryExpression(e)) return [ts.SyntaxKind.PlusToken, ts.SyntaxKind.MinusToken, ts.SyntaxKind.AsteriskToken, ts.SyntaxKind.PercentToken, ts.SyntaxKind.SlashToken].includes(e.operatorToken.kind) && isNumeric(e.left) && isNumeric(e.right);
  return false;
}

export interface AstReport { ok: boolean; errors: string[] }

export function validateComponent(code: string): AstReport {
  const errors: string[] = [];
  if (code.length > MAX_COMPONENT_CHARS) return { ok: false, errors: [`код длиннее ${MAX_COMPONENT_CHARS} символов`] };
  const sf = ts.createSourceFile('scene.tsx', code, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX);
  const diags = (sf as unknown as { parseDiagnostics?: ts.Diagnostic[] }).parseDiagnostics ?? [];
  for (const d of diags.slice(0, 3)) errors.push(`синтаксис: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
  let defaults = 0;
  // локально объявленные имена (top, open, history… как обычные переменные допустимы); запрещены только обращения к глобалям
  const declared = new Set<string>();
  const collect = (n: ts.Node): void => {
    if ((ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isBindingElement(n) || ts.isFunctionDeclaration(n) || ts.isImportSpecifier(n) || ts.isClassDeclaration(n)) && n.name && ts.isIdentifier(n.name)) declared.add(n.name.text);
    ts.forEachChild(n, collect);
  };
  collect(sf);
  const at = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const visit = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n)) {
      const spec = ts.isStringLiteral(n.moduleSpecifier) ? n.moduleSpecifier.text : '?';
      if (!ALLOWED_IMPORTS.has(spec)) errors.push(`строка ${at(n)}: импорт «${spec}» запрещён (разрешены: ${[...ALLOWED_IMPORTS].join(', ')})`);
    } else if (ts.isExportDeclaration(n) && n.moduleSpecifier) {
      errors.push(`строка ${at(n)}: реэкспорт из модуля запрещён`);
    } else if (ts.isCallExpression(n) && (n.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(n.expression) && n.expression.text === 'require'))) {
      errors.push(`строка ${at(n)}: динамический импорт/require запрещён`);
    } else if (ts.isIdentifier(n) && FORBIDDEN_IDS.has(n.text) && (!declared.has(n.text) || ['eval', 'Function', 'fetch', 'require', 'window', 'document', 'globalThis', 'process', 'XMLHttpRequest', 'WebSocket'].includes(n.text)) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) && !(ts.isPropertyAssignment(n.parent) && n.parent.name === n) && !ts.isJsxAttribute(n.parent)) {
      errors.push(`строка ${at(n)}: идентификатор «${n.text}» запрещён`);
    } else if (ts.isPropertyAccessExpression(n) && FORBIDDEN_MEMBERS.has(n.name.text)) {
      errors.push(`строка ${at(n)}: обращение к «.${n.name.text}» запрещено`);
    } else if (ts.isElementAccessExpression(n) && !isNumeric(n.argumentExpression)) {
      errors.push(`строка ${at(n)}: вычисляемое обращение к свойству по строке запрещено`);
    } else if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
      const tag = n.tagName.getText(sf);
      if (FORBIDDEN_JSX_TAGS.has(tag)) errors.push(`строка ${at(n)}: тег <${tag}> запрещён (внешние ресурсы и вставки недопустимы)`);
    } else if (ts.isJsxAttribute(n)) {
      const name = n.name.getText(sf);
      if (/^on[A-Z]/.test(name) || name === 'href' || name === 'xlinkHref' || name === 'src') errors.push(`строка ${at(n)}: атрибут ${name} запрещён`);
    } else if (ts.isStringLiteralLike(n) && /(?:https?:)?\/\/|url\(\s*['"]?(?!#)|data:|javascript:/i.test(n.text)) {
      errors.push(`строка ${at(n)}: внешняя ссылка или url() в строке запрещены`);
    } else if (ts.isNewExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'Date') {
      errors.push(`строка ${at(n)}: Date запрещён — время сцены даёт useScene()`);
    } else if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && ((n.expression.text === 'Math' && n.name.text === 'random') || (n.expression.text === 'Date' && n.name.text === 'now') || n.expression.text === 'performance')) {
      errors.push(`строка ${at(n)}: недетерминированный источник (${n.expression.text}.${n.name.text}) запрещён`);
    } else if (ts.isExportAssignment(n) || (ts.isFunctionDeclaration(n) && n.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword))) {
      defaults++;
    } else if (ts.isWhileStatement(n) || ts.isDoStatement(n) || (ts.isForStatement(n) && !n.condition)) {
      errors.push(`строка ${at(n)}: неограниченные циклы запрещены`);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (defaults !== 1) errors.push(`нужен ровно один export default компонента сцены (найдено ${defaults})`);
  return { ok: errors.length === 0, errors: [...new Set(errors)].slice(0, 12) };
}
