/**
 * dsh-repo-memory - lib/symbols.js
 *
 * Zero-dependency symbol extraction for source files.
 * Pure function: extractSymbols(source, ext) -> [{ name, kind, line, signature }]
 *
 * Strategy: regex + line scanning over a "masked" copy of the source where
 * comment bodies and string contents are blanked out. Declarations that only
 * exist inside comments or string literals therefore cannot match.
 */

const MAX_SYMBOLS = 500;
const MAX_SIGNATURE = 200;

const KINDS = new Set([
  'function', 'class', 'method', 'interface', 'type', 'enum', 'const',
  'struct', 'trait', 'impl', 'mod', 'macro', 'var', 'other',
]);

const BACKTICK = String.fromCharCode(96);

/* ------------------------------------------------------------------------- */
/* Language specs: what starts a line comment, a block comment, a string.    */
/* strings are checked longest-first so triple quotes win over single ones.  */
/* ------------------------------------------------------------------------- */

const C_BLOCK = [['/*', '*/']];

const JS_STRINGS = [
  { open: BACKTICK, close: BACKTICK, multiline: true, escape: true },
  { open: '"', close: '"', multiline: false, escape: true },
  { open: "'", close: "'", multiline: false, escape: true },
];

const SPEC_JS = { line: ['//'], block: C_BLOCK, strings: JS_STRINGS };

const SPEC_GO = {
  line: ['//'],
  block: C_BLOCK,
  strings: [
    { open: BACKTICK, close: BACKTICK, multiline: true, escape: false },
    { open: '"', close: '"', multiline: false, escape: true },
    { open: "'", close: "'", multiline: false, escape: true },
  ],
};

const SPEC_RS = {
  line: ['//'],
  block: C_BLOCK,
  strings: [
    { open: '"', close: '"', multiline: false, escape: true },
    { open: "'", close: "'", multiline: false, escape: true, rustChar: true },
  ],
};

const SPEC_PY = {
  line: ['#'],
  block: [],
  strings: [
    { open: '"""', close: '"""', multiline: true, escape: false },
    { open: "'''", close: "'''", multiline: true, escape: false },
    { open: '"', close: '"', multiline: false, escape: true },
    { open: "'", close: "'", multiline: false, escape: true },
  ],
};

const SPEC_JAVA_LIKE = {
  line: ['//'],
  block: C_BLOCK,
  strings: [
    { open: '"""', close: '"""', multiline: true, escape: false },
    { open: '"', close: '"', multiline: false, escape: true },
    { open: "'", close: "'", multiline: false, escape: true },
  ],
};

const SPEC_CS = {
  line: ['//'],
  block: C_BLOCK,
  strings: [
    { open: '"""', close: '"""', multiline: true, escape: false },
    { open: '@"', close: '"', multiline: false, escape: false, doubled: true },
    { open: '"', close: '"', multiline: false, escape: true },
    { open: "'", close: "'", multiline: false, escape: true },
  ],
};

const SPEC_C = {
  line: ['//'],
  block: C_BLOCK,
  strings: [
    { open: '"', close: '"', multiline: false, escape: true },
    { open: "'", close: "'", multiline: false, escape: true },
  ],
};

const SPEC_RB = {
  line: ['#'],
  block: [],
  strings: [
    { open: '"', close: '"', multiline: false, escape: true },
    { open: "'", close: "'", multiline: false, escape: true },
  ],
};

const SPEC_PHP = {
  line: ['//', '#'],
  block: C_BLOCK,
  strings: [
    { open: '"', close: '"', multiline: false, escape: true },
    { open: "'", close: "'", multiline: false, escape: true },
  ],
};

const SPEC_SWIFT = {
  line: ['//'],
  block: C_BLOCK,
  strings: [
    { open: '"""', close: '"""', multiline: true, escape: true },
    { open: '"', close: '"', multiline: false, escape: true },
  ],
};

const SPEC_LUA = {
  line: ['--'],
  block: [['--[[', ']]']],
  strings: [
    { open: '[[', close: ']]', multiline: true, escape: false },
    { open: '"', close: '"', multiline: false, escape: true },
    { open: "'", close: "'", multiline: false, escape: true },
  ],
};

const SPEC_SH = {
  line: ['#'],
  block: [],
  strings: [
    { open: '"', close: '"', multiline: false, escape: true },
    { open: "'", close: "'", multiline: false, escape: false },
  ],
};

function rubyBlockComments(source) {
  return source.replace(/^=begin\b[\s\S]*?^=end\b[^\n]*/gm, (m) => m.replace(/[^\n]/g, ' '));
}

/* ------------------------------------------------------------------------- */
/* Masking                                                                   */
/* ------------------------------------------------------------------------- */

/** Closing slash of a regex literal on this line, or -1 (character classes respected). */
function regexEndLine(line, start) {
  let inClass = false;
  for (let k = start + 1; k < line.length; k++) {
    const c = line[k];
    if (c === '\\') { k++; continue; }
    if (c === '[') { inClass = true; continue; }
    if (c === ']') { inClass = false; continue; }
    if (c === '/' && !inClass) return k;
  }
  return -1;
}

function maskSource(source, spec) {
  const rawLines = source.split('\n');
  const masked = [];
  let blockEnd = null;
  let str = null;
  let lastCode = '';

  for (let raw = 0; raw < rawLines.length; raw++) {
    let line = rawLines[raw];
    if (line.endsWith('\r')) line = line.slice(0, -1);
    let out = '';
    let i = 0;

    while (i < line.length) {
      if (blockEnd) {
        const idx = line.indexOf(blockEnd, i);
        if (idx === -1) {
          out += ' '.repeat(line.length - i);
          i = line.length;
        } else {
          out += ' '.repeat(idx - i + blockEnd.length);
          i = idx + blockEnd.length;
          blockEnd = null;
        }
        continue;
      }

      if (str) {
        const close = str.close;
        let j = i;
        let closed = false;
        while (j < line.length) {
          if (str.doubled && line.startsWith(close + close, j)) {
            j += close.length * 2;
            continue;
          }
          if (str.escape && line[j] === '\\') {
            j += 2;
            continue;
          }
          if (line.startsWith(close, j)) {
            out += ' '.repeat(j - i) + close;
            j += close.length;
            str = null;
            closed = true;
            break;
          }
          j++;
        }
        if (!closed) {
          out += ' '.repeat(line.length - i);
          i = line.length;
          if (!str.multiline) str = null;
        } else {
          i = j;
        }
        continue;
      }

      let hit = false;

      for (const pair of spec.block) {
        if (line.startsWith(pair[0], i)) {
          out += ' '.repeat(pair[0].length);
          i += pair[0].length;
          blockEnd = pair[1];
          hit = true;
          break;
        }
      }
      if (hit) continue;

      for (const token of spec.line) {
        if (line.startsWith(token, i)) {
          out += ' '.repeat(line.length - i);
          i = line.length;
          hit = true;
          break;
        }
      }
      if (hit) continue;

      for (const s of spec.strings) {
        if (s.rustChar) {
          if (line[i] !== "'") continue;
          const m = /^'(?:\\.|[^'\\])'/.exec(line.slice(i));
          if (m) {
            out += ' '.repeat(m[0].length);
            i += m[0].length;
          } else {
            out += "'";
            i += 1;
          }
          hit = true;
          break;
        }
        if (line.startsWith(s.open, i)) {
          out += s.open;
          i += s.open.length;
          str = { close: s.close, multiline: !!s.multiline, escape: s.escape !== false, doubled: !!s.doubled };
          hit = true;
          break;
        }
      }
      if (hit) continue;

      // A regex literal is not code: /}/ or /['"]/ must not affect brace
      // depth or open a phantom string. Only slash in operand position counts.
      if (spec === SPEC_JS && line[i] === '/' && line[i + 1] !== '/' && line[i + 1] !== '*') {
        const trimmed = out.trimEnd();
        const prev = trimmed.slice(-1) || lastCode;
        const operand = !prev
          || /[=(:,![&|?{};+\-*%<>~^]/.test(prev)
          || /(?:^|\s)(?:return|typeof|case|in|of|delete|void|throw|new)$/.test(trimmed);
        const end = operand ? regexEndLine(line, i) : -1;
        if (end !== -1) {
          out += ' '.repeat(end - i + 1);
          i = end + 1;
          lastCode = '/';
          continue;
        }
      }

      out += line[i];
      if (line[i] !== ' ' && line[i] !== '\t') lastCode = line[i];
      i += 1;
    }

    masked.push(out);
  }

  return masked;
}

/* ------------------------------------------------------------------------- */
/* Small helpers                                                             */
/* ------------------------------------------------------------------------- */

function countChar(text, ch) {
  let n = 0;
  for (let i = 0; i < text.length; i++) if (text[i] === ch) n++;
  return n;
}

function bracketDelta(text) {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '(' || c === '[') n++;
    else if (c === ')' || c === ']') n--;
  }
  return n;
}

function collapse(text) {
  return text.replace(/\s+/g, ' ').trim();
}

function signatureAt(lines, masked, index) {
  let sig = collapse(lines[index] || '');
  let depth = bracketDelta(masked[index] || '');
  let j = index + 1;
  while (depth > 0 && j < lines.length && j <= index + 3) {
    const next = collapse(lines[j] || '');
    sig = sig ? sig + ' ' + next : next;
    depth += bracketDelta(masked[j] || '');
    j++;
  }
  return sig.slice(0, MAX_SIGNATURE);
}

function createContext(source, masked, allowDollar = true) {
  const lines = source.split('\n').map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l));
  const depths = [];
  let depth = 0;
  for (const line of masked) {
    depths.push(depth);
    depth += countChar(line, '{') - countChar(line, '}');
    if (depth < 0) depth = 0;
  }

  const symbols = [];
  const push = (name, kind, index) => {
    if (!name || symbols.length >= MAX_SYMBOLS) return;
    if (!(allowDollar ? /^[\p{ID_Start}_$][\p{ID_Continue}$]*$/u : /^[\p{ID_Start}_][\p{ID_Continue}]*$/u).test(name)) return;
    if (!KINDS.has(kind)) kind = 'other';
    symbols.push({
      name,
      kind,
      line: index + 1,
      signature: signatureAt(lines, masked, index),
    });
  };

  return { lines, masked, depths, symbols, push };
}

function stripLeadingAnnotations(line) {
  let s = line;
  for (;;) {
    const m = /^\s*@[A-Za-z_$][\w$.]*(?:\s*\([^()]*\))?\s+/.exec(s);
    if (!m) break;
    s = s.slice(m[0].length);
  }
  return s;
}

const JS_RESERVED = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'do', 'else',
  'try', 'finally', 'with', 'new', 'delete', 'typeof', 'void', 'in', 'of',
  'await', 'yield', 'super', 'this',
]);

const C_STMT = new Set([
  'if', 'else', 'for', 'while', 'switch', 'case', 'return', 'sizeof', 'new',
  'delete', 'throw', 'try', 'catch', 'goto', 'do', 'using', 'namespace',
  'template', 'typedef', 'operator',
]);

const JAVA_STMT = new Set([
  'if', 'else', 'for', 'while', 'switch', 'return', 'throw', 'new', 'do',
  'try', 'catch', 'finally', 'assert', 'synchronized', 'this', 'super',
]);

const CS_STMT = new Set([
  'if', 'else', 'for', 'foreach', 'while', 'switch', 'return', 'throw', 'new',
  'do', 'try', 'catch', 'finally', 'using', 'lock', 'yield', 'await', 'this',
  'base', 'checked', 'unchecked', 'fixed', 'nameof', 'typeof', 'sizeof',
]);

const KT_STMT = new Set(['if', 'else', 'for', 'while', 'when', 'return', 'throw', 'try', 'catch', 'finally', 'do', 'is', 'as', 'in', 'object']);

/* ------------------------------------------------------------------------- */
/* JavaScript / TypeScript                                                   */
/* ------------------------------------------------------------------------- */

function extractJs(ctx) {
  const { masked, depths } = ctx;
  const classDepths = [];

  for (let i = 0; i < masked.length; i++) {
    const raw = masked[i];
    if (!raw.trim()) continue;
    const d = depths[i];
    while (classDepths.length && d < classDepths[classDepths.length - 1]) classDepths.pop();

    let m;
    if ((m = /^\s*(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:abstract\s+)?class\s+([\p{ID_Start}_$][\p{ID_Continue}$]*)/u.exec(raw))) {
      ctx.push(m[1], 'class', i);
      classDepths.push(d + 1);
      continue;
    }
    if ((m = /^\s*(?:export\s+)?(?:declare\s+)?interface\s+([\p{ID_Start}_$][\p{ID_Continue}$]*)/u.exec(raw))) {
      ctx.push(m[1], 'interface', i);
      continue;
    }
    if ((m = /^\s*(?:export\s+)?(?:declare\s+)?type\s+([\p{ID_Start}_$][\p{ID_Continue}$]*)\s*(?:<[^=]*>)?\s*=/u.exec(raw))) {
      ctx.push(m[1], 'type', i);
      continue;
    }
    if ((m = /^\s*(?:export\s+)?(?:declare\s+)?(?:const\s+)?enum\s+([\p{ID_Start}_$][\p{ID_Continue}$]*)/u.exec(raw))) {
      ctx.push(m[1], 'enum', i);
      continue;
    }
    if ((m = /^\s*(?:export\s+)?(?:declare\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([\p{ID_Start}_$][\p{ID_Continue}$]*)/u.exec(raw))) {
      ctx.push(m[1], 'function', i);
      continue;
    }
    if ((m = /^\s*(?:export\s+)?(?:declare\s+)?(?:const|let|var)\s+([\p{ID_Start}_$][\p{ID_Continue}$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|[\p{ID_Start}_$][\p{ID_Continue}$]*\s*=>)/u.exec(raw))) {
      ctx.push(m[1], 'function', i);
      continue;
    }

    if (classDepths.length && d === classDepths[classDepths.length - 1]) {
      if ((m = /^\s+(?:(?:public|private|protected|static|async|readonly|abstract|override|declare|accessor)\s+)*(?:get\s+|set\s+)?#?([\p{ID_Start}_$][\p{ID_Continue}$]*)\s*(?:<[^>]*>)?\s*\([^)]*\)\s*(?::\s*[^{;]+)?\{(?:[^{}]*\})?\s*$/u.exec(raw))) {
        if (!JS_RESERVED.has(m[1])) {
          ctx.push(m[1], 'method', i);
          continue;
        }
      }
      if ((m = /^\s+(?:(?:public|private|protected|static|async|readonly|abstract|override|declare)\s+)*#?([\p{ID_Start}_$][\p{ID_Continue}$]*)\s*(?::[^=;]+)?=\s*(?:async\s+)?(?:\([^)]*\)|[\p{ID_Start}_$][\p{ID_Continue}$]*)\s*=>/u.exec(raw))) {
        ctx.push(m[1], 'method', i);
        continue;
      }
    }

    if ((m = /^\s*(?:export\s+)?(?:declare\s+)?(?:namespace|module)\s+([\p{ID_Start}_$][\p{ID_Continue}$]*)/u.exec(raw))) {
      ctx.push(m[1], 'mod', i);
      continue;
    }
    if ((m = /^\s*(?:export\s+)?(?:declare\s+)?(const|let|var)\s+([\p{ID_Start}_$][\p{ID_Continue}$]*)/u.exec(raw))) {
      ctx.push(m[2], m[1] === 'const' ? 'const' : 'var', i);
      continue;
    }
  }
}

/* ------------------------------------------------------------------------- */
/* Python                                                                    */
/* ------------------------------------------------------------------------- */

function extractPy(ctx) {
  const stack = [];

  for (let i = 0; i < ctx.masked.length; i++) {
    const raw = ctx.masked[i];
    const line = raw.trim();
    if (!line) continue;
    const indent = raw.length - raw.trimStart().length;
    while (stack.length && indent <= stack[stack.length - 1].indent) stack.pop();

    let m;
    if ((m = /^class\s+([\p{L}_][\p{L}\p{N}_]*)/u.exec(line))) {
      ctx.push(m[1], 'class', i);
      stack.push({ indent, kind: 'class' });
      continue;
    }
    if ((m = /^(?:async\s+)?def\s+([\p{L}_][\p{L}\p{N}_]*)/u.exec(line))) {
      const parent = stack[stack.length - 1];
      const kind = parent && parent.kind === 'class' ? 'method' : 'function';
      ctx.push(m[1], kind, i);
      stack.push({ indent, kind: 'def' });
      continue;
    }
    if (indent === 0) {
      if ((m = /^([A-Z][A-Z0-9_]*)\s*(?::[^=]+)?=/.exec(line))) {
        ctx.push(m[1], 'const', i);
        continue;
      }
      if ((m = /^(__all__)\s*=/.exec(line))) {
        ctx.push(m[1], 'var', i);
        continue;
      }
    }
  }
}

/* ------------------------------------------------------------------------- */
/* Go                                                                        */
/* ------------------------------------------------------------------------- */

function extractGo(ctx) {
  let blockKind = null;
  let blockParen = 0;

  for (let i = 0; i < ctx.masked.length; i++) {
    const raw = ctx.masked[i];
    const line = raw.trim();
    if (!line) continue;

    if (blockKind) {
      if (!/^\)/.test(line)) {
        const m = /^([A-Za-z_]\w*)\b/.exec(line);
        if (m) ctx.push(m[1], blockKind, i);
      }
      blockParen += countChar(raw, '(') - countChar(raw, ')');
      if (blockParen <= 0) blockKind = null;
      continue;
    }

    if (/^const\s*\(/.test(line)) {
      blockKind = 'const';
      blockParen = countChar(raw, '(') - countChar(raw, ')');
      continue;
    }
    if (/^var\s*\(/.test(line)) {
      blockKind = 'var';
      blockParen = countChar(raw, '(') - countChar(raw, ')');
      continue;
    }

    let m;
    if ((m = /^func\s*\(\s*[^)]*\)\s*([A-Za-z_]\w*)/.exec(line))) {
      ctx.push(m[1], 'method', i);
      continue;
    }
    if ((m = /^func\s+([A-Za-z_]\w*)/.exec(line))) {
      ctx.push(m[1], 'function', i);
      continue;
    }
    if ((m = /^type\s+([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s+struct\b/.exec(line))) {
      ctx.push(m[1], 'struct', i);
      continue;
    }
    if ((m = /^type\s+([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s+interface\b/.exec(line))) {
      ctx.push(m[1], 'interface', i);
      continue;
    }
    if ((m = /^type\s+([A-Za-z_]\w*)/.exec(line))) {
      ctx.push(m[1], 'type', i);
      continue;
    }
    if ((m = /^package\s+([A-Za-z_]\w*)/.exec(line))) {
      ctx.push(m[1], 'mod', i);
      continue;
    }
    if ((m = /^const\s+([A-Za-z_]\w*)/.exec(line))) {
      ctx.push(m[1], 'const', i);
      continue;
    }
    if ((m = /^var\s+([A-Za-z_]\w*)/.exec(line))) {
      ctx.push(m[1], 'var', i);
      continue;
    }
  }
}

/* ------------------------------------------------------------------------- */
/* Rust                                                                      */
/* ------------------------------------------------------------------------- */

function extractRust(ctx) {
  const containers = [];
  const pub = '(?:pub(?:\\s*\\([^)]*\\))?\\s+)?';

  for (let i = 0; i < ctx.masked.length; i++) {
    const raw = ctx.masked[i];
    const line = raw.trim();
    if (!line) continue;
    const d = ctx.depths[i];
    while (containers.length && d < containers[containers.length - 1]) containers.pop();

    let m;
    if ((m = /^(?:unsafe\s+)?impl(?:<[^>]*>)?\s+(.+?)(?:\s*\{)?$/.exec(line))) {
      const rest = m[1];
      let name = '';
      const forMatch = /\bfor\s+([A-Za-z_]\w*)/.exec(rest);
      if (forMatch) name = forMatch[1];
      else {
        const first = /^([A-Za-z_]\w*)/.exec(rest);
        if (first) name = first[1];
      }
      if (name) ctx.push(name, 'impl', i);
      containers.push(d + 1);
      continue;
    }
    if ((m = new RegExp('^' + pub + 'struct\\s+([A-Za-z_]\\w*)').exec(line))) {
      ctx.push(m[1], 'struct', i);
      continue;
    }
    if ((m = new RegExp('^' + pub + 'enum\\s+([A-Za-z_]\\w*)').exec(line))) {
      ctx.push(m[1], 'enum', i);
      continue;
    }
    if ((m = new RegExp('^' + pub + '(?:unsafe\\s+)?trait\\s+([A-Za-z_]\\w*)').exec(line))) {
      ctx.push(m[1], 'trait', i);
      containers.push(d + 1);
      continue;
    }
    if ((m = new RegExp('^' + pub + 'mod\\s+([A-Za-z_]\\w*)').exec(line))) {
      ctx.push(m[1], 'mod', i);
      continue;
    }
    if ((m = new RegExp('^' + pub + 'type\\s+([A-Za-z_]\\w*)').exec(line))) {
      ctx.push(m[1], 'type', i);
      continue;
    }
    if ((m = /^macro_rules!\s*([A-Za-z_]\w*)/.exec(line))) {
      ctx.push(m[1], 'macro', i);
      continue;
    }
    if ((m = new RegExp('^' + pub + 'const\\s+([A-Za-z_]\\w*)\\s*:').exec(line))) {
      ctx.push(m[1], 'const', i);
      continue;
    }
    if ((m = new RegExp('^' + pub + 'static\\s+(?:mut\\s+)?([A-Za-z_]\\w*)').exec(line))) {
      ctx.push(m[1], 'var', i);
      continue;
    }
    if ((m = new RegExp('^' + pub + '(?:const\\s+)?(?:async\\s+)?(?:unsafe\\s+)?(?:extern\\s+(?:"[^"]*"|\\S+)\\s+)?fn\\s+([A-Za-z_]\\w*)').exec(line))) {
      const inside = containers.length > 0 && d >= containers[containers.length - 1];
      ctx.push(m[1], inside ? 'method' : 'function', i);
      continue;
    }
  }
}

/* ------------------------------------------------------------------------- */
/* Java                                                                      */
/* ------------------------------------------------------------------------- */

function extractJava(ctx) {
  for (let i = 0; i < ctx.masked.length; i++) {
    const raw = stripLeadingAnnotations(ctx.masked[i]);
    const line = raw.trim();
    if (!line) continue;

    let m;
    if ((m = /^(?:(?:public|protected|private|static|final|abstract|sealed|non-sealed|strictfp)\s+)*(class|interface|enum|record)\s+([A-Za-z_$][\w$]*)/.exec(line))) {
      const kind = m[1] === 'interface' ? 'interface' : m[1] === 'enum' ? 'enum' : 'class';
      ctx.push(m[2], kind, i);
      continue;
    }
    if ((m = /^(?:public|private|protected)\s+([A-Z][\w$]*)\s*\([^)]*\)\s*(?:throws\s+[^{]+)?(?:\{|$)/.exec(line))) {
      ctx.push(m[1], 'method', i);
      continue;
    }
    if ((m = /^(?:(?:public|protected|private|static|final|abstract|synchronized|native|default|strictfp)\s+)*(?:<[^>]+>\s+)?([A-Za-z_$][\w$]*(?:\s*<[^;{}()]*>)?(?:\[\])*)\s+([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?:throws\s+[^{]+)?(?:\{|;|$)/.exec(line))) {
      if (!JAVA_STMT.has(m[1]) && !JAVA_STMT.has(m[2])) {
        ctx.push(m[2], 'method', i);
        continue;
      }
    }
  }
}

/* ------------------------------------------------------------------------- */
/* Kotlin                                                                    */
/* ------------------------------------------------------------------------- */

function extractKotlin(ctx) {
  const bodies = [];

  for (let i = 0; i < ctx.masked.length; i++) {
    const raw = stripLeadingAnnotations(ctx.masked[i]);
    const line = raw.trim();
    if (!line) continue;
    const d = ctx.depths[i];
    while (bodies.length && d < bodies[bodies.length - 1]) bodies.pop();

    let m;
    if ((m = /^(?:[a-z]+\s+)*enum\s+class\s+([A-Za-z_]\w*)/.exec(line))) {
      ctx.push(m[1], 'enum', i);
      bodies.push(d + 1);
      continue;
    }
    if ((m = /^(?:(?:public|private|protected|internal|open|final|abstract|sealed|data|value|annotation|inner|expect|actual)\s+)*(class|interface|object)\s+([A-Za-z_]\w*)/.exec(line))) {
      const kind = m[1] === 'interface' ? 'interface' : 'class';
      ctx.push(m[2], kind, i);
      bodies.push(d + 1);
      continue;
    }
    if ((m = /^(?:(?:public|private|protected|internal|open|final|abstract|sealed|override|suspend|inline|operator|infix|external|tailrec)\s+)*fun\s+(?:<[^>]*>\s*)?(?:(?:[A-Za-z_][\w.<>?, ]*)\.)?([A-Za-z_]\w*)\s*\(/.exec(line))) {
      const inside = bodies.length > 0 && d >= bodies[bodies.length - 1];
      ctx.push(m[1], inside ? 'method' : 'function', i);
      continue;
    }
    if (d === 0) {
      if ((m = /^(?:(?:public|private|protected|internal|override|open|final|const|lateinit)\s+)*(val|var)\s+([A-Za-z_]\w*)/.exec(line))) {
        ctx.push(m[2], m[1] === 'val' ? 'const' : 'var', i);
        continue;
      }
    }
  }
}

/* ------------------------------------------------------------------------- */
/* C#                                                                        */
/* ------------------------------------------------------------------------- */

function extractCSharp(ctx) {
  for (let i = 0; i < ctx.masked.length; i++) {
    const raw = stripLeadingAnnotations(ctx.masked[i]);
    const line = raw.trim();
    if (!line) continue;

    let m;
    if ((m = /^(?:(?:public|private|protected|internal|static|sealed|abstract|partial|file|unsafe|new)\s+)*(class|interface|struct|enum|record(?:\s+class|\s+struct)?)\s+([A-Za-z_]\w*)/.exec(line))) {
      const keyword = m[1];
      const kind = keyword === 'interface' ? 'interface'
        : keyword === 'struct' || keyword === 'record struct' ? 'struct'
          : keyword === 'enum' ? 'enum' : 'class';
      ctx.push(m[2], kind, i);
      continue;
    }
    if ((m = /^(?:(?:public|private|protected|internal|static|virtual|override|abstract|sealed|async|extern|unsafe|new|partial|readonly)\s+)*(?:<[^>]+>\s+)?([A-Za-z_][\w<>\[\],.?]*)\s+([A-Za-z_]\w*)\s*\([^;{]*\)\s*(?:where\s+[^{]+)?(?:\{|=>|$)/.exec(line))) {
      if (!CS_STMT.has(m[1]) && !CS_STMT.has(m[2])) {
        ctx.push(m[2], 'method', i);
        continue;
      }
    }
    if ((m = /^(?:public|private|protected|internal)\s+([A-Z]\w*)\s*\([^)]*\)\s*(?::\s*(?:base|this)\s*\([^)]*\))?\s*(?:\{|=>|$)/.exec(line))) {
      ctx.push(m[1], 'method', i);
      continue;
    }
    if ((m = /^(?:(?:public|private|protected|internal|static|virtual|override|abstract|required|readonly|new)\s+)+([A-Za-z_][\w<>\[\],.?]*)\s+([A-Za-z_]\w*)\s*\{\s*(?:get|set|init|=>)/.exec(line))) {
      ctx.push(m[2], 'var', i);
      continue;
    }
    if ((m = /^namespace\s+([A-Za-z_]\w*)/.exec(line))) {
      ctx.push(m[1], 'mod', i);
      continue;
    }
  }
}

/* ------------------------------------------------------------------------- */
/* C / C++                                                                   */
/* ------------------------------------------------------------------------- */

const C_FUNC_RE = /^(?:(?:static|inline|extern|virtual|explicit|constexpr|consteval|friend|unsigned|signed|const|volatile|register|long|short|auto|void|int|char|float|double|bool|size_t|struct|enum|class|typename)\s+)*([A-Za-z_][\w:<>,\*&\s]*?)\s+[\*&]*([A-Za-z_]\w*(?:::[A-Za-z_]\w*)*)\s*\([^;{}]*\)\s*(?:const\s*)?(?:noexcept(?:\([^)]*\))?\s*)?(?:override\s*)?(?:final\s*)?(?:->\s*[^{;]+)?(?:\{|;|$)/;

function extractC(ctx) {
  const bodies = [];

  for (let i = 0; i < ctx.masked.length; i++) {
    const line = ctx.masked[i].trim();
    if (!line) continue;
    const d = ctx.depths[i];
    while (bodies.length && d < bodies[bodies.length - 1]) bodies.pop();

    let m;
    if ((m = /^#\s*define\s+([A-Za-z_]\w*)/.exec(line))) {
      ctx.push(m[1], 'macro', i);
      continue;
    }
    if ((m = /^(?:template\s*<[^>]*>\s*)?(?:typedef\s+)?(class|struct|enum(?:\s+class)?|union)\s+([A-Za-z_]\w*)/.exec(line))) {
      const kind = m[1].startsWith('enum') ? 'enum' : m[1] === 'class' ? 'class' : 'struct';
      ctx.push(m[2], kind, i);
      bodies.push(d + 1);
      continue;
    }
    if ((m = /^namespace\s+([A-Za-z_]\w*)/.exec(line))) {
      ctx.push(m[1], 'mod', i);
      continue;
    }
    if ((m = C_FUNC_RE.exec(line))) {
      const first = m[1].replace(/[*&\s].*$/, '');
      if (C_STMT.has(first)) continue;
      const qualified = m[2].includes('::');
      const name = m[2].split('::').pop();
      const inside = bodies.length > 0 && d >= bodies[bodies.length - 1];
      ctx.push(name, qualified || inside ? 'method' : 'function', i);
      continue;
    }
  }
}

/* ------------------------------------------------------------------------- */
/* Ruby                                                                      */
/* ------------------------------------------------------------------------- */

function extractRuby(ctx) {
  const stack = [];

  for (let i = 0; i < ctx.masked.length; i++) {
    const raw = ctx.masked[i];
    const line = raw.trim();
    if (!line) continue;
    const indent = raw.length - raw.trimStart().length;
    while (stack.length && indent <= stack[stack.length - 1].indent) stack.pop();

    let m;
    if ((m = /^(class|module)\s+([A-Z]\w*(?:::\w+)*)/.exec(line))) {
      ctx.push(m[2], m[1] === 'module' ? 'mod' : 'class', i);
      stack.push({ indent, kind: m[1] });
      continue;
    }
    if ((m = /^def\s+(?:self\.)?([A-Za-z_]\w*[?!=]?)/.exec(line))) {
      const parent = stack[stack.length - 1];
      const kind = parent && (parent.kind === 'class' || parent.kind === 'module') ? 'method' : 'function';
      ctx.push(m[1], kind, i);
      stack.push({ indent, kind: 'def' });
      continue;
    }
    if (indent === 0 && (m = /^([A-Z][A-Z0-9_]*)\s*=/.exec(line))) {
      ctx.push(m[1], 'const', i);
      continue;
    }
  }
}

/* ------------------------------------------------------------------------- */
/* PHP                                                                       */
/* ------------------------------------------------------------------------- */

function extractPhp(ctx) {
  const bodies = [];

  for (let i = 0; i < ctx.masked.length; i++) {
    const line = ctx.masked[i].trim();
    if (!line) continue;
    const d = ctx.depths[i];
    while (bodies.length && d < bodies[bodies.length - 1]) bodies.pop();

    let m;
    if ((m = /^(?:(?:abstract|final|readonly)\s+)*(class|interface|trait|enum)\s+([A-Za-z_]\w*)/.exec(line))) {
      const kind = m[1] === 'interface' ? 'interface' : m[1] === 'trait' ? 'trait' : m[1] === 'enum' ? 'enum' : 'class';
      ctx.push(m[2], kind, i);
      bodies.push(d + 1);
      continue;
    }
    if ((m = /^(?:(?:public|protected|private|static|abstract|final)\s+)*function\s*&?\s*([A-Za-z_]\w*)\s*\(/.exec(line))) {
      const inside = bodies.length > 0 && d >= bodies[bodies.length - 1];
      ctx.push(m[1], inside ? 'method' : 'function', i);
      continue;
    }
    if ((m = /^(?:(?:public|protected|private)\s+)?const\s+([A-Za-z_]\w*)/.exec(line))) {
      ctx.push(m[1], 'const', i);
      continue;
    }
    if ((m = /^namespace\s+([A-Za-z_]\w*)/.exec(line))) {
      ctx.push(m[1], 'mod', i);
      continue;
    }
  }
}

/* ------------------------------------------------------------------------- */
/* Swift                                                                     */
/* ------------------------------------------------------------------------- */

function extractSwift(ctx) {
  const bodies = [];

  for (let i = 0; i < ctx.masked.length; i++) {
    const raw = stripLeadingAnnotations(ctx.masked[i]);
    const line = raw.trim();
    if (!line) continue;
    const d = ctx.depths[i];
    while (bodies.length && d < bodies[bodies.length - 1]) bodies.pop();

    let m;
    if ((m = /^(?:(?:public|private|fileprivate|internal|open|final|indirect)\s+)*(class|struct|enum|protocol|extension)\s+([A-Za-z_]\w*)/.exec(line))) {
      const kind = m[1] === 'struct' ? 'struct' : m[1] === 'enum' ? 'enum' : m[1] === 'protocol' ? 'interface' : m[1] === 'extension' ? 'other' : 'class';
      ctx.push(m[2], kind, i);
      bodies.push(d + 1);
      continue;
    }
    if ((m = /^(?:(?:public|private|fileprivate|internal|open|static|class|final|override|mutating|nonmutating|convenience|required|async|throws|rethrows|unsafe)\s+)*func\s+([A-Za-z_]\w*)\s*(?:<[^>]*>)?\s*\(/.exec(line))) {
      const inside = bodies.length > 0 && d >= bodies[bodies.length - 1];
      ctx.push(m[1], inside ? 'method' : 'function', i);
      continue;
    }
    if ((m = /^(?:(?:public|private|fileprivate|internal|convenience|required|override)\s+)*init[?!]?\s*\(/.exec(line))) {
      ctx.push('init', 'method', i);
      continue;
    }
    if (d === 0) {
      if ((m = /^(?:(?:public|private|fileprivate|internal|static|let|var|weak|unowned|lazy)\s+)*(let|var)\s+([A-Za-z_]\w*)/.exec(line))) {
        ctx.push(m[2], m[1] === 'let' ? 'const' : 'var', i);
        continue;
      }
      if ((m = /^typealias\s+([A-Za-z_]\w*)/.exec(line))) {
        ctx.push(m[1], 'type', i);
        continue;
      }
    }
  }
}

/* ------------------------------------------------------------------------- */
/* Scala                                                                     */
/* ------------------------------------------------------------------------- */

function extractScala(ctx) {
  const bodies = [];

  for (let i = 0; i < ctx.masked.length; i++) {
    const line = ctx.masked[i].trim();
    if (!line) continue;
    const d = ctx.depths[i];
    while (bodies.length && d < bodies[bodies.length - 1]) bodies.pop();

    let m;
    if ((m = /^(?:(?:private|protected|final|sealed|abstract|implicit|case|open|inline|transparent)\s+)*(class|object|trait|enum)\s+([A-Za-z_]\w*)/.exec(line))) {
      const kind = m[1] === 'trait' ? 'trait' : m[1] === 'enum' ? 'enum' : 'class';
      ctx.push(m[2], kind, i);
      bodies.push(d + 1);
      continue;
    }
    if ((m = /^(?:(?:private|protected|final|sealed|abstract|implicit|override|inline|transparent)\s+)*def\s+([A-Za-z_]\w*)/.exec(line))) {
      const inside = bodies.length > 0 && d >= bodies[bodies.length - 1];
      ctx.push(m[1], inside ? 'method' : 'function', i);
      continue;
    }
    if (d === 0) {
      if ((m = /^(?:(?:private|protected|final|implicit|lazy|override)\s+)*(val|var)\s+([A-Za-z_]\w*)/.exec(line))) {
        ctx.push(m[2], m[1] === 'val' ? 'const' : 'var', i);
        continue;
      }
    }
  }
}

/* ------------------------------------------------------------------------- */
/* Lua                                                                       */
/* ------------------------------------------------------------------------- */

function extractLua(ctx) {
  for (let i = 0; i < ctx.masked.length; i++) {
    const line = ctx.masked[i].trim();
    if (!line) continue;

    let m;
    if ((m = /^(?:local\s+)?function\s+([A-Za-z_]\w*(?:[.:][A-Za-z_]\w*)*)\s*\(/.exec(line))) {
      const parts = m[1].split(/[.:]/);
      const name = parts.pop();
      ctx.push(name, parts.length ? 'method' : 'function', i);
      continue;
    }
    if ((m = /^([A-Za-z_]\w*)[.:]([A-Za-z_]\w*)\s*=\s*function\s*\(/.exec(line))) {
      ctx.push(m[2], 'method', i);
      continue;
    }
    if ((m = /^([A-Za-z_]\w*)\s*=\s*function\s*\(/.exec(line))) {
      ctx.push(m[1], 'function', i);
      continue;
    }
    if ((m = /^local\s+([A-Za-z_]\w*)\s*=/.exec(line))) {
      ctx.push(m[1], 'var', i);
      continue;
    }
  }
}

/* ------------------------------------------------------------------------- */
/* Shell                                                                     */
/* ------------------------------------------------------------------------- */

function extractShell(ctx) {
  for (let i = 0; i < ctx.masked.length; i++) {
    const line = ctx.masked[i].trim();
    if (!line) continue;

    let m;
    if ((m = /^function\s+([A-Za-z_][\w-]*)/.exec(line))) {
      ctx.push(m[1], 'function', i);
      continue;
    }
    if ((m = /^([A-Za-z_][\w-]*)\s*\(\s*\)/.exec(line))) {
      if (!C_STMT.has(m[1]) && m[1] !== 'function') ctx.push(m[1], 'function', i);
      continue;
    }
    if ((m = /^(?:local|declare|readonly|export|typeset)\s+(?:-\w+\s+)*([A-Za-z_]\w*)/.exec(line))) {
      ctx.push(m[1], 'var', i);
      continue;
    }
    if ((m = /^([A-Z][A-Z0-9_]*)="/.exec(line))) {
      ctx.push(m[1], 'const', i);
      continue;
    }
  }
}

/* ------------------------------------------------------------------------- */
/* Registry                                                                  */
/* ------------------------------------------------------------------------- */

const ROUTES = {
  '.js': 'js', '.jsx': 'js', '.mjs': 'js', '.cjs': 'js',
  '.ts': 'js', '.tsx': 'js',
  '.py': 'py', '.pyi': 'py',
  '.go': 'go',
  '.rs': 'rs',
  '.java': 'java',
  '.kt': 'kt', '.kts': 'kt',
  '.cs': 'cs',
  '.c': 'c', '.h': 'c', '.cpp': 'c', '.cc': 'c', '.cxx': 'c',
  '.hpp': 'c', '.hh': 'c', '.hxx': 'c',
  '.rb': 'rb',
  '.php': 'php',
  '.swift': 'swift',
  '.scala': 'scala', '.sc': 'scala',
  '.lua': 'lua',
  '.sh': 'sh', '.bash': 'sh', '.zsh': 'sh',
};

const SPECS = {
  js: SPEC_JS,
  py: SPEC_PY,
  go: SPEC_GO,
  rs: SPEC_RS,
  java: SPEC_JAVA_LIKE,
  kt: SPEC_JAVA_LIKE,
  cs: SPEC_CS,
  c: SPEC_C,
  rb: SPEC_RB,
  php: SPEC_PHP,
  swift: SPEC_SWIFT,
  scala: SPEC_JAVA_LIKE,
  lua: SPEC_LUA,
  sh: SPEC_SH,
};

const EXTRACTORS = {
  js: extractJs,
  py: extractPy,
  go: extractGo,
  rs: extractRust,
  java: extractJava,
  kt: extractKotlin,
  cs: extractCSharp,
  c: extractC,
  rb: extractRuby,
  php: extractPhp,
  swift: extractSwift,
  scala: extractScala,
  lua: extractLua,
  sh: extractShell,
};

/**
 * Extract declarations from a source file.
 *
 * @param {string} source file contents
 * @param {string} ext lowercase extension including the dot, e.g. ".ts"
 * @returns {Array<{ name: string, kind: string, line: number, signature: string }>}
 */
export function extractSymbols(source, ext) {
  if (typeof source !== 'string' || source.length === 0) return [];
  const key = typeof ext === 'string' ? ext.toLowerCase() : '';
  const lang = ROUTES[key];
  if (!lang) return [];

  let text = source;
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (lang === 'rb') text = rubyBlockComments(text);

  const masked = maskSource(text, SPECS[lang]);
  const ctx = createContext(text, masked, lang !== 'py');
  EXTRACTORS[lang](ctx);
  return ctx.symbols;
}
