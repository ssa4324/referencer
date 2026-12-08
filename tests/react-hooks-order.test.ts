import fs from 'node:fs/promises';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const REACT_HOOK_NAMES = new Set([
  'useState',
  'useEffect',
  'useLayoutEffect',
  'useInsertionEffect',
  'useMemo',
  'useCallback',
  'useRef',
  'useReducer',
  'useContext',
  'useId',
  'useTransition',
  'useDeferredValue',
  'useSyncExternalStore',
  'useImperativeHandle',
]);

async function collectTsxFiles(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectTsxFiles(full)));
    } else if (entry.isFile() && entry.name.endsWith('.tsx')) {
      files.push(full);
    }
  }
  return files;
}

function getHookCallName(node: ts.CallExpression): string | null {
  const expr = node.expression;
  if (ts.isIdentifier(expr) && REACT_HOOK_NAMES.has(expr.text)) {
    return expr.text;
  }
  if (
    ts.isPropertyAccessExpression(expr) &&
    ts.isIdentifier(expr.expression) &&
    expr.expression.text === 'React' &&
    REACT_HOOK_NAMES.has(expr.name.text)
  ) {
    return `React.${expr.name.text}`;
  }
  return null;
}

function containsReturnStatement(node: ts.Node): boolean {
  let found = false;
  const visit = (cur: ts.Node) => {
    if (found) return;
    if (ts.isReturnStatement(cur)) {
      found = true;
      return;
    }
    // Do not cross into nested function scopes
    if (
      ts.isFunctionLike(cur) ||
      ts.isClassLike(cur)
    ) {
      return;
    }
    ts.forEachChild(cur, visit);
  };
  visit(node);
  return found;
}

function findHookViolationsInFunctionBody(
  sourceFile: ts.SourceFile,
  relFile: string,
  fnName: string,
  body: ts.Block
): string[] {
  const violations: string[] = [];
  let sawReturn = false;

  const visitNestedExprOrStmt = (
    node: ts.Node,
    inConditionalOrNested: boolean
  ) => {
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) {
      // Any hook inside a nested helper/callback is forbidden unless top-level component itself
      const visitInner = (inner: ts.Node) => {
        if (ts.isCallExpression(inner)) {
          const hook = getHookCallName(inner);
          if (hook) {
            const pos = sourceFile.getLineAndCharacterOfPosition(inner.getStart());
            violations.push(
              `${relFile}:${pos.line + 1} (${fnName}) called ${hook} inside nested function`
            );
          }
        }
        ts.forEachChild(inner, visitInner);
      };
      ts.forEachChild(node, visitInner);
      return;
    }

    if (ts.isCallExpression(node)) {
      const hook = getHookCallName(node);
      if (hook) {
        const pos = sourceFile.getLineAndCharacterOfPosition(node.getStart());
        if (sawReturn) {
          violations.push(
            `${relFile}:${pos.line + 1} (${fnName}) called ${hook} after a conditional/early return`
          );
        } else if (inConditionalOrNested) {
          violations.push(
            `${relFile}:${pos.line + 1} (${fnName}) called ${hook} conditionally`
          );
        }
      }
    }

    const nextConditional =
      inConditionalOrNested ||
      ts.isIfStatement(node) ||
      ts.isConditionalExpression(node) ||
      ts.isSwitchStatement(node) ||
      ts.isForStatement(node) ||
      ts.isForInStatement(node) ||
      ts.isForOfStatement(node) ||
      ts.isWhileStatement(node) ||
      ts.isDoStatement(node) ||
      (ts.isBinaryExpression(node) &&
        (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
          node.operatorToken.kind === ts.SyntaxKind.BarBarToken));

    ts.forEachChild(node, (child) =>
      visitNestedExprOrStmt(child, nextConditional)
    );
  };

  for (const stmt of body.statements) {
    visitNestedExprOrStmt(stmt, false);
    if (containsReturnStatement(stmt)) {
      sawReturn = true;
    }
  }

  return violations;
}

describe('renderer React hook rules', () => {
  it('never calls React hooks conditionally or after early returns in any TSX component', async () => {
    const rendererRoot = path.resolve(__dirname, '../src/renderer');
    const files = await collectTsxFiles(rendererRoot);
    expect(files.length).toBeGreaterThan(0);

    const violations: string[] = [];

    for (const absPath of files) {
      const code = await fs.readFile(absPath, 'utf-8');
      const sourceFile = ts.createSourceFile(
        absPath,
        code,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TSX
      );
      const relFile = path.relative(path.resolve(__dirname, '..'), absPath);

      for (const stmt of sourceFile.statements) {
        if (ts.isFunctionDeclaration(stmt) && stmt.body) {
          const name = stmt.name?.text ?? '<anonymous>';
          violations.push(
            ...findHookViolationsInFunctionBody(sourceFile, relFile, name, stmt.body)
          );
        } else if (ts.isVariableStatement(stmt)) {
          for (const decl of stmt.declarationList.declarations) {
            if (
              decl.initializer &&
              (ts.isArrowFunction(decl.initializer) ||
                ts.isFunctionExpression(decl.initializer)) &&
              ts.isBlock(decl.initializer.body)
            ) {
              const name = ts.isIdentifier(decl.name) ? decl.name.text : '<expr>';
              violations.push(
                ...findHookViolationsInFunctionBody(
                  sourceFile,
                  relFile,
                  name,
                  decl.initializer.body
                )
              );
            }
          }
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
