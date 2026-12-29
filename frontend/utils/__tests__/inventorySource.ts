import * as ts from 'typescript';
import { parse } from '@babel/parser';
import generate from '@babel/generator';

// Reprint parsed source, retaining literal values, calls and ordering but not
// formatter whitespace or optional trailing commas.
export const inventorySource = (
    source: string,
    file = 'source.tsx'
): string => {
    const tree = parse(source, {
        sourceType: 'unambiguous',
        plugins: file.endsWith('.ts') ? ['typescript'] : ['typescript', 'jsx'],
    });
    const normalize = (node: any) => {
        if (!node || typeof node !== 'object') return;
        if (node.type === 'StringLiteral') delete node.extra;
        Object.values(node).forEach((value) =>
            Array.isArray(value) ? value.forEach(normalize) : normalize(value)
        );
    };
    normalize(tree);
    return generate(tree, {
        compact: true,
        comments: false,
        jsescOption: { quotes: 'single' },
    }).code;
};

export const namedInventorySource = (source: string, name: string): string => {
    const tree = ts.createSourceFile(
        'source.tsx',
        source,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TSX
    );
    const matches: string[] = [];
    const visit = (node: ts.Node) => {
        if (
            (ts.isVariableDeclaration(node) ||
                ts.isFunctionDeclaration(node)) &&
            node.name &&
            ts.isIdentifier(node.name) &&
            node.name.text === name
        )
            matches.push(
                ts.isVariableDeclaration(node)
                    ? `const ${node.getText(tree)};`
                    : node.getText(tree)
            );
        ts.forEachChild(node, visit);
    };
    visit(tree);
    if (matches.length !== 1)
        throw new Error(`INVENTORY_FUNCTION_COUNT:${name}:${matches.length}`);
    return inventorySource(matches[0]);
};
