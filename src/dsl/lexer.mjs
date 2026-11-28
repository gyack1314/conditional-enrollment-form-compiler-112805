// 行式词法分析器。表单语言每条声明占一行，表达式不跨行。
// 输出 token：{ kind: 'word' | 'string' | 'number' | 'punct', value, line, col }
const TWO_CHAR_PUNCT = new Set(['!=']);
const PUNCT_CHARS = new Set(['[', ']', '(', ')', ',', '=', ':', '.', '+', '-']);

export function tokenizeLine(line, lineNumber, file) {
  const tokens = [];
  let i = 0;
  const push = (token) => tokens.push(token);

  while (i < line.length) {
    const ch = line[i];

    if (ch === '#' || (ch === '/' && line[i + 1] === '/')) {
      break; // 行注释，余下内容忽略
    }
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '"') {
      const start = i;
      i += 1;
      let raw = '';
      while (i < line.length && line[i] !== '"') {
        if (line[i] === '\\' && i + 1 < line.length) {
          const escaped = line[i + 1];
          raw += escaped === 'n' ? '\n' : escaped === 't' ? '\t' : escaped;
          i += 2;
        } else {
          raw += line[i];
          i += 1;
        }
      }
      if (i >= line.length) {
        throw lexicalError('字符串缺少结束引号', lineNumber, start + 1, file);
      }
      i += 1; // 跳过结束引号
      push({ kind: 'string', value: raw, line: lineNumber, col: start + 1 });
      continue;
    }
    if (/[0-9]/.test(ch)) {
      const start = i;
      while (i < line.length && /[0-9]/.test(line[i])) i += 1;
      push({ kind: 'number', value: Number(line.slice(start, i)), line: lineNumber, col: start + 1 });
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      while (i < line.length && /[A-Za-z0-9_]/.test(line[i])) i += 1;
      push({ kind: 'word', value: line.slice(start, i), line: lineNumber, col: start + 1 });
      continue;
    }
    const two = line.slice(i, i + 2);
    if (TWO_CHAR_PUNCT.has(two)) {
      push({ kind: 'punct', value: two, line: lineNumber, col: i + 1 });
      i += 2;
      continue;
    }
    if (PUNCT_CHARS.has(ch)) {
      push({ kind: 'punct', value: ch, line: lineNumber, col: i + 1 });
      i += 1;
      continue;
    }
    throw lexicalError(`无法识别的字符 ${ch}`, lineNumber, i + 1, file);
  }
  return tokens;
}

function lexicalError(message, line, col, file) {
  const err = new Error(`${file ? `${file}：` : ''}第 ${line} 行第 ${col} 列：${message}`);
  err.name = 'LexicalError';
  err.code = 'LEXICAL_ERROR';
  err.file = file ?? null;
  err.line = line;
  return err;
}
