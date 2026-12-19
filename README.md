# Time Tracker

A minimal, local-first time tracker and focus dashboard for macOS with built-in activity tracking, Pomodoro timer, focus music, multi-language UI, and bring-your-own-key (BYOK) Productivity AI.

## Features

- **Local-first storage:** All entries, activity logs, and settings stay on your machine (`~/Library/Application Support/TimeTracker/`).
- **Onboarding & Multi-language:** First-launch name and goal setup with **English, Português (BR), Español, Français, Deutsch, 中文, and 日本語**.
- **Bring Your Own AI Key (BYOK):** Supports **OpenRouter, OpenAI (ChatGPT), Anthropic (Claude), Google (Gemini), DeepSeek, Groq, and Ollama (local/free)**. Keys are stored locally only and never included in the repo.
- **Activity & Insights:** Automatic app/website tracking, Focus Score, 6-month consistency heatmap, and weekly/monthly breakdowns.
- **Focus Music:** YouTube thumbnail player with hidden audio embed, timeline seek, volume control, auto-play with timer, and offline Brown Noise.
- **Backup & Export:** One-click CSV/Markdown export and full JSON Backup/Restore in Settings.

## Getting Started (macOS)

1. Open `Time Tracker.app` (or run `node server.mjs` and open `http://localhost:3456`).
2. Complete the quick onboarding (name, language, daily focus goal).
3. Click the **Productivity AI** chat bubble to pick your AI provider and paste your API key locally (or leave it empty / use Ollama).

## Privacy & Security

No telemetry, no cloud database, and no hardcoded API keys. `data/` and local logs are ignored via `.gitignore`.

## License

MIT — see [LICENSE](LICENSE).
