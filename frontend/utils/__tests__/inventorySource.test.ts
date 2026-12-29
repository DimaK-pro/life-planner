import { inventorySource, namedInventorySource } from './inventorySource';

it('normalizes only syntax presentation while preserving literal values and operation order', () => {
    const compact =
        "const commit=async()=>{await read('owner');publish(value);};";
    const formatted =
        'const commit = async () => {\n await read("owner",);\n publish(value);\n};';
    expect(inventorySource(formatted)).toBe(inventorySource(compact));
    for (const changed of [
        compact.replace("'owner'", "'other'"),
        compact.replace(
            "await read('owner');publish(value);",
            "publish(value);await read('owner');"
        ),
    ])
        expect(inventorySource(changed)).not.toBe(inventorySource(compact));
    expect(inventorySource('revision > readRevision')).not.toBe(
        inventorySource('revision < readRevision')
    );
});

it('extracts exactly one complete named function and rejects missing or duplicate scopes', () => {
    const source =
        'const commit = async () => { if (ready) { await read(); } publish(value); }; const other = () => {}';
    expect(namedInventorySource(source, 'commit')).toContain(
        'await read();}publish(value);'
    );
    expect(() => namedInventorySource(source, 'missing')).toThrow(
        'INVENTORY_FUNCTION_COUNT'
    );
    expect(() =>
        namedInventorySource(source + '; function commit() {}', 'commit')
    ).toThrow('INVENTORY_FUNCTION_COUNT');
});
