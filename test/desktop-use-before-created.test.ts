import * as path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/** Calls that run the function handed to them straight away, while the screen is being drawn. */
const AT_ONCE = new Set(['find', 'findIndex', 'filter', 'map', 'flatMap', 'some', 'every', 'reduce', 'sort', 'forEach', 'useMemo', 'useState', 'useRef', 'useReducer']);

/**
 * Values read before the line that creates them. The type checker lets this through when the read is inside a function
 * that runs at once, such as `.find()`, and the screen then goes blank. That happened to Workspace in 1.3.0.
 */
function readTooEarly(configFile: string): string[] {
  const config = ts.parseJsonConfigFileContent(ts.readConfigFile(configFile, ts.sys.readFile).config, ts.sys, path.dirname(configFile));
  const program = ts.createProgram(config.fileNames, config.options);
  const checker = program.getTypeChecker();
  const found: string[] = [];
  const owner = (start: ts.Node): ts.Node => {
    let node = start.parent;
    while (node && !ts.isFunctionLike(node) && !ts.isSourceFile(node)) node = node.parent;
    return node;
  };
  for (const file of program.getSourceFiles()) {
    if (file.isDeclarationFile || file.fileName.includes('node_modules')) continue;
    const visit = (node: ts.Node): void => {
      ts.forEachChild(node, visit);
      if (!ts.isIdentifier(node)) return;
      const symbol = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
      const declaration = symbol?.valueDeclaration;
      if (!declaration || !(ts.isVariableDeclaration(declaration) || ts.isBindingElement(declaration))) return;
      if (declaration.getSourceFile() !== file || node.getStart() >= declaration.getStart()) return;
      let list: ts.Node | undefined = declaration;
      while (list && !ts.isVariableDeclarationList(list)) list = list.parent;
      if (!list || !((list as ts.VariableDeclarationList).flags & (ts.NodeFlags.Const | ts.NodeFlags.Let))) return;
      const home = owner(declaration);
      // Every function between the read and the value's own scope must run at once for this to fail.
      let at = owner(node);
      while (at && at !== home && !ts.isSourceFile(at)) {
        const call = at.parent;
        const callee = call && ts.isCallExpression(call) && call.arguments.includes(at as ts.Expression) ? call.expression : null;
        const name = callee ? (ts.isPropertyAccessExpression(callee) ? callee.name.text : callee.getText()) : null;
        if (!name || !AT_ONCE.has(name)) return;
        at = owner(at);
      }
      if (at !== home) return;
      found.push(`${path.relative(process.cwd(), file.fileName)}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1} reads ${node.text} before it is created`);
    };
    visit(file);
  }
  return found;
}

describe('no value is read before it is created', () => {
  it('in the screens', () => {
    expect(readTooEarly(path.resolve('apps/desktop/tsconfig.web.json'))).toEqual([]);
  }, 180_000);

  it('in the main process', () => {
    expect(readTooEarly(path.resolve('apps/desktop/tsconfig.node.json'))).toEqual([]);
  }, 180_000);
});
