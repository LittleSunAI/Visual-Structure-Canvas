module.exports = Object.freeze({
  maxFiles: 12,
  maxFileBytes: 20 * 1024 * 1024,
  maxTotalBytes: 60 * 1024 * 1024,
  imageExtensions: new Set([".png", ".jpg", ".jpeg", ".webp"]),
  textExtensions: new Set([".txt", ".md", ".markdown", ".json", ".jsonl", ".csv", ".yaml", ".yml", ".xml", ".js", ".cjs", ".mjs", ".ts", ".tsx", ".jsx", ".html", ".css", ".scss", ".py", ".java", ".cs", ".cpp", ".h", ".go", ".rs", ".php", ".sql", ".sh", ".ps1", ".bat", ".kt", ".kts"]),
  documentExtensions: new Set([".pdf", ".docx", ".xlsx", ".ods"])
});
