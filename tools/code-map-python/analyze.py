"""Read-only Python source analyser for Visual Structure Canvas."""
import ast
import hashlib
import json
import os
import sys

IGNORED = {".git", "node_modules", "releases", "dist", "build", "out", ".dotnet", ".codex", ".agents", ".vs", ".idea", "bin", "obj", "coverage", "capsules", "__pycache__", ".venv", "venv", "СИСТЕМА ПАМЯТИ И УПРАВЛЕНИЯ", "Система памяти и управления"}

def relative(root, path):
    return os.path.relpath(path, root).replace("\\", "/")

def node_range(source, node):
    lines = source.splitlines(keepends=True)
    start = sum(len(line) for line in lines[:node.lineno - 1]) + node.col_offset
    end = sum(len(line) for line in lines[:node.end_lineno - 1]) + node.end_col_offset
    return start, end

def signature(source, node):
    start, end = node_range(source, node)
    return " ".join(source[start:end].split())[:280]

def function_parameters(node):
    args = node.args
    positional = list(args.posonlyargs) + list(args.args)
    defaults = [None] * (len(positional) - len(args.defaults)) + list(args.defaults)
    result = []
    for argument, default in zip(positional, defaults):
        result.append({"name": argument.arg, "type": ast.unparse(argument.annotation) if argument.annotation else "", "optional": default is not None, "rest": False, "keywordOnly": False, "defaultValue": ast.unparse(default) if default else None})
    if args.vararg:
        result.append({"name": args.vararg.arg, "type": ast.unparse(args.vararg.annotation) if args.vararg.annotation else "", "optional": True, "rest": True, "keywordOnly": False, "defaultValue": None})
    for argument, default in zip(args.kwonlyargs, args.kw_defaults):
        result.append({"name": argument.arg, "type": ast.unparse(argument.annotation) if argument.annotation else "", "optional": default is not None, "rest": False, "keywordOnly": True, "defaultValue": ast.unparse(default) if default else None})
    if args.kwarg:
        result.append({"name": args.kwarg.arg, "type": ast.unparse(args.kwarg.annotation) if args.kwarg.annotation else "", "optional": True, "rest": True, "keywordOnly": True, "defaultValue": None})
    return result

def walk(root):
    for directory, directories, files in os.walk(root):
        directories[:] = [item for item in directories if item not in IGNORED]
        for name in files:
            if name.endswith(".py"):
                yield os.path.join(directory, name)

def analyze(root):
    files, symbols, edges, diagnostics = [], [], [], []
    for absolute_path in sorted(walk(root)):
        rel = relative(root, absolute_path)
        file_id = f"file:{rel}"
        try:
            source = open(absolute_path, "r", encoding="utf-8").read()
            tree = ast.parse(source, filename=rel)
        except (OSError, SyntaxError, UnicodeError) as error:
            diagnostics.append({"filePath": rel, "line": getattr(error, "lineno", 0) or 0, "column": getattr(error, "offset", 0) or 0, "category": "syntax", "message": str(error)})
            continue
        records = [{"id": file_id, "kind": "file", "name": os.path.basename(rel), "qualifiedName": rel, "parentId": None, "fileId": file_id, "filePath": rel, "language": "python", "exported": False, "exportName": None, "parameters": [], "signature": rel, "start": 0, "end": len(source), "startLine": 1, "startColumn": 1, "endLine": source.count("\n") + 1, "endColumn": 1}]
        imports, exports, unresolved_calls = [], [], []
        def visit(nodes, parent_id=None, parent_qualified=""):
            for node in nodes:
                if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                    kind = "class" if isinstance(node, ast.ClassDef) else "function"
                    name = node.name
                    qualified_name = f"{parent_qualified}.{name}" if parent_qualified else name
                    start, end = node_range(source, node)
                    exported = not name.startswith("_") and parent_id is None
                    parameters = function_parameters(node) if kind == "function" else []
                    parameter_types = ",".join(item["type"] or "_" for item in parameters)
                    suffix = f"({parameter_types})" if kind == "function" else ""
                    record_id = f"python:{rel}#{qualified_name}{suffix}"
                    record = {"id": record_id, "kind": kind, "name": name, "qualifiedName": qualified_name, "parentId": parent_id, "fileId": file_id, "filePath": rel, "language": "python", "exported": exported, "exportName": name if exported else None, "parameters": parameters, "signature": signature(source, node), "start": start, "end": end, "startLine": node.lineno, "startColumn": node.col_offset + 1, "endLine": node.end_lineno, "endColumn": node.end_col_offset + 1}
                    records.append(record)
                    if exported: exports.append(name)
                    if kind == "function":
                        class Calls(ast.NodeVisitor):
                            def visit_FunctionDef(self, child):
                                if child is node: self.generic_visit(child)
                            def visit_AsyncFunctionDef(self, child):
                                if child is node: self.generic_visit(child)
                            def visit_Lambda(self, child):
                                return
                            def visit_Call(self, child):
                                called = child.func.id if isinstance(child.func, ast.Name) else child.func.attr if isinstance(child.func, ast.Attribute) else None
                                if called: unresolved_calls.append((record_id, called, child.lineno))
                                self.generic_visit(child)
                        Calls().visit(node)
                    visit(node.body, record_id, qualified_name)
                elif isinstance(node, (ast.Import, ast.ImportFrom)):
                    imports.append(node.module or "" if isinstance(node, ast.ImportFrom) else ", ".join(item.name for item in node.names))
                elif hasattr(node, "body") and isinstance(node.body, list):
                    visit(node.body, parent_id, parent_qualified)
        visit(tree.body)
        for record in records[1:]:
            if record["parentId"]: edges.append({"type": "contains", "from": record["parentId"], "to": record["id"], "confidence": "high"})
        functions_by_name = {}
        for record in records:
            if record["kind"] == "function": functions_by_name.setdefault(record["name"], []).append(record)
        for source_id, called_name, line in unresolved_calls:
            targets = functions_by_name.get(called_name, [])
            if len(targets) == 1:
                edges.append({"type": "calls", "from": source_id, "to": targets[0]["id"], "confidence": "high", "line": line})
        stat = os.stat(absolute_path)
        files.append({"id": file_id, "path": rel, "language": "python", "size": stat.st_size, "mtimeMs": round(stat.st_mtime * 1000), "hash": hashlib.sha256(source.encode("utf-8")).hexdigest(), "symbolIds": [item["id"] for item in records], "imports": imports, "exports": exports})
        symbols.extend(records)
    return {"files": files, "symbols": symbols, "edges": edges, "diagnostics": diagnostics}

if __name__ == "__main__":
    if len(sys.argv) != 3 or sys.argv[1] != "--root" or not os.path.isabs(sys.argv[2]):
        raise SystemExit("Usage: analyze.py --root <absolute-project-directory>")
    print(json.dumps(analyze(os.path.abspath(sys.argv[2])), ensure_ascii=False))
