function makeThreadTitle(text) {
  const line = String(text || "").split(/\r?\n/).map(value => value.trim()).find(Boolean) || "Новый чат";
  return line.replace(/\s+/g, " ").slice(0, 60).replace(/[.,;:!?\-–—\s]+$/, "") || "Новый чат";
}
function validateThreadTitle(value) {
  const title = String(value || "").trim().replace(/\s+/g, " ").slice(0, 80);
  if (!title) throw new Error("Название чата не может быть пустым.");
  return title;
}
module.exports = {makeThreadTitle, validateThreadTitle};
