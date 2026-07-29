const fs = require("fs/promises");
const path = require("path");

class ThreadRegistry {
  constructor({userDataPath}) { this.filePath = path.join(userDataPath, "codex-thread-registry.json"); this.data = {version: 1, projects: {}}; this.loaded = false; }
  key(projectPath) { return projectPath ? path.resolve(projectPath).replace(/[\\/]+$/, "").toLowerCase() : "__global__"; }
  async load() { if (this.loaded) return this.data; this.loaded = true; try { const read = JSON.parse(await fs.readFile(this.filePath, "utf8")); if (read?.version === 1 && read.projects) this.data = read; } catch (_) {} return this.data; }
  bucket(projectPath) { const key = this.key(projectPath); return this.data.projects[key] ||= {activeThreadId: null, threadIds: []}; }
  async add(projectPath, threadId) { await this.load(); const bucket = this.bucket(projectPath); if (!bucket.threadIds.includes(threadId)) bucket.threadIds.unshift(threadId); bucket.activeThreadId = threadId; return this.save(); }
  async setActive(projectPath, threadId) { await this.load(); const bucket = this.bucket(projectPath); bucket.activeThreadId = threadId || null; if (threadId && !bucket.threadIds.includes(threadId)) bucket.threadIds.unshift(threadId); return this.save(); }
  async clearActive(projectPath, threadId) { await this.load(); const bucket = this.bucket(projectPath); if (!threadId || bucket.activeThreadId === threadId) bucket.activeThreadId = null; return this.save(); }
  async remove(projectPath, threadId) { await this.load(); const bucket = this.bucket(projectPath); bucket.threadIds = bucket.threadIds.filter(id => id !== threadId); if (bucket.activeThreadId === threadId) bucket.activeThreadId = null; return this.save(); }
  async get(projectPath) { await this.load(); return {...this.bucket(projectPath), threadIds: [...this.bucket(projectPath).threadIds]}; }
  async save() { await fs.mkdir(path.dirname(this.filePath), {recursive: true}); await fs.writeFile(this.filePath, JSON.stringify(this.data, null, 2), "utf8"); }
}
module.exports = {ThreadRegistry};
