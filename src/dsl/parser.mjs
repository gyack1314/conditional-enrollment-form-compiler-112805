// 递归下降语法分析器：把 .form 源码变成 AST。
//
// 语句：
//   form <name> [extends <base>]
//   ask <id> : <type> [enum [a,b]] [required] [when <expr>] [by <way>]
//   <id> only when <expr>
//   choose <branch> when <expr> [requires <req>]
//   score <branch> = <expr>      // 表达式支持 if-then-else
import { FormLanguageError } from './errors.mjs';
import { tokenizeLine } from './lexer.mjs';

const FIELD_TYPES = new Set(['enum', 'text', 'code', 'bool']);
const STOP_WORDS = new Set(['requires']);

export function parseForm(source, file = null) {
  const lines = source.split(/\r?\n/);
  const parser = new Parser(lines, file);
  return parser.parse();
}

class Parser {
  constructor(lines, file) {
    this.lines = lines;
    this.file = file;
    this.ast = { file, name: null, extends: null, fields: [], only: [], branches: [], scores: [] };
  }
  fail(line, message) {
    throw new FormLanguageError(message, { file: this.file, line, code: 'SYNTAX_ERROR' });
  }

  parse() {
    let headerSeen = false;
    this.lines.forEach((raw, index) => {
      const line = index + 1;
      const tokens = tokenizeLine(raw, line, this.file);
      if (!tokens.length) return;
      const first = tokens[0].value;
      if (first === 'form') {
        this.parseHeader(tokens, line);
        headerSeen = true;
      } else if (first === 'ask') this.parseAsk(tokens, line);
      else if (first === 'choose') this.parseChoose(tokens, line);
      else if (first === 'score') this.parseScore(tokens, line);
      else this.parseOnly(tokens, line);
    });
    if (!headerSeen) {
      // 无头样本（如循环依赖样例）按匿名独立表单处理，交由编译器报错。
      this.ast.name = this.file ? this.file.replace(/^.*[\\/]/, '').replace(/\.form$/, '') : 'anonymous';
    }
    return this.ast;
  }

  expectWord(tokens, pos, line, what) {
    const token = tokens[pos];
    if (!token || token.kind !== 'word') {
      this.fail(line, `此处应为${what}`);
    }
    return token.value;
  }

  expectPunct(tokens, pos, mark, line) {
    const token = tokens[pos];
    if (!token || token.kind !== 'punct' || token.value !== mark) {
      this.fail(line, `此处应为 “${mark}”`);
    }
  }

  parseHeader(tokens, line) {
    if (this.ast.name) this.fail(line, 'form 声明只能出现一次');
    const name = this.expectWord(tokens, 1, line, '表单名称');
    let pos = 2;
    let base = null;
    if (tokens[pos] && tokens[pos].value === 'extends') {
      pos += 1;
      base = this.expectWord(tokens, pos, line, '被继承的基础表单名称');
      pos += 1;
    }
    if (tokens[pos]) this.fail(line, 'form 声明存在多余的 token');
    this.ast.name = name;
    this.ast.extends = base;
  }

  parseAsk(tokens, line) {
    const id = this.expectWord(tokens, 1, line, '问题标识');
    this.expectPunct(tokens, 2, ':', line);
    let pos = 3;
    const typeToken = tokens[pos];
    if (!typeToken || typeToken.kind !== 'word' || !FIELD_TYPES.has(typeToken.value)) {
      this.fail(line, `问题类型须为 ${[...FIELD_TYPES].join('、')} 之一`);
    }
    const field = {
      kind: 'field',
      id,
      type: typeToken.value,
      options: null,
      required: false,
      when: { type: 'lit', value: true },
      way: null,
      line,
    };
    pos += 1;
    if (field.type === 'enum') {
      this.expectPunct(tokens, pos, '[', line);
      pos += 1;
      const options = [];
      while (!(tokens[pos] && tokens[pos].kind === 'punct' && tokens[pos].value === ']')) {
        const token = tokens[pos];
        if (!token) this.fail(line, 'enum 选项缺少结束的 ]');
        if (token.kind !== 'word' && token.kind !== 'string') this.fail(line, 'enum 选项须为字面量');
        options.push(String(token.value));
        pos += 1;
        if (tokens[pos] && tokens[pos].kind === 'punct' && tokens[pos].value === ',') {
          pos += 1;
        } else if (!(tokens[pos] && tokens[pos].kind === 'punct' && tokens[pos].value === ']')) {
          this.fail(line, 'enum 选项之间须用逗号分隔');
        }
      }
      if (!options.length) this.fail(line, 'enum 至少需要一个选项');
      pos += 1; // 跳过 ]
      field.options = options;
    }
    while (tokens[pos]) {
      const token = tokens[pos];
      if (token.kind === 'word' && token.value === 'required') {
        field.required = true;
        pos += 1;
      } else if (token.kind === 'word' && token.value === 'when') {
        const result = readExpression(tokens, pos + 1, line, this.file, this);
        field.when = result.expr;
        pos = result.next;
      } else if (token.kind === 'word' && token.value === 'by') {
        pos += 1;
        field.way = this.expectWord(tokens, pos, line, '收集方式 way');
        pos += 1;
      } else {
        this.fail(line, `无法识别的问题修饰：${token.value}`);
      }
    }
    this.ast.fields.push(field);
  }

  parseOnly(tokens, line) {
    const id = this.expectWord(tokens, 0, line, '问题标识');
    if (tokens[1]?.value !== 'only' || tokens[2]?.value !== 'when') {
      this.fail(line, '修订声明须形如 “<问题> only when <条件>”');
    }
    const result = readExpression(tokens, 3, line, this.file, this);
    if (result.next !== tokens.length) this.fail(line, 'only when 条件后存在多余 token');
    this.ast.only.push({ kind: 'only', id, expr: result.expr, line });
  }

  parseChoose(tokens, line) {
    const branch = this.expectWord(tokens, 1, line, '分支标识');
    if (tokens[2]?.value !== 'when') this.fail(line, 'choose 声明须含 when 条件');
    let pos = 3;
    const cond = readExpression(tokens, pos, line, this.file, this, STOP_WORDS);
    pos = cond.next;
    const node = { kind: 'branch', id: branch, when: cond.expr, requires: null, line };
    if (tokens[pos] && tokens[pos].value === 'requires') {
      const req = readRequirement(tokens, pos + 1, line, this);
      node.requires = req.expr;
      pos = req.next;
    }
    if (tokens[pos]) this.fail(line, 'choose 声明存在多余 token');
    this.ast.branches.push(node);
  }

  parseScore(tokens, line) {
    const branch = this.expectWord(tokens, 1, line, '分支标识');
    this.expectPunct(tokens, 2, '=', line);
    const expr = readValueExpression(tokens, 3, line, this.file, this);
    if (expr.next !== tokens.length) this.fail(line, 'score 表达式存在多余 token');
    this.ast.scores.push({ kind: 'score', id: branch, expr: expr.expr, line });
  }
}

// ---- 布尔表达式（条件、requires） ----
function readExpression(tokens, start, line, file, parser, stopWords = new Set()) {
  let pos = start;
  let expr = readOr();

  function readOr() {
    let node = readAnd();
    while (tokens[pos] && tokens[pos].kind === 'word' && tokens[pos].value === 'or') {
      pos += 1;
      const right = readAnd();
      node = { type: 'or', left: node, right: right };
    }
    return node;
  }
  function readAnd() {
    let node = readNot();
    while (tokens[pos] && tokens[pos].kind === 'word' && tokens[pos].value === 'and') {
      pos += 1;
      const right = readNot();
      node = { type: 'and', left: node, right: right };
    }
    return node;
  }
  function readNot() {
    if (tokens[pos] && tokens[pos].kind === 'word' && tokens[pos].value === 'not') {
      pos += 1;
      return { type: 'not', operand: readNot() };
    }
    return readAtom();
  }
  function readAtom() {
    const token = tokens[pos];
    if (!token) parser.fail(line, '表达式不完整');
    if (stopWords.has(token.value)) parser.fail(line, `关键字 ${token.value} 不能写在表达式内部`);
    if (token.kind === 'punct' && token.value === '(') {
      pos += 1;
      const inner = readOr();
      if (!tokens[pos] || tokens[pos].value !== ')') parser.fail(line, '括号未闭合');
      pos += 1;
      return inner;
    }
    if (token.kind === 'word' && (token.value === 'true' || token.value === 'false')) {
      pos += 1;
      return { type: 'lit', value: token.value === 'true' };
    }
    if (token.kind === 'word' && (token.value === 'visible' || token.value === 'present')) {
      const keyword = token.value;
      pos += 1;
      const target = tokens[pos];
      if (!target || target.kind !== 'word') parser.fail(line, `${keyword} 后须跟问题标识`);
      pos += 1;
      return { type: keyword === 'visible' ? 'visible' : 'has', id: target.value };
    }
    if (token.kind === 'word') {
      pos += 1;
      // 比较运算优先：zone=east
      const opToken = tokens[pos];
      if (opToken && opToken.kind === 'punct' && (opToken.value === '=' || opToken.value === '!=')) {
        pos += 1;
        const rhs = tokens[pos];
        if (!rhs || (rhs.kind !== 'word' && rhs.kind !== 'string' && rhs.kind !== 'number')) {
          parser.fail(line, '比较运算符右侧须为字面量');
        }
        pos += 1;
        return { type: 'cmp', id: token.value, op: opToken.value, value: literalValue(rhs) };
      }
      // 属性访问：code.present / badge.visible，点号必须紧跟问题标识
      if (tokens[pos] && tokens[pos].kind === 'punct' && tokens[pos].value === '.') {
        pos += 1;
        const prop = tokens[pos];
        if (!prop || prop.kind !== 'word') parser.fail(line, '点号后须为属性名，如 code.present');
        pos += 1;
        if (prop.value === 'present') return { type: 'has', id: token.value };
        if (prop.value === 'visible') return { type: 'visible', id: token.value };
        parser.fail(line, `不支持的属性 ${prop.value}，仅支持 present、visible`);
      }
      if (tokens[pos] && tokens[pos].kind === 'word' && (tokens[pos].value === 'and' || tokens[pos].value === 'or')) {
        return { type: 'has', id: token.value };
      }
      if (!tokens[pos] || (tokens[pos].kind === 'punct' && tokens[pos].value === ')') || stopWords.has(tokens[pos].value)) {
        return { type: 'has', id: token.value };
      }
      parser.fail(line, `无法解析 ${token.value} 之后的 token：${tokens[pos].value}`);
    }
    parser.fail(line, `意外的 token：${token.value}`);
  }

  return { expr, next: pos };
}

// requires 与普通条件同语法，但在选择分支语境下解析。
function readRequirement(tokens, start, line, parser) {
  return readExpression(tokens, start, line, parser.file, parser);
}

function literalValue(token) {
  if (token.kind === 'number') return token.value;
  return String(token.value);
}

// ---- 评分表达式（含 if-then-else 与算术） ----
function readValueExpression(tokens, start, line, file, parser) {
  let pos = start;

  function parseTernary() {
    if (tokens[pos] && tokens[pos].value === 'if') {
      pos += 1;
      const cond = readExpression(tokens, pos, line, file, parser, new Set(['then', 'else']));
      pos = cond.next;
      if (!tokens[pos] || tokens[pos].value !== 'then') parser.fail(line, 'if 表达式缺少 then');
      pos += 1;
      const whenTrue = parseTernary();
      pos = whenTrue.next;
      if (!tokens[pos] || tokens[pos].value !== 'else') parser.fail(line, 'if 表达式缺少 else');
      pos += 1;
      const whenFalse = parseTernary();
      pos = whenFalse.next;
      return { next: pos, expr: { type: 'if', cond: cond.expr, then: whenTrue.expr, else: whenFalse.expr } };
    }
    return parseArith();
  }
  function parseArith() {
    let left = parseUnary();
    while (tokens[pos] && tokens[pos].kind === 'punct' && (tokens[pos].value === '+' || tokens[pos].value === '-')) {
      const op = tokens[pos].value;
      pos += 1;
      const right = parseUnary();
      left = { next: right.next, expr: { type: 'arith', op, left: left.expr, right: right.expr } };
    }
    return left;
  }
  function parseUnary() {
    if (tokens[pos] && tokens[pos].kind === 'punct' && tokens[pos].value === '-') {
      pos += 1;
      const inner = parsePrimary();
      return { next: inner.next, expr: { type: 'neg', operand: inner.expr } };
    }
    return parsePrimary();
  }
  function parsePrimary() {
    const token = tokens[pos];
    if (!token) parser.fail(line, '评分表达式不完整');
    if (token.kind === 'number') {
      pos += 1;
      return { next: pos, expr: { type: 'num', value: token.value } };
    }
    if (token.kind === 'punct' && token.value === '(') {
      pos += 1;
      const inner = parseTernary();
      pos = inner.next;
      if (!tokens[pos] || tokens[pos].value !== ')') parser.fail(line, '括号未闭合');
      pos += 1;
      return { next: pos, expr: inner.expr };
    }
    if (token.kind === 'word') {
      pos += 1;
      if (tokens[pos] && tokens[pos].kind === 'punct' && tokens[pos].value === '.') {
        pos += 1;
        const prop = tokens[pos];
        if (!prop || prop.kind !== 'word') parser.fail(line, '点号后须为 present 或 visible');
        pos += 1;
        if (prop.value === 'present') return { next: pos, expr: { type: 'has', id: token.value } };
        if (prop.value === 'visible') return { next: pos, expr: { type: 'visible', id: token.value } };
        parser.fail(line, `不支持的属性 ${prop.value}`);
      }
      return { next: pos, expr: { type: 'has', id: token.value } };
    }
    parser.fail(line, `评分表达式中意外的 token：${token.value}`);
  }

  const result = parseTernary();
  return result;
}
