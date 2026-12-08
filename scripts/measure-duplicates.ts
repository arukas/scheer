// Compare complete top-level function bodies, ignoring whitespace and comments.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const ref = process.argv[2];
const list = ref
  ? ['ls-tree', '-r', '-z', '--name-only', ref]
  : ['ls-files', '-z', '--cached', '--others', '--exclude-standard'];
const files = execFileSync('git', list).toString().split('\0');
const printer = ts.createPrinter({ removeComments: true });
const groups = new Map<string, string[]>();
for (const path of files.filter((file) => /\.[cm]?[jt]sx?$/.test(file))) {
  const source = ref
    ? execFileSync('git', ['show', ref + ':' + path], { encoding: 'utf8' })
    : readFileSync(path, 'utf8');
  const ast = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  for (const node of ast.statements) {
    if (!ts.isFunctionDeclaration(node) || !node.body) continue;
    const body = printer.printNode(ts.EmitHint.Unspecified, node.body, ast);
    const locations = groups.get(body) ?? [];
    locations.push(path + ':' + (ast.getLineAndCharacterOfPosition(node.getStart()).line + 1));
    groups.set(body, locations);
  }
}
let extraLines = 0;
for (const [body, locations] of groups) {
  if (locations.length < 2) continue;
  const lines = (locations.length - 1) * body.split('\n').length;
  console.log(lines, locations.join(', '));
  extraLines += lines;
}
console.log('Duplicate function-body lines:', extraLines);
