function buildAttachmentManifest(attachments) {
  const readable = attachments.filter(item => item.kind !== "image");
  if (!readable.length) return "";
  const lines = ["К сообщению приложены дополнительные файлы. Изучи их как вложения текущего сообщения и не изменяй:"];
  readable.forEach((item, index) => {
    lines.push(`${index + 1}. ${item.name}`);
    if (item.id) lines.push(`   ID материала: ${item.id}`);
    if (item.ownerCapsuleTitle) lines.push(`   Капсула: ${item.ownerCapsuleTitle}`);
    if (item.relativePath) lines.push(`   Исходный путь в проекте: ${item.relativePath}`);
    if (item.delivery !== "live_reference" && item.delivery !== "project_path") lines.push(`   Путь для чтения: ${item.stagedPath}`);
    if (item.extractedPath && item.delivery !== "live_reference" && item.delivery !== "project_path") lines.push(`   Извлечённый текст: ${item.extractedPath}`);
    if (item.extractionError) lines.push(`   Извлечение текста: ${item.extractionError}`);
    if (item.inlineText) {
      lines.push(`   Встроенное содержимое${item.inlineTextTruncated ? " (начало файла, обрезано по безопасному лимиту)" : ""}:`);
      lines.push("   --- НАЧАЛО ВЛОЖЕНИЯ ---");
      lines.push(String(item.inlineText));
      lines.push("   --- КОНЕЦ ВЛОЖЕНИЯ ---");
    }
    if (!item.inlineText) {
      if (item.delivery !== "live_reference" && item.delivery !== "project_path" && item.stagedPath) {
        lines.push("   Для полного чтения открой указанный путь доступным файловым инструментом.");
      } else if (item.relativePath) {
        lines.push("   Для полного чтения открой указанный путь внутри подключённого проекта.");
      } else if (item.id) {
        lines.push("   Для полного чтения используй доступный инструмент материалов с этим ID.");
      }
    }
  });
  return lines.join("\n");
}

module.exports = {buildAttachmentManifest};
