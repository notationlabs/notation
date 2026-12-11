import type { Plugin } from "rolldown";
import { declaredBy, parseModule, unwrap, type Node } from "./ast";

/**
 * Returns the code of a bundled Worker module with its default-exported
 * class also exported by name. Returns undefined if the module needs no
 * change, because its default export isn't a class declared in the module,
 * or because another name already exports the class.
 *
 * Cloudflare refuses to upload a Worker whose default export has no event
 * handler, such as a `WorkerEntrypoint` class with only RPC methods, unless
 * a named export is a function or a class. It fails with "The uploaded
 * script has no registered event handlers. (10068)". The class is exported
 * under its own name, or under that name with a suffix such as `Github_1`
 * when the module already exports another value under the name.
 *
 * @param file Names the module in a syntax error.
 */
export function exportEntrypointByName(
  file: string,
  code: string,
): string | undefined {
  const { body } = parseModule(file, code);
  const exported = new Map<string, string>();
  const classes = new Set<string>();
  for (const statement of body) {
    if (statement.type === "ExportNamedDeclaration" && statement.source) {
      // A re-export from an external module, such as `cloudflare:workers`,
      // takes a name but exports no local.
      for (const specifier of statement.specifiers) {
        exported.set(nameOf(specifier.exported), "");
      }
    } else if (statement.type === "ExportAllDeclaration") {
      if (statement.exported) exported.set(nameOf(statement.exported), "");
    } else if (statement.type === "ExportNamedDeclaration") {
      if (statement.declaration) {
        addClasses(statement.declaration, classes);
        for (const name of declaredBy(statement)) {
          exported.set(name, name);
        }
      }
      for (const specifier of statement.specifiers) {
        exported.set(nameOf(specifier.exported), nameOf(specifier.local));
      }
    } else if (statement.type === "ExportDefaultDeclaration") {
      const declaration = statement.declaration;
      if (declaration.type === "ClassDeclaration" && declaration.id) {
        classes.add(declaration.id.name);
        exported.set("default", declaration.id.name);
      } else if (declaration.type === "Identifier") {
        exported.set("default", declaration.name);
      }
    } else {
      addClasses(statement, classes);
    }
  }
  const local = exported.get("default");
  if (!local || !classes.has(local)) return undefined;
  for (const [name, target] of exported) {
    if (name !== "default" && target === local) return undefined;
  }
  let name = local;
  for (let suffix = 1; exported.has(name); suffix++) {
    name = `${local}_${suffix}`;
  }
  const separator = code.endsWith("\n") ? "" : "\n";
  const specifier = name === local ? local : `${local} as ${name}`;
  return `${code}${separator}export { ${specifier} };\n`;
}

/**
 * Adds the names of the classes that a top-level statement declares, as
 * `class Github {}` or as `var Github = class {}`, which Rolldown writes.
 */
function addClasses(node: Node, classes: Set<string>) {
  if (node.type === "ClassDeclaration" && node.id) {
    classes.add(node.id.name);
  } else if (node.type === "VariableDeclaration") {
    for (const declarator of node.declarations) {
      if (
        declarator.id.type === "Identifier" &&
        declarator.init &&
        unwrap(declarator.init).type === "ClassExpression"
      ) {
        classes.add(declarator.id.name);
      }
    }
  }
}

const nameOf = (node: Node): string => node.name ?? node.value;

/**
 * A Rolldown plugin that exports the default-exported class of a Worker's
 * bundle by name. See `exportEntrypointByName`.
 */
export const entrypointExportPlugin: Plugin = {
  name: "notation-workerd-entrypoint-export",
  renderChunk(code, chunk) {
    if (!chunk.isEntry || !chunk.exports.includes("default")) return null;
    return exportEntrypointByName(chunk.fileName, code) ?? null;
  },
};
