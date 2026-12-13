import test from 'node:test';
import assert from 'node:assert/strict';

import { extractSymbols } from '../lib/symbols.js';

const ALLOWED_KINDS = new Set([
  'function', 'class', 'method', 'interface', 'type', 'enum', 'const',
  'struct', 'trait', 'impl', 'mod', 'macro', 'var', 'other',
]);

function names(source, ext) {
  return extractSymbols(source, ext).map((symbol) => symbol.name);
}

function assertSymbol(source, ext, name, kind) {
  const symbols = extractSymbols(source, ext);
  const hit = symbols.find((symbol) => symbol.name === name && symbol.kind === kind);
  assert.ok(
    hit,
    'expected ' + kind + ' ' + name + ', got ' +
      JSON.stringify(symbols.map((symbol) => symbol.name + ':' + symbol.kind)),
  );
  assert.ok(Number.isInteger(hit.line) && hit.line >= 1, 'line must be 1-based');
  assert.ok(typeof hit.signature === 'string' && hit.signature.length > 0);
  assert.ok(hit.signature.length <= 200, 'signature must be truncated to 200 chars');
  assert.ok(!/\s{2,}/.test(hit.signature), 'signature must be whitespace-collapsed');
  assert.ok(ALLOWED_KINDS.has(hit.kind), 'unexpected kind: ' + hit.kind);
  return symbols;
}

/* ------------------------------------------------------------------------- */
/* Language fixtures: 2+ positives and 1 negative (declarations in comments)  */
/* ------------------------------------------------------------------------- */

const CASES = [];

CASES.push({
  name: 'JavaScript',
  ext: '.js',
  source: [
    'export function greet(name) {',
    "  return 'hi ' + name;",
    '}',
    '',
    'export class Widget {',
    '  render() {}',
    '}',
  ].join('\n'),
  positives: [['greet', 'function'], ['Widget', 'class'], ['render', 'method']],
  negative: '// function ghost() {}\n/* class Phantom {} */',
  absent: ['ghost', 'Phantom'],
});

CASES.push({
  name: 'TypeScript',
  ext: '.ts',
  source: [
    'export interface User { id: number }',
    'export type Id = string | number;',
    'export enum Color { Red }',
    'export const add = (a: number, b: number): number => a + b;',
  ].join('\n'),
  positives: [['User', 'interface'], ['Id', 'type'], ['Color', 'enum'], ['add', 'function']],
  negative: '// interface Ghost {}\n/* type Phantom = number */',
  absent: ['Ghost', 'Phantom'],
});

CASES.push({
  name: 'Python',
  ext: '.py',
  source: [
    'class Greeter:',
    '    def hello(self, name):',
    "        return 'hi ' + name",
    '',
    'async def fetch(url):',
    '    return url',
  ].join('\n'),
  positives: [['Greeter', 'class'], ['hello', 'method'], ['fetch', 'function']],
  negative: '# def ghost():\n#     pass\n\n"""\ndef phantom():\n    pass\n"""',
  absent: ['ghost', 'phantom'],
});

CASES.push({
  name: 'Go',
  ext: '.go',
  source: [
    'package main',
    '',
    'type Server struct {',
    '\tAddr string',
    '}',
    '',
    'type Handler interface {',
    '\tServe()',
    '}',
    '',
    'func (s *Server) Start(port int) error {',
    '\treturn nil',
    '}',
    '',
    'func NewServer() *Server {',
    '\treturn &Server{}',
    '}',
  ].join('\n'),
  positives: [['Server', 'struct'], ['Handler', 'interface'], ['Start', 'method'], ['NewServer', 'function']],
  negative: '// func ghost() {}\n/* type Phantom struct {} */',
  absent: ['ghost', 'Phantom'],
});

CASES.push({
  name: 'Rust',
  ext: '.rs',
  source: [
    'pub struct Point { x: i32 }',
    '',
    'pub trait Shape {',
    '    fn area(&self) -> i32;',
    '}',
    '',
    'pub enum Kind { A }',
    '',
    'impl Point {',
    '    pub fn len(&self) -> i32 { self.x }',
    '}',
    '',
    'pub fn helper() -> i32 { 1 }',
  ].join('\n'),
  positives: [['Point', 'struct'], ['Shape', 'trait'], ['Kind', 'enum'], ['len', 'method'], ['helper', 'function']],
  negative: '// fn ghost() {}\n/* struct Phantom; */',
  absent: ['ghost', 'Phantom'],
});

CASES.push({
  name: 'Java',
  ext: '.java',
  source: [
    'public class Greeter {',
    '    public Greeter(String name) {',
    '    }',
    '',
    '    public String greet(String who) {',
    '        return "hi " + who;',
    '    }',
    '}',
    '',
    'interface Runnable2 {',
    '    void run();',
    '}',
  ].join('\n'),
  positives: [['Greeter', 'class'], ['greet', 'method'], ['Runnable2', 'interface'], ['run', 'method']],
  negative: '// class Phantom { void ghost() {} }\n/* interface Fake {} */',
  absent: ['Phantom', 'ghost', 'Fake'],
});

CASES.push({
  name: 'C#',
  ext: '.cs',
  source: [
    'public class Greeter',
    '{',
    '    public string Name { get; set; }',
    '',
    '    public Greeter(string name)',
    '    {',
    '        Name = name;',
    '    }',
    '',
    '    public string Greet(string who) => "hi " + who;',
    '}',
    '',
    'public struct Point { public int X; }',
  ].join('\n'),
  positives: [['Greeter', 'class'], ['Greet', 'method'], ['Point', 'struct'], ['Name', 'var']],
  negative: '// class Phantom {}\n/* struct Fake {} */',
  absent: ['Phantom', 'Fake'],
});

CASES.push({
  name: 'C',
  ext: '.c',
  source: [
    'struct Point {',
    '    int x;',
    '    int y;',
    '};',
    '',
    'enum Color { RED, GREEN };',
    '',
    'int add(int a, int b) {',
    '    return a + b;',
    '}',
  ].join('\n'),
  positives: [['Point', 'struct'], ['Color', 'enum'], ['add', 'function']],
  negative: '/*\nint ghost(void) { return 0; }\n*/\nint real(void) { return 1; }',
  absent: ['ghost'],
});

CASES.push({
  name: 'C++',
  ext: '.cpp',
  source: [
    'namespace demo {',
    'class Widget {',
    'public:',
    '    void draw();',
    '};',
    '}',
    '',
    'void Widget::draw() {',
    '}',
  ].join('\n'),
  positives: [['demo', 'mod'], ['Widget', 'class'], ['draw', 'method']],
  negative: '// class Phantom { void ghost(); }',
  absent: ['Phantom', 'ghost'],
});

CASES.push({
  name: 'Ruby',
  ext: '.rb',
  source: [
    'class Greeter',
    '  def initialize(name)',
    '    @name = name',
    '  end',
    '',
    '  def greet(who)',
    "    'hi ' + who",
    '  end',
    'end',
    '',
    'module Util',
    '  def self.helper',
    '    1',
    '  end',
    'end',
  ].join('\n'),
  positives: [['Greeter', 'class'], ['greet', 'method'], ['Util', 'mod'], ['helper', 'method']],
  negative: '# def ghost\n# end\n=begin\ndef phantom\nend\n=end',
  absent: ['ghost', 'phantom'],
});

CASES.push({
  name: 'PHP',
  ext: '.php',
  source: [
    'class Greeter {',
    '    public function greet($who) {',
    '        return "hi " + $who;',
    '    }',
    '}',
    '',
    'function helper($x) {',
    '    return $x;',
    '}',
  ].join('\n'),
  positives: [['Greeter', 'class'], ['greet', 'method'], ['helper', 'function']],
  negative: '// function ghost() {}\n/* class Phantom {} */',
  absent: ['ghost', 'Phantom'],
});

CASES.push({
  name: 'Swift',
  ext: '.swift',
  source: [
    'struct Point {',
    '    let x: Int',
    '    func distance() -> Double { 0 }',
    '}',
    '',
    'protocol Shape {',
    '    func area() -> Double',
    '}',
    '',
    'func globalHelper(_ v: Int) -> Int { v }',
  ].join('\n'),
  positives: [['Point', 'struct'], ['distance', 'method'], ['Shape', 'interface'], ['globalHelper', 'function']],
  negative: '// func ghost() {}\n/* class Phantom {} */',
  absent: ['ghost', 'Phantom'],
});

CASES.push({
  name: 'Scala',
  ext: '.scala',
  source: [
    'class Greeter(name: String) {',
    '  def greet(who: String): String = "hi " + who',
    '}',
    '',
    'object Util {',
    '  def helper(): Int = 1',
    '}',
    '',
    'trait Shape',
  ].join('\n'),
  positives: [['Greeter', 'class'], ['greet', 'method'], ['Shape', 'trait'], ['Util', 'class']],
  negative: '// def ghost(): Int = 0\n/* class Phantom */',
  absent: ['ghost', 'Phantom'],
});

CASES.push({
  name: 'Kotlin',
  ext: '.kt',
  source: [
    'class Greeter(val name: String) {',
    '    fun greet(who: String): String {',
    '        return "hi " + who',
    '    }',
    '}',
    '',
    'fun topLevel(x: Int): Int = x',
    '',
    'interface Shape {',
    '    fun area(): Double',
    '}',
  ].join('\n'),
  positives: [['Greeter', 'class'], ['greet', 'method'], ['topLevel', 'function'], ['Shape', 'interface']],
  negative: '// fun ghost() = 0\n/* class Phantom */',
  absent: ['ghost', 'Phantom'],
});

CASES.push({
  name: 'Lua',
  ext: '.lua',
  source: [
    'local M = {}',
    '',
    'function M.new(name)',
    '  return setmetatable({}, M)',
    'end',
    '',
    'local function helper(x)',
    '  return x',
    'end',
    '',
    'function M:greet(who)',
    '  return who',
    'end',
  ].join('\n'),
  positives: [['M', 'var'], ['new', 'method'], ['helper', 'function'], ['greet', 'method']],
  negative: '-- function ghost() end\n--[[\nfunction phantom()\nend\n]]',
  absent: ['ghost', 'phantom'],
});

CASES.push({
  name: 'Shell',
  ext: '.sh',
  source: [
    '#!/usr/bin/env bash',
    '',
    'build() {',
    '  echo building',
    '}',
    '',
    'function deploy {',
    '  echo deploying',
    '}',
    '',
    'VERSION="1.0"',
  ].join('\n'),
  positives: [['build', 'function'], ['deploy', 'function'], ['VERSION', 'const']],
  negative: '# build() {\n#   echo ghost\n# }',
  absent: ['ghost'],
});

for (const testCase of CASES) {
  test('extracts ' + testCase.name + ' (' + testCase.ext + ')', () => {
    assert.ok(testCase.positives.length >= 2, 'each language needs 2+ positive fixtures');
    for (const [name, kind] of testCase.positives) {
      assertSymbol(testCase.source, testCase.ext, name, kind);
    }
    const found = names(testCase.negative, testCase.ext);
    for (const absent of testCase.absent) {
      assert.ok(!found.includes(absent), 'comment-only declaration leaked: ' + absent);
    }
  });
}

/* ------------------------------------------------------------------------- */
/* Contract behaviours                                                       */
/* ------------------------------------------------------------------------- */

test('returns an empty array for unknown or missing extensions', () => {
  assert.deepEqual(extractSymbols('function x() {}', '.zzz'), []);
  assert.deepEqual(extractSymbols('function x() {}', ''), []);
  assert.deepEqual(extractSymbols('function x() {}', undefined), []);
});

test('returns an empty array for empty or non-string input', () => {
  assert.deepEqual(extractSymbols('', '.js'), []);
  assert.deepEqual(extractSymbols(null, '.js'), []);
  assert.deepEqual(extractSymbols(42, '.js'), []);
});

test('uses 1-based line numbers', () => {
  const symbols = extractSymbols('import os\n\ndef run():\n    pass\n', '.py');
  assert.equal(symbols.length, 1);
  assert.equal(symbols[0].name, 'run');
  assert.equal(symbols[0].line, 3);
});

test('collapses whitespace in signatures', () => {
  const [symbol] = extractSymbols('function   spaced  ( a , b ) {\n}', '.js');
  assert.equal(symbol.signature, 'function spaced ( a , b ) {');
  assert.ok(!/\s{2,}/.test(symbol.signature));
});

test('truncates long signatures to 200 characters', () => {
  const long = 'function alpha(' + 'x'.repeat(260) + ') {}';
  const [symbol] = extractSymbols(long, '.js');
  assert.equal(symbol.name, 'alpha');
  assert.equal(symbol.signature.length, 200);
});

test('joins a multi-line declaration into one signature', () => {
  const [symbol] = extractSymbols('def compute(\n    a,\n    b,\n):\n    pass\n', '.py');
  assert.equal(symbol.name, 'compute');
  assert.ok(symbol.signature.startsWith('def compute('));
  assert.ok(!symbol.signature.includes('\n'));
});

test('caps symbols at 500 per file', () => {
  const many = Array.from({ length: 600 }, (_, i) => 'def f' + i + '(): pass').join('\n');
  const symbols = extractSymbols(many, '.py');
  assert.equal(symbols.length, 500);
  assert.equal(symbols[499].name, 'f499');
  assert.equal(symbols[499].line, 500);
});

test('ignores declarations inside string literals', () => {
  const source = 'const label = "function ghost() {}";\nfunction real() {}\n';
  const found = names(source, '.js');
  assert.ok(!found.includes('ghost'));
  assert.ok(found.includes('real'));
});

test('ignores multi-line block comments', () => {
  const source = '/*\nint ghost(void) { return 0; }\n*/\nint real(void) { return 1; }\n';
  const found = names(source, '.c');
  assert.ok(!found.includes('ghost'));
  assert.ok(found.includes('real'));
});

test('handles CRLF line endings', () => {
  const symbols = extractSymbols('class A {\r\n  m() {}\r\n}\r\n', '.js');
  assert.deepEqual(symbols.map((symbol) => symbol.name + ':' + symbol.kind), ['A:class', 'm:method']);
  assert.deepEqual(symbols.map((symbol) => symbol.line), [1, 2]);
});

test('reports nested classes and their methods separately', () => {
  const source = 'class Outer {\n  methodA() {}\n  class Inner {\n    methodB() {}\n  }\n  methodC() { return 1; }\n}\n';
  const symbols = extractSymbols(source, '.js');
  assert.deepEqual(
    symbols.map((symbol) => symbol.name + ':' + symbol.kind),
    ['Outer:class', 'methodA:method', 'Inner:class', 'methodB:method', 'methodC:method'],
  );
});

test('classifies C++ out-of-class definitions as methods', () => {
  const source = 'struct Widget { void draw(); };\nvoid Widget::draw() {\n}\n';
  const symbols = extractSymbols(source, '.cpp');
  const draw = symbols.filter((symbol) => symbol.name === 'draw');
  assert.ok(draw.length >= 1);
  assert.ok(draw.every((symbol) => symbol.kind === 'method'));
});
