/**
 * The trig-rounding heuristic behind `check.mjs`: finds Math.sin/cos/tan/atan2
 * results that reach server-rendered markup unrounded (a hydration-mismatch
 * risk). Node and the browser (and browsers among themselves) can disagree on
 * the last digits of these floats.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";

/**
 * Finds Math.sin/cos/tan/atan2 results in a portfolio folder's .ts and .tsx
 * files that reach a JSX attribute, JSX text, inline style or path/transform
 * string without a rounding step: Math.round/floor/ceil/trunc,
 * .toFixed/.toPrecision, the kit's round/polar/svgPath/svgPathWith/arcPath/
 * sectorPath, or any local or imported helper whose body rounds.
 *
 * Values that only feed effects, event handlers, rAF/loop callbacks, canvas or
 * DOM writes are ignored, since they never reach server-rendered markup.
 * Traces through variables, object keys, returned values, array .map/.push and
 * destructuring (about 6 hops per file) with the TypeScript parser — no type
 * checker — so rare false positives are possible. A raw value that leaves a
 * module through an export (`export const points = …`, `export function
 * polarRaw()`, `export { x }`, `export default x`) is followed into the
 * folder's files that import it by name or as the default (up to 3 modules
 * deep); namespace imports and re-exports are not followed.
 *
 * Returns [{ file, line, column, message }], anchored at the trig call; files
 * without trig cost one regex test.
 */
export function findUnroundedTrig(root, folderPath) {
  const TRIG_SOURCE = /\bMath\.(sin|cos|tan|atan2)\s*\(/;
  const MAX_MODULE_HOPS = 3;
  const folderFiles = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(join(dir, entry.name));
      else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith(".d.ts")) folderFiles.push(join(dir, entry.name));
    }
  };
  walk(folderPath);
  const texts = new Map(folderFiles.map((file) => [file, readFileSync(file, "utf8")]));
  const trigFiles = folderFiles.filter((file) => TRIG_SOURCE.test(texts.get(file)));
  if (!trigFiles.length) return [];

  const ts = createRequire(join(root, "package.json"))("typescript");
  const K = ts.SyntaxKind;
  const sources = new Map();
  const sourceOf = (file) => {
    if (!sources.has(file)) {
      const text = texts.get(file) ?? readFileSync(file, "utf8");
      sources.set(file, ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS));
    }
    return sources.get(file);
  };

  // The kit's rounding geometry (kit/geometry.ts); a local function of the same name must round on its own.
  const KIT_ROUNDERS = new Set(["round", "polar", "svgPath", "svgPathWith", "arcPath", "sectorPath"]);
  const BUILTIN_ROUNDER = /^Math\.(round|floor|ceil|trunc)$/;
  const ROUNDING_METHOD = new Set(["toFixed", "toPrecision"]);
  // Callbacks that only ever run in the browser after hydration.
  const CLIENT_ONLY =
    /^(use(Layout|Insertion)?Effect|useEffectEvent|useCallback|useImperativeHandle|useAnimationFrame|useInterval|use\w*(Frame|Loop|Raf|Tick|Ticker|Timer|Gesture)\w*|create\w*Loop|observe\w+|requestAnimationFrame|requestIdleCallback|setTimeout|setInterval|queueMicrotask|addEventListener|startTransition)$/;
  // Array methods whose result still carries the (raw) values passed to them.
  const CARRYING_METHODS = new Set(["map", "flatMap", "from", "of", "slice", "filter", "concat", "reverse", "toReversed", "sort", "toSorted", "join", "at", "find", "findLast", "flat", "reduce", "toString", "fill", "with", "entries", "values"]);
  const COLLECTING_METHODS = new Set(["push", "unshift", "splice", "set", "add"]);

  const unwrap = (node) => {
    let current = node;
    while (current && (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isNonNullExpression(current) || ts.isSatisfiesExpression?.(current) || ts.isTypeAssertionExpression?.(current)))
      current = current.expression;
    return current;
  };
  const nameOf = (expression) => {
    const node = unwrap(expression);
    if (!node) return "";
    if (ts.isIdentifier(node)) return node.text;
    if (node.kind === K.ThisKeyword) return "this";
    if (ts.isPropertyAccessExpression(node)) return `${nameOf(node.expression)}.${node.name.text}`;
    return "?";
  };
  const lastSegment = (name) => name.slice(name.lastIndexOf(".") + 1);
  const isFunctionLike = (node) => ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node);
  const isJsx = (expression) => {
    const node = unwrap(expression);
    if (!node) return false;
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) return true;
    if (ts.isConditionalExpression(node)) return isJsx(node.whenTrue) || isJsx(node.whenFalse);
    const logical = [K.AmpersandAmpersandToken, K.BarBarToken, K.QuestionQuestionToken];
    return ts.isBinaryExpression(node) && logical.includes(node.operatorToken.kind) && isJsx(node.right);
  };
  /** True when a function returns JSX (from its own body, not nested functions). */
  const returnsJsx = (fn) => {
    if (!fn.body) return false;
    if (!ts.isBlock(fn.body)) return isJsx(fn.body);
    let found = false;
    const visit = (node) => {
      if (found || (node !== fn.body && isFunctionLike(node))) return;
      if (ts.isReturnStatement(node) && node.expression && isJsx(node.expression)) found = true;
      else ts.forEachChild(node, visit);
    };
    visit(fn.body);
    return found;
  };

  /** A relative or "@/" import specifier → the .ts/.tsx file it names, or null. */
  const resolveImport = (file, spec) => {
    const base = spec.startsWith("@/") ? join(root, "src", spec.slice(2)) : spec.startsWith(".") ? resolve(dirname(file), spec) : null;
    if (!base) return null;
    return ["", ".ts", ".tsx", "/index.ts", "/index.tsx"].map((ext) => base + ext).find((candidate) => /\.tsx?$/.test(candidate) && existsSync(candidate)) ?? null;
  };

  /** Name → function node for every named function in a file. */
  const namedFunctions = (sf) => {
    const map = new Map();
    const visit = (node) => {
      if (ts.isFunctionDeclaration(node) && node.name) map.set(node.name.text, node);
      else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
        const init = unwrap(node.initializer);
        if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) map.set(node.name.text, init);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    return map;
  };

  /** Names of functions (local or imported) that round their result. */
  const rounderCache = new Map();
  const roundersOf = (file, sf, stack = new Set()) => {
    if (rounderCache.has(file)) return rounderCache.get(file);
    const rounders = new Set();
    rounderCache.set(file, rounders);
    stack.add(file);
    const fns = namedFunctions(sf);
    // Imported helpers (relative or "@/" modules), one level of re-export-free resolution.
    for (const statement of sf.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
      const bindings = statement.importClause?.namedBindings;
      if (!bindings || !ts.isNamedImports(bindings)) continue;
      const target = resolveImport(file, statement.moduleSpecifier.text);
      if (!target || stack.has(target)) continue;
      const imported = roundersOf(target, sourceOf(target), stack);
      for (const element of bindings.elements) {
        if (imported.has((element.propertyName ?? element.name).text)) rounders.add(element.name.text);
      }
    }
    const isRounder = (name) => BUILTIN_ROUNDER.test(name) || rounders.has(name) || (KIT_ROUNDERS.has(name) && !fns.has(name));
    const rounds = (node) => {
      let found = false;
      const visit = (child) => {
        if (found) return;
        if (ts.isCallExpression(child) && isRounder(nameOf(child.expression))) found = true;
        else if (ts.isPropertyAccessExpression(child) && ROUNDING_METHOD.has(child.name.text)) found = true;
        // A rounder passed by reference: `points.map(iso)`.
        else if (ts.isIdentifier(child) && rounders.has(child.text) && ts.isCallExpression(child.parent) && child.parent.arguments.includes(child)) found = true;
        else ts.forEachChild(child, visit);
      };
      visit(node);
      return found;
    };
    for (let changed = true; changed; ) {
      changed = false;
      for (const [name, fn] of fns) {
        if (!rounders.has(name) && fn.body && rounds(fn.body)) {
          rounders.add(name);
          changed = true;
        }
      }
    }
    // Rounding tags built by a factory: `const path = svgPathWith(3)`.
    const visitFactories = (node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
        const init = unwrap(node.initializer);
        if (init && ts.isCallExpression(init) && isRounder(nameOf(init.expression))) rounders.add(node.name.text);
      }
      ts.forEachChild(node, visitFactories);
    };
    visitFactories(sf);
    stack.delete(file);
    return rounders;
  };

  /** Folder files that import from `target`: { file, imported (export name), local (Identifier) }. */
  const importerCache = new Map();
  const importersOf = (target) => {
    if (importerCache.has(target)) return importerCache.get(target);
    const found = [];
    for (const file of folderFiles) {
      if (file === target || !texts.get(file).includes("import")) continue;
      const sf = sourceOf(file);
      for (const statement of sf.statements) {
        if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
        const clause = statement.importClause;
        if (!clause || clause.isTypeOnly || resolveImport(file, statement.moduleSpecifier.text) !== target) continue;
        if (clause.name) found.push({ file, imported: "default", local: clause.name });
        if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
          for (const element of clause.namedBindings.elements) {
            if (!element.isTypeOnly) found.push({ file, imported: (element.propertyName ?? element.name).text, local: element.name });
          }
        }
      }
    }
    importerCache.set(target, found);
    return found;
  };

  const analyses = new Map();
  const analysisOf = (file) => {
    if (!analyses.has(file)) analyses.set(file, analyze(file));
    return analyses.get(file);
  };

  /** Per-file indexes and tracers. `run(seed)` traces one value and also reports how it left the module. */
  function analyze(file) {
    const sf = sourceOf(file);
    const fns = namedFunctions(sf);
    const rounders = roundersOf(file, sf);
    const isRounderName = (name) => BUILTIN_ROUNDER.test(name) || rounders.has(name) || (KIT_ROUNDERS.has(name) && !fns.has(name));

    // Indexes for tracing names through the file.
    const identifiers = new Map();
    const propertyReads = new Map();
    const bindingElements = new Map();
    const trigCalls = [];
    const index = (map, key, node) => (map.get(key) ?? map.set(key, []).get(key)).push(node);
    const visit = (node) => {
      if (ts.isIdentifier(node)) {
        const parent = node.parent;
        const isName =
          (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
          (ts.isPropertyAssignment(parent) && parent.name === node) ||
          (ts.isJsxAttribute(parent) && parent.name === node) ||
          (ts.isBindingElement(parent) && parent.propertyName === node) ||
          ((ts.isVariableDeclaration(parent) || ts.isFunctionDeclaration(parent) || ts.isParameter(parent) || ts.isBindingElement(parent)) && parent.name === node) ||
          ts.isImportSpecifier(parent) ||
          ts.isImportClause(parent) ||
          ts.isExportSpecifier(parent) ||
          ts.isJsxOpeningElement(parent) ||
          ts.isJsxClosingElement(parent) ||
          ts.isJsxSelfClosingElement(parent);
        if (!isName) index(identifiers, node.text, node);
      } else if (ts.isPropertyAccessExpression(node)) {
        index(propertyReads, node.name.text, node);
      } else if (ts.isBindingElement(node) && ts.isIdentifier(node.name)) {
        index(bindingElements, (node.propertyName ?? node.name).getText(sf), node);
      } else if (ts.isCallExpression(node) && /^Math\.(sin|cos|tan|atan2)$/.test(nameOf(node.expression))) {
        trigCalls.push(node);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);

    // Names this module exports: `export { a as b }`, `export default a`, and exported declarations.
    const localExports = new Map();
    const addExport = (local, exported) => (localExports.get(local) ?? localExports.set(local, []).get(local)).push(exported);
    for (const statement of sf.statements) {
      if (ts.isExportDeclaration(statement) && !statement.moduleSpecifier && !statement.isTypeOnly && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) addExport((element.propertyName ?? element.name).text, element.name.text);
      } else if (ts.isExportAssignment(statement) && !statement.isExportEquals && ts.isIdentifier(statement.expression)) {
        addExport(statement.expression.text, "default");
      }
    }
    const hasModifier = (node, kind) => (ts.canHaveModifiers?.(node) ? ts.getModifiers(node) : node.modifiers)?.some((modifier) => modifier.kind === kind) ?? false;
    /** Export names of a top-level declaration, or []. */
    const exportNamesOf = (declared) => {
      let declaration = declared.parent;
      while (declaration && (ts.isBindingElement(declaration) || ts.isObjectBindingPattern(declaration) || ts.isArrayBindingPattern(declaration))) declaration = declaration.parent;
      let statement = null;
      if (declaration && ts.isVariableDeclaration(declaration)) statement = declaration.parent?.parent;
      else if (declaration && ts.isFunctionDeclaration(declaration)) statement = declaration;
      if (!statement || statement.parent !== sf) return [];
      const names = [...(localExports.get(declared.text) ?? [])];
      if (hasModifier(statement, K.ExportKeyword)) names.push(hasModifier(statement, K.DefaultKeyword) ? "default" : declared.text);
      return names;
    };

    const scopeOf = (node) => {
      let current = node.parent;
      while (current && !ts.isBlock(current) && !ts.isSourceFile(current) && !isFunctionLike(current)) current = current.parent;
      return current ?? sf;
    };
    const within = (node, scope) => node.pos >= scope.pos && node.end <= scope.end;

    /** Event handlers, effects, rAF/timer callbacks: they run after hydration. */
    const clientOnlyCache = new Map();
    const isClientOnlyFunction = (fn) => {
      if (clientOnlyCache.has(fn)) return clientOnlyCache.get(fn);
      let holder = fn.parent;
      while (holder && ts.isParenthesizedExpression(holder)) holder = holder.parent;
      let name = ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn) ? fn.name?.getText(sf) : null;
      if (holder && (ts.isVariableDeclaration(holder) || ts.isPropertyAssignment(holder)) && holder.initializer) name = holder.name.getText(sf);
      const result = Boolean(
        (name && (/^(on|handle)[A-Z]/.test(name) || CLIENT_ONLY.test(name))) ||
          (holder && ts.isCallExpression(holder) && holder.expression !== fn && CLIENT_ONLY.test(lastSegment(nameOf(holder.expression)))) ||
          (holder && ts.isJsxExpression(holder) && ts.isJsxAttribute(holder.parent) && /^on[A-Z]/.test(holder.parent.name.getText(sf))),
      );
      clientOnlyCache.set(fn, result);
      return result;
    };
    const inClientOnlyCode = (node) => {
      for (let current = node.parent; current; current = current.parent) {
        if (isFunctionLike(current) && isClientOnlyFunction(current)) return true;
      }
      return false;
    };

    const MAX_DEPTH = 6;
    let seen = new Set();
    let escapes = [];

    /** Follows a raw value upwards until it is rounded, discarded or reaches markup. */
    const follow = (start, depth, propKey) => {
      if (depth > MAX_DEPTH || inClientOnlyCode(start)) return null;
      let current = start;
      let key = propKey;
      for (let steps = 0; steps < 200; steps += 1) {
        const parent = current.parent;
        if (!parent || ts.isSourceFile(parent) || ts.isBlock(parent)) return null;

        if (ts.isCallExpression(parent)) {
          if (parent.expression === current) return null; // the value is being called
          const callee = nameOf(parent.expression);
          if (isRounderName(callee)) return null;
          const method = lastSegment(callee);
          // `values.map(round)`: a rounder passed by reference.
          if (parent.arguments.some((arg) => ts.isIdentifier(arg) && isRounderName(arg.text))) return null;
          if (CLIENT_ONLY.test(method)) return null;
          const target = unwrap(parent.expression);
          if (ts.isPropertyAccessExpression(target) && !callee.startsWith("Math.") && !CARRYING_METHODS.has(method)) {
            if (COLLECTING_METHODS.has(method)) {
              const receiver = unwrap(target.expression);
              if (receiver && ts.isIdentifier(receiver)) return traceName(receiver, depth + 1, key);
            }
            return null; // consumed by some API (canvas, DOM, audio…)
          }
          current = parent;
          continue;
        }
        if (ts.isNewExpression(parent) || ts.isDecorator(parent)) return null;
        if (ts.isPropertyAccessExpression(parent)) {
          if (ROUNDING_METHOD.has(parent.name.text)) return null;
          const call = parent.parent;
          if (call && ts.isCallExpression(call) && call.expression === parent) {
            if (!CARRYING_METHODS.has(parent.name.text)) return null;
            if (call.arguments.some((arg) => ts.isIdentifier(arg) && isRounderName(arg.text))) return null;
            // `raw.map((item) => <circle cx={round(item.x)} />)`: the elements reach markup only
            // through the callback, so follow its parameter instead of the element list.
            const callback = unwrap(call.arguments[0]);
            if ((parent.name.text === "map" || parent.name.text === "flatMap") && callback && isFunctionLike(callback) && returnsJsx(callback)) {
              const param = callback.parameters[0];
              return param ? traceBinding(param.name, depth + 1, key) : null;
            }
            current = call;
            continue;
          }
          if (parent.name.text === "length") return null;
          current = parent;
          continue;
        }
        if (ts.isElementAccessExpression(parent)) {
          if (parent.argumentExpression === current) return null;
          current = parent;
          continue;
        }
        if (ts.isTaggedTemplateExpression(parent)) {
          const tag = unwrap(parent.tag);
          if (isRounderName(nameOf(tag)) || (ts.isCallExpression(tag) && isRounderName(nameOf(tag.expression)))) return null;
          current = parent;
          continue;
        }
        if (ts.isBinaryExpression(parent)) {
          const op = parent.operatorToken.kind;
          const assignment = op >= K.FirstAssignment && op <= K.LastAssignment;
          if (assignment) {
            if (parent.left === current) return null;
            const left = unwrap(parent.left);
            if (ts.isIdentifier(left)) return traceName(left, depth + 1, key);
            if (ts.isElementAccessExpression(left)) {
              const receiver = unwrap(left.expression);
              return receiver && ts.isIdentifier(receiver) ? traceName(receiver, depth + 1, key) : null;
            }
            if (ts.isPropertyAccessExpression(left)) {
              // DOM / ref writes happen after hydration.
              if (/\b(style|current|dataset|textContent|innerHTML)\b/.test(left.getText(sf))) return null;
              return traceProperty(left.name.text, depth + 1);
            }
            return null;
          }
          const comparison = [K.LessThanToken, K.GreaterThanToken, K.LessThanEqualsToken, K.GreaterThanEqualsToken, K.EqualsEqualsToken, K.EqualsEqualsEqualsToken, K.ExclamationEqualsToken, K.ExclamationEqualsEqualsToken, K.InstanceOfKeyword, K.InKeyword, K.CommaToken];
          if (comparison.includes(op)) return null;
          current = parent;
          continue;
        }
        if (ts.isConditionalExpression(parent)) {
          if (parent.condition === current) return null;
          current = parent;
          continue;
        }
        if (ts.isPropertyAssignment(parent)) {
          if (parent.name === current) return null;
          key ??= ts.isIdentifier(parent.name) || ts.isStringLiteral(parent.name) ? parent.name.text : null;
          current = parent.parent;
          continue;
        }
        if (ts.isShorthandPropertyAssignment(parent)) {
          key ??= parent.name.text;
          current = parent.parent;
          continue;
        }
        if (ts.isJsxExpression(parent)) {
          const holder = parent.parent;
          if (ts.isJsxAttribute(holder)) {
            const attr = holder.name.getText(sf);
            if (/^on[A-Z]/.test(attr) || attr === "key" || attr === "ref") return null;
            return { node: parent, what: `${attr}={…}` };
          }
          return { node: parent, what: "JSX text" };
        }
        if (ts.isJsxSpreadAttribute(parent)) return { node: parent, what: "spread props" };
        if (ts.isVariableDeclaration(parent)) {
          if (parent.initializer !== current) return null;
          return traceBinding(parent.name, depth + 1, key);
        }
        if (ts.isExportAssignment(parent)) {
          if (!parent.isExportEquals) escapes.push({ name: "default", key, isFunction: false });
          return null;
        }
        if (ts.isReturnStatement(parent)) {
          let fn = parent.parent;
          while (fn && !isFunctionLike(fn)) fn = fn.parent;
          if (!fn) return null;
          const exit = leaveFunction(fn, depth, key);
          if (exit === "continue") {
            current = fn;
            continue;
          }
          return exit;
        }
        if (ts.isArrowFunction(parent)) {
          if (parent.body !== current) return null;
          const exit = leaveFunction(parent, depth, key);
          if (exit === "continue") {
            current = parent;
            continue;
          }
          return exit;
        }
        if (ts.isExpressionStatement(parent) || ts.isIfStatement(parent) || ts.isWhileStatement(parent) || ts.isDoStatement(parent) || ts.isForStatement(parent) || ts.isForOfStatement(parent) || ts.isForInStatement(parent) || ts.isSwitchStatement(parent) || ts.isCaseClause(parent) || ts.isThrowStatement(parent) || ts.isParameter(parent) || ts.isPropertyDeclaration(parent) || ts.isTypeOfExpression(parent) || ts.isVoidExpression(parent) || ts.isAwaitExpression(parent))
          return null;
        current = parent;
      }
      return null;
    };

    /** A function's return value flows to its call sites (or to the call it is passed into). */
    const leaveFunction = (fn, depth, key) => {
      let holder = fn.parent;
      while (holder && ts.isParenthesizedExpression(holder)) holder = holder.parent;
      if (holder && (ts.isCallExpression(holder) || ts.isJsxExpression(holder))) return "continue";
      let name = null;
      if (ts.isFunctionDeclaration(fn) && fn.name) name = fn.name;
      else if (holder && ts.isVariableDeclaration(holder) && ts.isIdentifier(holder.name)) name = holder.name;
      else if (holder && (ts.isPropertyAssignment(holder) || ts.isMethodDeclaration(holder)) && ts.isIdentifier(holder.name)) return traceProperty(holder.name.text, depth + 1, null, true);
      if (ts.isMethodDeclaration(fn) && ts.isIdentifier(fn.name)) return traceProperty(fn.name.text, depth + 1, null, true);
      if (!name || /^(on|handle)[A-Z]/.test(name.text) || CLIENT_ONLY.test(name.text)) return null;
      return traceName(name, depth + 1, key, true);
    };

    const traceBinding = (pattern, depth, key) => {
      if (ts.isIdentifier(pattern)) return traceName(pattern, depth, key);
      for (const element of pattern.elements) {
        if (ts.isOmittedExpression(element)) continue;
        const elementKey = element.propertyName?.getText(sf) ?? (ts.isIdentifier(element.name) ? element.name.text : null);
        if (ts.isObjectBindingPattern(pattern) && key && elementKey !== key) continue;
        const hit = traceBinding(element.name, depth, ts.isObjectBindingPattern(pattern) ? null : key);
        if (hit) return hit;
      }
      return null;
    };

    /**
     * Every read of a declared name in its scope; calls of a function follow the call's result.
     * An exported name also escapes to the modules that import it (see `run`).
     */
    const traceName = (declared, depth, key, isFunction = false) => {
      const id = `n:${declared.pos}:${key}`;
      if (seen.has(id) || depth > MAX_DEPTH) return null;
      seen.add(id);
      for (const name of exportNamesOf(declared)) escapes.push({ name, key, isFunction });
      const scope = scopeOf(ts.isVariableDeclaration(declared.parent) || ts.isFunctionDeclaration(declared.parent) || ts.isBindingElement(declared.parent) ? declared.parent : declared);
      let iterated = false;
      for (const ref of identifiers.get(declared.text) ?? []) {
        if (ref === declared || !within(ref, scope)) continue;
        let start = ref;
        if (isFunction) {
          const call = ref.parent;
          if (!(ts.isCallExpression(call) && call.expression === ref)) continue;
          start = call;
        }
        // A raw object/array: only its keyed member is raw. Follow `name.key`
        // reads directly; when the value is iterated (`name.map(…)`, `name[i]`)
        // its elements reach callback parameters, so fall back to every `.key`
        // read in the file.
        if (key && !isFunction) {
          const parent = ref.parent;
          if (ts.isPropertyAccessExpression(parent) && parent.expression === ref) {
            if (parent.name.text === key) {
              const hit = follow(parent, depth, null);
              if (hit) return hit;
            } else if (CARRYING_METHODS.has(parent.name.text)) iterated = true;
            continue;
          }
          if (ts.isElementAccessExpression(parent) && parent.expression === ref) {
            iterated = true;
            continue;
          }
        }
        const hit = follow(start, depth, key);
        if (hit) return hit;
      }
      return iterated ? traceProperty(key, depth + 1, declared.text) : null;
    };

    /** True when `read` is `param.key` and `param` is a callback parameter of `owner.map(…)` etc. */
    const readsElementOf = (read, owner) => {
      const receiver = unwrap(read.expression);
      if (!receiver || !ts.isIdentifier(receiver)) return false;
      for (let fn = read.parent; fn; fn = fn.parent) {
        if (!isFunctionLike(fn)) continue;
        if (!fn.parameters.some((param) => ts.isIdentifier(param.name) && param.name.text === receiver.text)) continue;
        const call = fn.parent;
        return Boolean(call && ts.isCallExpression(call) && nameOf(call.expression).startsWith(`${owner}.`));
      }
      return false;
    };

    /**
     * Reads of `.key` anywhere in the file (and `{ key }` destructuring).
     * With `owner`, reads on callback parameters of `owner.map(…)` come first,
     * so the reported markup site is the likely one.
     */
    const traceProperty = (key, depth, owner = null, isMethod = false) => {
      const id = `p:${key}:${isMethod}`;
      if (seen.has(id) || depth > MAX_DEPTH) return null;
      seen.add(id);
      const reads = [...(propertyReads.get(key) ?? [])];
      if (owner) reads.sort((a, b) => Number(readsElementOf(b, owner)) - Number(readsElementOf(a, owner)));
      for (const read of reads) {
        let start = read;
        if (isMethod) {
          const call = read.parent;
          if (!(ts.isCallExpression(call) && call.expression === read)) continue;
          start = call;
        }
        const hit = follow(start, depth, null);
        if (hit) return hit;
      }
      if (!isMethod) {
        for (const element of bindingElements.get(key) ?? []) {
          const hit = traceName(element.name, depth + 1, null);
          if (hit) return hit;
        }
      }
      return null;
    };

    return {
      file,
      sf,
      trigCalls,
      /** Traces one value; `hit` is the markup it reaches, `escapes` the exports it left through. */
      run(seed) {
        seen = new Set();
        escapes = [];
        const hit = seed.call ? follow(seed.call, 0, null) : traceName(seed.local, 1, seed.key, seed.isFunction);
        return { hit, escapes };
      },
    };
  }

  const at = (sf, node) => sf.getLineAndCharacterOfPosition(node.getStart(sf));
  const warnings = [];
  for (const file of trigFiles) {
    const origin = analysisOf(file);
    for (const call of origin.trigCalls) {
      const queue = [{ analysis: origin, seed: { call }, hops: 0 }];
      const visited = new Set();
      while (queue.length) {
        const { analysis, seed, hops } = queue.shift();
        const { hit, escapes } = analysis.run(seed);
        if (hit) {
          const from = at(origin.sf, call);
          const to = at(analysis.sf, hit.node);
          const where = analysis.file === file ? `(line ${to.line + 1})` : `in ${relative(folderPath, analysis.file).replaceAll("\\", "/")} (line ${to.line + 1})`;
          warnings.push({
            file,
            line: from.line + 1,
            column: from.character + 1,
            message: `${nameOf(call.expression)}() result reaches ${hit.what} ${where} unrounded; server and browser can differ in the last digits and break hydration. Round it with round()/polar()/svgPath from @/portfolios/kit, Math.round or .toFixed`,
          });
          break;
        }
        if (hops >= MAX_MODULE_HOPS) continue;
        for (const escape of escapes) {
          for (const importer of importersOf(analysis.file)) {
            if (importer.imported !== escape.name) continue;
            const id = `${importer.file}|${importer.local.pos}|${escape.key}|${escape.isFunction}`;
            if (visited.has(id)) continue;
            visited.add(id);
            queue.push({ analysis: analysisOf(importer.file), seed: { local: importer.local, key: escape.key, isFunction: escape.isFunction }, hops: hops + 1 });
          }
        }
      }
    }
  }
  return warnings;
}
