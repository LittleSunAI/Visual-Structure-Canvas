using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;

static class Program
{
    private static readonly HashSet<string> IgnoredDirectories = new(StringComparer.OrdinalIgnoreCase)
    {
        ".git", "node_modules", "releases", "dist", "build", "out", ".dotnet", ".codex", ".agents", ".vs", ".idea", "bin", "obj", "coverage", "capsules", "СИСТЕМА ПАМЯТИ И УПРАВЛЕНИЯ", "Система памяти и управления"
    };

    public static async Task<int> Main(string[] args)
    {
        var rootIndex = Array.IndexOf(args, "--root");
        if (rootIndex < 0 || rootIndex + 1 >= args.Length || !Path.IsPathFullyQualified(args[rootIndex + 1]))
        {
            await Console.Error.WriteLineAsync("Usage: CodeMapRoslyn --root <absolute-project-directory>");
            return 2;
        }

        try
        {
            var root = Path.GetFullPath(args[rootIndex + 1]);
            var scanner = new Scanner(root);
            Console.WriteLine(JsonSerializer.Serialize(scanner.Scan(), new JsonSerializerOptions { PropertyNamingPolicy = JsonNamingPolicy.CamelCase }));
            return 0;
        }
        catch (Exception error)
        {
            await Console.Error.WriteLineAsync(error.ToString());
            return 1;
        }
    }

    private sealed class Scanner(string root)
    {
        private readonly string _root = root;
        private readonly List<Dictionary<string, object?>> _files = [];
        private readonly List<Dictionary<string, object?>> _symbols = [];
        private readonly List<Dictionary<string, object?>> _edges = [];
        private readonly List<Dictionary<string, object?>> _diagnostics = [];

        public object Scan()
        {
            foreach (var source in EnumerateSources(_root).OrderBy(path => path, StringComparer.OrdinalIgnoreCase)) ScanFile(source);
            return new { files = _files, symbols = _symbols, edges = _edges, diagnostics = _diagnostics };
        }

        private IEnumerable<string> EnumerateSources(string directory)
        {
            foreach (var entry in Directory.EnumerateFileSystemEntries(directory))
            {
                if (Directory.Exists(entry))
                {
                    if (!IgnoredDirectories.Contains(Path.GetFileName(entry))) foreach (var nested in EnumerateSources(entry)) yield return nested;
                }
                else if (Path.GetExtension(entry).Equals(".cs", StringComparison.OrdinalIgnoreCase)) yield return entry;
            }
        }

        private void ScanFile(string absolutePath)
        {
            var relativePath = Path.GetRelativePath(_root, absolutePath).Replace('\\', '/');
            var text = File.ReadAllText(absolutePath);
            var tree = CSharpSyntaxTree.ParseText(text, path: relativePath);
            var root = tree.GetCompilationUnitRoot();
            var fileId = $"file:{relativePath}";
            var fileSymbols = new List<string> { fileId };
            var fileInfo = new FileInfo(absolutePath);
            var endPosition = tree.GetLineSpan(root.Span).EndLinePosition;
            _symbols.Add(Symbol(fileId, "file", Path.GetFileName(relativePath), null, fileId, relativePath, 1, 1, endPosition.Line + 1, endPosition.Character + 1, relativePath, false, null, 0, text.Length, qualifiedName: relativePath));

            foreach (var node in root.DescendantNodes())
            {
                var parentId = FindParentId(node, relativePath);
                var symbol = TrySymbol(node, fileId, relativePath, parentId);
                if (symbol is null) continue;
                var id = (string)symbol["id"]!;
                _symbols.Add(symbol); fileSymbols.Add(id);
                if (parentId is not null) _edges.Add(new Dictionary<string, object?> { ["type"] = "contains", ["from"] = parentId, ["to"] = id, ["confidence"] = "high" });
            }
            RecordLocalCalls(root, relativePath, fileId);

            foreach (var diagnostic in tree.GetDiagnostics().Where(item => item.Severity >= DiagnosticSeverity.Warning))
            {
                var line = diagnostic.Location.GetLineSpan().StartLinePosition;
                _diagnostics.Add(new Dictionary<string, object?> { ["filePath"] = relativePath, ["line"] = line.Line + 1, ["column"] = line.Character + 1, ["category"] = "syntax", ["message"] = diagnostic.GetMessage() });
            }
            _files.Add(new Dictionary<string, object?>
            {
                ["id"] = fileId, ["path"] = relativePath, ["language"] = "csharp", ["size"] = fileInfo.Length, ["mtimeMs"] = new DateTimeOffset(fileInfo.LastWriteTimeUtc).ToUnixTimeMilliseconds(),
                ["hash"] = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(text))).ToLowerInvariant(), ["symbolIds"] = fileSymbols, ["imports"] = root.Usings.Select(item => item.Name?.ToString()).Where(item => item is not null).ToArray(), ["exports"] = Array.Empty<string>()
            });
        }

        private static string? FindParentId(SyntaxNode node, string relativePath)
        {
            for (var current = node.Parent; current is not null; current = current.Parent)
            {
                var name = NodeName(current);
                if (name is null) continue;
                var kind = NodeKind(current);
                if (kind is null) continue;
                return SymbolId(relativePath, current);
            }
            return null;
        }

        private Dictionary<string, object?>? TrySymbol(SyntaxNode node, string fileId, string relativePath, string? parentId)
        {
            var kind = NodeKind(node); var name = NodeName(node);
            if (kind is null || name is null) return null;
            var start = node.GetLocation().GetLineSpan().StartLinePosition;
            var end = node.GetLocation().GetLineSpan().EndLinePosition;
            var id = SymbolId(relativePath, node);
            return Symbol(id, kind, name, parentId, fileId, relativePath, start.Line + 1, start.Character + 1, end.Line + 1, end.Character + 1, node.ToFullString().Trim().Replace("\r", " ").Replace("\n", " ")[..Math.Min(280, node.ToFullString().Trim().Length)], IsPublic(node), name, node.SpanStart, node.Span.End, Parameters(node), QualifiedName(node));
        }

        private static string? NodeKind(SyntaxNode node) => node switch
        {
            NamespaceDeclarationSyntax or FileScopedNamespaceDeclarationSyntax => "namespace",
            ClassDeclarationSyntax or RecordDeclarationSyntax or StructDeclarationSyntax => "class",
            InterfaceDeclarationSyntax => "interface",
            EnumDeclarationSyntax => "enum",
            ConstructorDeclarationSyntax => "constructor",
            MethodDeclarationSyntax or LocalFunctionStatementSyntax => "method",
            PropertyDeclarationSyntax => "property",
            EventDeclarationSyntax => "event",
            FieldDeclarationSyntax => "field",
            _ => null
        };
        private static string? NodeName(SyntaxNode node) => node switch
        {
            BaseNamespaceDeclarationSyntax item => item.Name.ToString(),
            BaseTypeDeclarationSyntax item => item.Identifier.Text,
            ConstructorDeclarationSyntax item => item.Identifier.Text,
            MethodDeclarationSyntax item => item.Identifier.Text,
            LocalFunctionStatementSyntax item => item.Identifier.Text,
            PropertyDeclarationSyntax item => item.Identifier.Text,
            EventDeclarationSyntax item => item.Identifier.Text,
            FieldDeclarationSyntax item => item.Declaration.Variables.FirstOrDefault()?.Identifier.Text,
            _ => null
        };
        private static bool IsPublic(SyntaxNode node) => node is MemberDeclarationSyntax member && member.Modifiers.Any(item => item.IsKind(SyntaxKind.PublicKeyword));
        private static object[] Parameters(SyntaxNode node)
        {
            var parameters = node switch
            {
                BaseMethodDeclarationSyntax method => method.ParameterList.Parameters,
                LocalFunctionStatementSyntax function => function.ParameterList.Parameters,
                _ => default(SeparatedSyntaxList<ParameterSyntax>)
            };
            return parameters.Select(parameter => (object)new Dictionary<string, object?>
            {
                ["name"] = parameter.Identifier.Text,
                ["type"] = parameter.Type?.ToString() ?? "",
                ["optional"] = parameter.Default is not null,
                ["rest"] = false,
                ["defaultValue"] = parameter.Default?.Value.ToString()
            }).ToArray();
        }
        private static string QualifiedName(SyntaxNode node)
        {
            return string.Join(".", node.AncestorsAndSelf().Reverse().Select(NodeName).Where(name => !string.IsNullOrWhiteSpace(name)));
        }
        private static string SymbolId(string relativePath, SyntaxNode node)
        {
            var parameters = node switch
            {
                BaseMethodDeclarationSyntax method => method.ParameterList.Parameters.Select(parameter => parameter.Type?.ToString() ?? "_"),
                LocalFunctionStatementSyntax function => function.ParameterList.Parameters.Select(parameter => parameter.Type?.ToString() ?? "_"),
                _ => Enumerable.Empty<string>()
            };
            var suffix = node is BaseMethodDeclarationSyntax or LocalFunctionStatementSyntax ? $"({string.Join(",", parameters)})" : "";
            return $"csharp:{relativePath}#{QualifiedName(node)}{suffix}";
        }
        private void RecordLocalCalls(CompilationUnitSyntax root, string relativePath, string fileId)
        {
            var methods = _symbols.Where(item => Equals(item["fileId"], fileId) && Equals(item["kind"], "method"))
                .GroupBy(item => item["name"]?.ToString() ?? "").ToDictionary(group => group.Key, group => group.ToArray());
            var recorded = new HashSet<string>(StringComparer.Ordinal);
            foreach (var invocation in root.DescendantNodes().OfType<InvocationExpressionSyntax>())
            {
                var owner = invocation.Ancestors().FirstOrDefault(node => node is MethodDeclarationSyntax or LocalFunctionStatementSyntax);
                if (owner is null || NodeName(owner) is not { } ownerName) continue;
                var calledName = invocation.Expression switch
                {
                    IdentifierNameSyntax identifier => identifier.Identifier.Text,
                    MemberAccessExpressionSyntax member => member.Name.Identifier.Text,
                    _ => null
                };
                if (calledName is null || !methods.TryGetValue(calledName, out var targets) || targets.Length != 1) continue;
                var sourceId = SymbolId(relativePath, owner);
                var targetId = targets[0]["id"]?.ToString();
                if (targetId is null) continue;
                var key = $"{sourceId}>{targetId}";
                if (recorded.Add(key)) _edges.Add(new Dictionary<string, object?> { ["type"] = "calls", ["from"] = sourceId, ["to"] = targetId, ["confidence"] = "high", ["line"] = invocation.GetLocation().GetLineSpan().StartLinePosition.Line + 1 });
            }
        }
        private Dictionary<string, object?> Symbol(string id, string kind, string name, string? parentId, string fileId, string filePath, int startLine, int startColumn, int endLine, int endColumn, string signature, bool exported, string? exportName, int start = 0, int end = 0, object? parameters = null, string? qualifiedName = null) => new()
        {
            ["id"] = id, ["kind"] = kind, ["name"] = name, ["qualifiedName"] = qualifiedName ?? name, ["parentId"] = parentId, ["fileId"] = fileId, ["filePath"] = filePath, ["language"] = "csharp", ["exported"] = exported, ["exportName"] = exportName,
            ["parameters"] = parameters ?? Array.Empty<object>(), ["signature"] = signature, ["start"] = start, ["end"] = end, ["startLine"] = startLine, ["startColumn"] = startColumn, ["endLine"] = endLine, ["endColumn"] = endColumn
        };
    }
}
