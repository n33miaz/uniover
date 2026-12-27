// Reads the call graph of the agent composition modules for `check-registries.mjs`. Plain text parsing, no state.

/** Top-level Python functions of a module: name -> body text. */
export function pythonFunctions(source) {
  const functions = new Map();
  const lines = source.split('\n');
  let name = null;
  let body = [];
  const flush = () => {
    if (name) functions.set(name, body.join('\n'));
  };
  for (const line of lines) {
    const def = /^(?:async\s+)?def\s+(\w+)\s*\(/.exec(line);
    if (def) {
      flush();
      name = def[1];
      body = [line];
    } else if (name && line.length > 0 && !/^\s/.test(line) && !line.startsWith(')')) {
      flush();
      name = null;
      body = [];
    } else if (name) {
      body.push(line);
    }
  }
  flush();
  return functions;
}

/** Names a module imports from its sibling modules in `dir`: local name -> `<file>:<function>`. */
export function siblingImports(source, dir) {
  const names = new Map();
  for (const m of source.matchAll(/^from uniover_agent\.composition\.(\w+) import (?:\(([^)]*)\)|([^(\n]+))/gm)) {
    for (const item of (m[2] ?? m[3]).replace(/#.*/g, '').split(',')) {
      const name = /^\s*(\w+)(?:\s+as\s+(\w+))?\s*$/.exec(item);
      if (name) names.set(name[2] ?? name[1], `${dir}/${m[1]}.py:${name[1]}`);
    }
  }
  return names;
}

/** Keys of `rootKey` and everything it calls, in its own module or through an import from a sibling module. */
export function reachable(functions, rootKey) {
  const seen = new Set();
  const stack = [rootKey];
  while (stack.length > 0) {
    const current = stack.pop();
    if (seen.has(current) || !functions.has(current)) continue;
    seen.add(current);
    const { file, body, imports } = functions.get(current);
    for (const m of body.matchAll(/\b(\w+)\(/g)) {
      const own = `${file}:${m[1]}`;
      stack.push(functions.has(own) ? own : imports.get(m[1]));
    }
  }
  return seen;
}
