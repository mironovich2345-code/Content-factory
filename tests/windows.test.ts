import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PROJECT_ROOT } from '../src/config/env.js';

/**
 * Статическая проверка Windows-артефактов (запуск на Windows в CI недоступен).
 * Проверяет то, что чаще всего ломает скрипты: кодировку, окончания строк, синтаксис PS7 в PS 5.1.
 */

const read = (p: string) => readFileSync(path.join(PROJECT_ROOT, p));

describe('setup.cmd', () => {
  const raw = read('setup.cmd');
  const text = raw.toString('latin1');

  it('только ASCII и CRLF (cmd.exe)', () => {
    expect([...raw].every((b) => b < 128)).toBe(true);
    expect(text.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
  });

  it('запускает PowerShell-скрипт с обходом политики только для этого процесса', () => {
    expect(text).toContain('chcp 65001');
    expect(text).toContain('-ExecutionPolicy Bypass -File "%~dp0scripts\\setup\\setup.ps1"');
    expect(text).toContain('exit /b %ERRORLEVEL%');
  });
});

describe('scripts/setup/setup.ps1', () => {
  const raw = read('scripts/setup/setup.ps1');
  const body = raw.subarray(3).toString('utf8');

  it('UTF-8 с BOM (иначе Windows PowerShell 5.1 искажает кириллицу) и CRLF', () => {
    expect([...raw.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(body.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
  });

  it('нет синтаксиса, недоступного в PowerShell 5.1', () => {
    const code = body
      .split('\r\n')
      .filter((l) => !l.trim().startsWith('#'))
      .join('\n');
    expect(code).not.toMatch(/\?\?/); // null-coalescing
    expect(code).not.toMatch(/\s&&\s|\s\|\|\s/); // pipeline chain
    expect(code).not.toMatch(/\$\w+\s*\?\s*[^:]+:/); // ternary
  });

  it('устанавливает только после согласия, через официальные пакеты winget', () => {
    expect(body).toContain("Ask-YesNo 'Установить недостающие компоненты сейчас?'");
    for (const id of ['OpenJS.NodeJS.LTS', 'Python.Python.3.12', 'Gyan.FFmpeg', 'Git.Git']) expect(body).toContain(`'${id}'`);
    expect(body).toMatch(/--accept-package-agreements \| Out-Host/);
  });

  it('stdin в программы — без BOM; секреты в PowerShell не запрашиваются', () => {
    expect(body).toContain('New-Object System.Text.UTF8Encoding $false');
    expect(body).not.toMatch(/Read-Host\s+.*-AsSecureString/);
    expect(body).not.toMatch(/API_KEY|TOKEN=/);
  });

  it('npm вызывается как npm.cmd (не зависит от политики выполнения npm.ps1)', () => {
    expect(body).toContain('& npm.cmd ci');
    expect(body).not.toMatch(/^\s*npm\s/m);
  });

  it('скобки сбалансированы (вне строк и комментариев)', () => {
    const pairs: Record<string, string> = { '(': ')', '{': '}', '[': ']' };
    const stack: string[] = [];
    let i = 0;
    while (i < body.length) {
      const ch = body[i]!;
      if (ch === '#') {
        const j = body.indexOf('\n', i);
        i = j < 0 ? body.length : j;
        continue;
      }
      if (ch === "'" || ch === '"') {
        let j = i + 1;
        while (j < body.length && body[j] !== ch) j += body[j] === '`' && ch === '"' ? 2 : 1;
        i = j + 1;
        continue;
      }
      if (pairs[ch]) stack.push(pairs[ch]!);
      else if (Object.values(pairs).includes(ch)) expect(stack.pop()).toBe(ch);
      i++;
    }
    expect(stack).toEqual([]);
  });
});

describe('.gitattributes и README', () => {
  it('CRLF зафиксирован для скриптов Windows', () => {
    const ga = read('.gitattributes').toString();
    expect(ga).toMatch(/\*\.cmd text eol=crlf/);
    expect(ga).toMatch(/\*\.ps1 text eol=crlf/);
    // общее правило должно идти раньше: в .gitattributes более позднее правило переопределяет раннее
    expect(ga.indexOf('* text=auto')).toBeLessThan(ga.indexOf('*.cmd text eol=crlf'));
    expect(ga.indexOf('* text=auto')).toBeLessThan(ga.indexOf('*.ps1 text eol=crlf'));
  });

  it('все npm-команды из README существуют в package.json', () => {
    const readme = read('README.md').toString();
    const scripts = Object.keys(JSON.parse(read('package.json').toString()).scripts as Record<string, string>);
    const used = [...readme.matchAll(/npm run (?:-s )?([a-z:]+)/g)].map((m) => m[1]!);
    expect(used.length).toBeGreaterThan(5);
    for (const s of new Set(used)) expect(scripts).toContain(s);
  });

  it('README описывает запуск мастера одной командой', () => {
    expect(read('README.md').toString()).toContain('.\\setup.cmd');
  });
});
