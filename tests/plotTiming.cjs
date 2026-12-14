// Node 20 cannot import TypeScript directly. Use the same decoder and clock
// as the application in both the recording and plotting tests.
const { readFileSync } = require('node:fs');
const ts = require('typescript');
const filename = require.resolve('../src/components/plotTiming.ts');
const { outputText } = ts.transpileModule(readFileSync(filename, 'utf8'), {
    fileName: filename,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
new Function('exports', 'require', outputText)(module.exports, require);