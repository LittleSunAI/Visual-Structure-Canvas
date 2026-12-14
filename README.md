# Visual Structure Canvas

**English** · [Русский](README.ru.md)

[![An idea becomes a map, a plan, code and a checked result](assets/help/about-journey-v1.png)](assets/help/about-journey-v1.png)

**A visual workspace for building software with Codex.** Put your ideas on a map, turn a conversation into a plan, and explore what the code actually does.

[**Download for Windows x64**](https://github.com/LittleSunAI/Visual-Structure-Canvas/releases/download/v0.5.0-preview.20261214.2/Visual-Structure-Canvas-0.5.0-20261214.2-Windows-x64.zip) · [Release notes and SHA-256](https://github.com/LittleSunAI/Visual-Structure-Canvas/releases/tag/v0.5.0-preview.20261214.2) · [Run from source](#run-from-source)

**0.5.0 preview** · Windows x64 · English by default · Русский · By **LittleSunAI**

I built Canvas with Codex because I wanted to see an entire project while working on one small part of it. One of the features I designed inside Canvas is its own implementation map.

## From a campfire to a working scene

Imagine a traveler sitting down by a campfire. What changes if you offer to help her? When should the music change? How will you remember that choice when the player returns?

[![Moonlight idea map showing nine connected cards and the conversation choices](docs/media/ideas-en.png)](docs/media/ideas-en.png)

**Start with a map.** Place the encounter, dialogue, music and consequences next to each other. Connect the cards, attach references, and open an idea for a closer discussion. Keep the original thought, your notes and the decisions you make along the way.

**Build with Codex.** Decide how much guidance to give. Develop a technical plan, break the work into steps, and choose which checks to run. You can also give a direct task. The voice assistant supports spoken questions and instructions when speech services are configured.

**Read the project from the other direction.** Open an existing folder and scan its source. Follow files, calls and dependencies in the code map. Ask Codex to describe how features work on a separate implementation map, leaving your original ideas intact.

[![The code map for the same sample project](docs/media/code-en.png)](docs/media/code-en.png)

Both screenshots show the Windows app with a small example called *Moonlight*. The sample was created for these captures. The download starts with an empty workspace. No live AI session was used for the screenshots.

## More ways to work

| When you want to… | Open |
| --- | --- |
| Compare ways to solve the same problem on a working copy | Testing |
| Explore alternative layouts or prepare text and images | UI design and Content |
| Inspect changes, record events and run repeatable checks | Project review, Logging and Automated tests |
| Find tasks waiting for a decision across projects | Control Center |

## First launch

1. Extract the entire [Windows ZIP](https://github.com/LittleSunAI/Visual-Structure-Canvas/releases/download/v0.5.0-preview.20261214.2/Visual-Structure-Canvas-0.5.0-20261214.2-Windows-x64.zip) into a new writable folder. Keep the folders next to the executable.
2. Run **Visual Structure Canvas.exe**. Open a project folder using **File**. Start with a copy or a version-controlled project.
3. To change languages, open **⚙ Settings → Interface**, choose English or Русский, and save. Canvas remembers your choice. Voice settings are separate.
4. For AI features, install and sign in to a compatible Codex CLI. Canvas needs access to Codex and an internet connection for model requests. Local maps can be explored without an AI session.

[![Language selection in Settings](docs/media/settings-en.png)](docs/media/settings-en.png)

**Before you start a task.** Check the selected project and file access. AI requests can send project content to a model and count towards your usage. Approved tasks can change files. Review changes and keep a backup. The portable app stores its data and preferences beside the executable. Keep those folders private when sharing the app.

## Run from source

Use Windows x64 and Node.js 24. From the repository root:

```powershell
npm.cmd ci --ignore-scripts
node node_modules/electron/install.js
npm.cmd test
npm.cmd start
```

For the C# analyzer and file cleanup helper, install the .NET 8 SDK and run `npm.cmd run build:helpers`. Python analysis requires Python 3. Use the Windows ZIP for the bundled speech runtime, Russian wake model and Whisper executable. Some speech modes require separate models or services. Source launches use a separate workspace under `%LOCALAPPDATA%\LittleSunAI\CanvasSource` by default.

## Preview status and license

Development is ongoing. The public checks cover storage and language preferences. The portable preview was checked with a sample project, a source scan and language switches across restarts. Live Codex tasks and microphone input were outside that smoke test.

Independent project by LittleSunAI. [PolyForm Noncommercial 1.0.0](LICENSE.md) · [Third-party notices](THIRD_PARTY.md)
