// SPDX-License-Identifier: MIT
export async function load(url, context, nextLoad) {
  const result = await nextLoad(url, context);
  if (!url.endsWith('/packages/cli/src/index.mjs')) return result;
  const source = String(result.source).replace(
    'export async function main(',
    'export async function main() { throw Object.assign(new Error("boom"), { code: "EACCES", syscall: "open", path: "/nowhere" }); }\nasync function unusedMain('
  );
  return { ...result, source, shortCircuit: true };
}
