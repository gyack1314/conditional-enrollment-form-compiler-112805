import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseForm } from '../src/dsl/parser.mjs';
import { FormLanguageError } from '../src/dsl/errors.mjs';

test('解析问题、分支、证据要求与评分表达式', () => {
  const source = `
# 注释行
form demo1
ask zone : enum [east,west]
ask day : enum [wed,sat] required
ask badge : code when zone=east by scanner
choose east when zone=east requires visible badge or badge.present
score east = if visible badge then 2 else 1
`;
  const ast = parseForm(source, 'demo.form');
  assert.equal(ast.name, 'demo1');
  assert.equal(ast.fields.length, 3);
  assert.deepEqual(ast.fields[0].options, ['east', 'west']);
  assert.equal(ast.fields[1].required, true);
  assert.equal(ast.fields[2].way, 'scanner');
  assert.equal(ast.branches[0].requires.type, 'or');
  assert.equal(ast.branches[0].requires.left.type, 'visible');
  assert.equal(ast.branches[0].requires.right.type, 'has');
  assert.equal(ast.scores[0].expr.type, 'if');
});

test('解析 only when 修订与 extends 头', () => {
  const ast = parseForm(`form spring2 extends spring1
badge only when zone=east and day=wed
score east = if visible badge then 2 else 1`, 'r.form');
  assert.equal(ast.extends, 'spring1');
  assert.equal(ast.only[0].id, 'badge');
  assert.equal(ast.only[0].expr.type, 'and');
});

test('无头样本使用文件名作为表单名', () => {
  const ast = parseForm('ask kind : text when code.present', 'inconsistent.form');
  assert.equal(ast.name, 'inconsistent');
  assert.equal(ast.fields[0].when.type, 'has');
});

test('语法错误带文件名与行号', () => {
  assert.throws(() => parseForm('form x\nask zone enum [a]', 'x.form'), (error) => {
    assert.ok(error instanceof FormLanguageError);
    assert.equal(error.file, 'x.form');
    assert.equal(error.line, 2);
    return true;
  });
});

test('词法器拒绝非法字符与未闭合字符串', () => {
  assert.throws(() => parseForm('form x\nask a : text when a="oops', 'x.form'), /引号/);
});
