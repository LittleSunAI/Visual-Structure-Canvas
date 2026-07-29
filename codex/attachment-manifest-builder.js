function buildAttachmentManifest(attachments) {
  const readable = attachments.filter(item => item.kind !== "image");
  if (!readable.length) return "";
  const lines = ["К сообщению приложены дополнительные файлы. Изучи их как вложения текущего сообщения и не изменяй:"];
  readable.forEach((item, index) => {
    lines.push(`${index + 1}. ${item.name}`);
    if (item.ownerCapsuleTitle) lines.push(`   Капсула: ${item.ownerCapsuleTitle}`);
    if (item.relativePath) lines.push(`   Исходный путь в проекте: ${item.relativePath}`);
    lines.push(`   Путь для чтения: ${item.stagedPath}`);
    if (item.extractedPath) lines.push(`   Извлечённый текст: ${item.extractedPath}`);
  });
  return lines.join("\n");
}

module.exports = {buildAttachmentManifest};
