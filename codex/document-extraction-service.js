const fs = require("fs/promises");
const path = require("path");
const mammoth = require("mammoth");
const pdf = require("pdf-parse");
const {userError} = require("./errors");

class DocumentExtractionService {
  async extract(sourcePath, extension, targetDirectory, safeBaseName) {
    const targetPath = path.join(targetDirectory, `${safeBaseName}.extracted.txt`);
    try {
      let text;
      if (extension === ".pdf") {
        const result = await pdf(await fs.readFile(sourcePath));
        text = result.text;
      } else if (extension === ".docx") {
        const result = await mammoth.extractRawText({path: sourcePath});
        text = result.value;
      } else return null;
      if (!String(text || "").trim()) throw new Error("No readable text was extracted.");
      await fs.writeFile(targetPath, text, "utf8");
      return targetPath;
    } catch (error) {
      throw userError("document_extraction_failed", "Не удалось извлечь текст из документа. Вложение не будет отправлено.", `${extension} extraction failed: ${error.message}`);
    }
  }
}

module.exports = {DocumentExtractionService};
