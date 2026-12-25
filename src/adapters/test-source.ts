// 04 §5.1: the body of one test, found by its title path, for the flaky.root-cause prompt.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import ts from 'typescript';

const DESCRIBE = /^(test\.)?describe(\.(only|skip|fixme|serial|parallel))*$/;
const TEST = /^(test|it)(\.(only|skip|fixme|fail|slow))?$/;

function titleOf(call: ts.CallExpression): string | null {
  const [first] = call.arguments;
  return first && (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first))
    ? first.text
    : null;
}

/**
 * The test(...) / it(...) call whose describe titles and title equal titlePath, up to maxLines
 * lines; null when the file or the test is not found.
 */
export async function testSourceExcerpt(
  repoPath: string,
  file: string,
  titlePath: string[],
  maxLines = 150,
): Promise<string | null> {
  let text: string;
  try {
    text = await readFile(join(repoPath, file), 'utf8');
  } catch {
    return null;
  }
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const hit: { node: ts.Node | null } = { node: null };
  const visit = (node: ts.Node, describes: string[]): void => {
    if (hit.node) return;
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText(source);
      const title = titleOf(node);
      if (title !== null && DESCRIBE.test(callee)) {
        node.arguments.forEach((a) => {
          visit(a, [...describes, title]);
        });
        return;
      }
      const path = [...describes, title];
      if (
        title !== null &&
        TEST.test(callee) &&
        path.length === titlePath.length &&
        path.every((t, i) => t === titlePath[i])
      ) {
        hit.node = node;
        return;
      }
    }
    ts.forEachChild(node, (child) => {
      visit(child, describes);
    });
  };
  visit(source, []);
  const { node } = hit;
  if (node === null) return null;
  const start = source.getLineAndCharacterOfPosition(node.getStart(source)).line;
  const end = source.getLineAndCharacterOfPosition(node.getEnd()).line;
  const lines = text.split('\n').slice(start, end + 1);
  return lines.length > maxLines
    ? [...lines.slice(0, maxLines), '…[truncated]'].join('\n')
    : lines.join('\n');
}
