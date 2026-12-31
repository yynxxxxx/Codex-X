<div align="center">
  <img src="apps/desktop/src-tauri/icons/icon.png" alt="Codex-X Logo" width="136" />

  # Codex-X

  **Codex Prompts · API / Providers · Sessions · Skills / MCP in One Place**

  A cross-platform desktop tool for **OpenAI Codex Desktop / Codex CLI**. Manage prompt templates, switch third-party APIs, organize / repair / permanently delete local sessions, manage Skills / MCP, and inspect TOML and login credentials without repeatedly editing configuration files by hand.

  <p>
    <a href="https://github.com/yynxxxxx/Codex-X/releases/latest"><img src="https://img.shields.io/github/v/release/yynxxxxx/Codex-X?label=version&amp;color=blue" alt="version" /></a>
    <a href="https://github.com/yynxxxxx/Codex-X/releases/latest"><img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-555" alt="platform" /></a>
    <a href="https://v2.tauri.app/"><img src="https://img.shields.io/badge/built%20with-Tauri%202-24C8DB" alt="tauri" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="license" /></a>
  </p>

  <p>
    <a href="https://trendshift.io/repositories/104938" title="No. 2 on GitHub Trending for Rust (Sep 20, 2026)"><img src="docs/badges/trending-rust-daily.svg" alt="No. 2 on GitHub Trending for Rust (daily)" width="225" /></a>
    &nbsp;
    <a href="https://github.com/hanishrao/trending-collection/blob/5e670f30866729b5a3b2c8e550836cca5f69de98/api/weekly/rust.json#L19" title="No. 2 on GitHub Trending for Rust weekly (Sep 27, 2026)"><img src="docs/badges/trending-rust-weekly.svg" alt="No. 2 on GitHub Trending for Rust (weekly)" width="225" /></a>
    &nbsp;
    <a href="https://github.com/antonkomarev/github-trending-archive/blob/80b65ba24e649d0a2ce2c6bad776ce1284312a4a/archive/repository/2026/2026-09-22/%28null%29.json" title="No. 12 on GitHub Trending worldwide (Sep 22, 2026)"><img src="docs/badges/trending-global-daily.svg" alt="No. 12 on GitHub Trending worldwide (Sep 22, 2026)" width="225" /></a>
  </p>

  <p>
    <a href="README.md">简体中文</a> · <b>English</b>
    &nbsp;&nbsp;|&nbsp;&nbsp;
    <a href="https://codex-x.site">Website</a> ·
    <a href="https://github.com/yynxxxxx/Codex-X/releases/latest">Download</a> ·
    <a href="#features">Features</a> ·
    <a href="CHANGELOG.md">Changelog</a>
  </p>
</div>

---

<a name="sponsors"></a>

## ❤️ Sponsors

> **Sponsorship & Business Inquiries**: See [Sponsorship & Cooperation](https://codex-x.site/community#sponsor) or email [`sponsor@codex-x.site`](mailto:sponsor@codex-x.site)
> <sub>For sponsorship and business inquiries only. For usage questions or bug reports, please open a <a href="https://github.com/yynxxxxx/Codex-X/issues">GitHub Issue</a> or join the community group.</sub>

<table>
  <tr>
    <td width="190" align="center" valign="middle">
      <a href="https://dimosky.com/"><img src="docs/sponsors/dimosky.jpg" width="60" height="40" align="middle" alt="" />&nbsp; <strong>AI 能量小店</strong></a>
    </td>
    <td valign="middle">
      Thanks to <strong>AI 能量小店</strong> for sponsoring Codex-X! The store offers <strong>ChatGPT Plus and Pro</strong> subscriptions and renewals. Invoices are available on request.
      <br /><a href="https://dimosky.com/item/24">View the ChatGPT Plus monthly top-up</a>
    </td>
  </tr>
  <tr>
    <td width="190" align="center" valign="middle">
      <a href="https://anwenmao.com/?aff=CODEXXGH"><img src="docs/sponsors/codecat.png" width="44" height="44" align="middle" alt="安稳猫 API" />&nbsp; <strong>安稳猫 API</strong></a>
    </td>
    <td valign="middle">
      Thanks to <strong>安稳猫 API</strong> for sponsoring Codex-X! Built for steady, reliable AI coding. A multi-model API platform supporting GPT, Claude, Gemini, DeepSeek, and more — works seamlessly with Codex, Claude Code, and OpenCode. Direct connection from China, no Plus subscription or international credit card required. Full-strength models, automatic multi-route switching, high cache hit rate, pay as you go, no charges on failed requests, and balance never expires. ¥3 signup bonus, ¥3 community bonus, and 5% extra on top-ups.
      <br /><a href="https://anwenmao.com/?aff=CODEXXGH">Try 安稳猫 API &amp; Claim ¥6 Free Credit</a>
    </td>
  </tr>
  <tr>
    <td width="190" align="center" valign="middle">
      <a href="https://88api.net/sign-up?aff=WLLB"><img src="docs/sponsors/88api.png" width="144" height="60" alt="88API Token Aggregator" /><br /><strong>88API Token Aggregator</strong></a>
    </td>
    <td valign="middle">
      Thanks to <strong>88API Token Aggregator</strong> for sponsoring this project! 88API is a one-stop multi-model API platform operated by a Hong Kong company, mainly serving developers, creators and AI application users. Through a unified interface it connects text, image, audio and video models, covering common workflows such as AI coding, intelligent translation, content creation, voiceover, image generation and video generation. Providers can be freely added and switched in the system, major international payment methods are supported, invoices are available, and enterprise-grade stable service is provided.
      <br /><a href="https://88api.net/sign-up?aff=WLLB">Sign up on 88API</a>
    </td>
  </tr>
  <tr>
    <td width="190" align="center" valign="middle">
      <a href="https://pateway.ai/?ch=1j34s7z"><img src="docs/sponsors/pateway.png" width="144" height="60" alt="PatewayAI" /><br /><strong>PatewayAI</strong></a>
    </td>
    <td valign="middle">
      Thanks to <strong>PatewayAI</strong> for sponsoring Codex-X! PatewayAI is an API relay service tailored for seasoned AI developers. It offers full-fledged support for Claude and Codex model families. All models are sourced from high-quality official channels with no diluted or counterfeit outputs. Transparent billing details are available for full traceability. Enjoy rates as low as 95% off official pricing. Sign up via this link to receive trial credits, and stay tuned for periodic promotional campaigns to earn free credits. The platform also delivers enterprise-grade concurrency capacity, a dedicated admin dashboard, formal contracts and invoicing support. Earn up to $150 in mutual referral bonuses.
      <br /><a href="https://pateway.ai/?ch=1j34s7z">Try PatewayAI for Free</a>
    </td>
  </tr>
</table>

## What is Codex-X?

When you use Codex Desktop, the CLI, third-party APIs, and multiple prompts together, settings quickly become scattered across different files. Codex-X brings these frequent tasks into one desktop interface, so you can see the current state and complete common actions with a click.

You can use it to:

- Choose from the prompt library or import your own `.md`, then keep the existing prompt or replace it
- Manage multiple named official Codex login profiles and third-party APIs, duplicate or switch them with a click, and import Providers from cc-switch
- Search and organize local sessions by project, check / automatically repair problems, and precisely delete sessions you no longer need
- Manage Skills and MCP in one place, and inspect the current `config.toml`, `auth.json`, and operation backups
- Explore token usage by date and model in Settings, with subagent usage attributed to its main conversation

## Preview

These screenshots show Codex-X v0.3.35 with the Atlas Studio demo workspace. Select an image to view it at full size.

<p align="center">
  <a href="docs/screenshots/app/v0.3.35/en/sessions.webp"><img src="docs/screenshots/app/v0.3.35/en/sessions.webp" alt="Sessions — Browse conversations by project folder" width="1040" /></a><br />
  <b>Sessions</b> · Browse conversations by project folder
</p>

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="docs/screenshots/app/v0.3.35/en/overview.webp"><img src="docs/screenshots/app/v0.3.35/en/overview.webp" alt="Overview — See the active model, provider, and configuration directory" width="480" /></a><br />
      <b>Overview</b><br />
      <sub>See the active model, provider, and configuration directory</sub>
    </td>
    <td width="50%" valign="top">
      <a href="docs/screenshots/app/v0.3.35/en/providers.webp"><img src="docs/screenshots/app/v0.3.35/en/providers.webp" alt="Providers — Manage official accounts and third-party APIs" width="480" /></a><br />
      <b>Providers</b><br />
      <sub>Manage official accounts and third-party APIs</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="docs/screenshots/app/v0.3.35/en/prompts.webp"><img src="docs/screenshots/app/v0.3.35/en/prompts.webp" alt="Prompts — Organize templates and enable a prompt" width="480" /></a><br />
      <b>Prompts</b><br />
      <sub>Organize templates and enable a prompt</sub>
    </td>
    <td width="50%" valign="top">
      <a href="docs/screenshots/app/v0.3.35/en/usage.webp"><img src="docs/screenshots/app/v0.3.35/en/usage.webp" alt="Usage statistics — Explore seven days of token usage by model" width="480" /></a><br />
      <b>Usage statistics</b><br />
      <sub>Explore seven days of token usage by model</sub>
    </td>
  </tr>
</table>

<details>
<summary><b>Show Skills, MCP, TOML, routing, settings, and About</b></summary>

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="docs/screenshots/app/v0.3.35/en/skills.webp"><img src="docs/screenshots/app/v0.3.35/en/skills.webp" alt="Skills — Browse and enable workspace skills" width="480" /></a><br />
      <b>Skills</b><br />
      <sub>Browse and enable workspace skills</sub>
    </td>
    <td width="50%" valign="top">
      <a href="docs/screenshots/app/v0.3.35/en/mcp.webp"><img src="docs/screenshots/app/v0.3.35/en/mcp.webp" alt="MCP — Manage local and remote MCP servers" width="480" /></a><br />
      <b>MCP</b><br />
      <sub>Manage local and remote MCP servers</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="docs/screenshots/app/v0.3.35/en/toml.webp"><img src="docs/screenshots/app/v0.3.35/en/toml.webp" alt="TOML — Inspect the active configuration" width="480" /></a><br />
      <b>TOML</b><br />
      <sub>Inspect the active configuration</sub>
    </td>
    <td width="50%" valign="top">
      <a href="docs/screenshots/app/v0.3.35/en/routing.webp"><img src="docs/screenshots/app/v0.3.35/en/routing.webp" alt="Routing &amp; failover — See provider priority and failover status" width="480" /></a><br />
      <b>Routing &amp; failover</b><br />
      <sub>See provider priority and failover status</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="docs/screenshots/app/v0.3.35/en/settings.webp"><img src="docs/screenshots/app/v0.3.35/en/settings.webp" alt="General settings — Choose the interface language and check the environment" width="480" /></a><br />
      <b>General settings</b><br />
      <sub>Choose the interface language and check the environment</sub>
    </td>
    <td width="50%" valign="top">
      <a href="docs/screenshots/app/v0.3.35/en/about.webp"><img src="docs/screenshots/app/v0.3.35/en/about.webp" alt="About — Check the installed version and update status" width="480" /></a><br />
      <b>About</b><br />
      <sub>Check the installed version and update status</sub>
    </td>
  </tr>
</table>

</details>

## Features

<div align="center">
<table>
  <tr>
    <th align="center" width="190">What you want to do</th>
    <th align="center">How Codex-X helps</th>
  </tr>
  <tr>
    <td align="center">🧩 <b>Use prompt templates</b></td>
    <td align="left">The current library contains <b>5 templates</b>. Enable / disable one with a click and choose “Keep existing” or “Replace existing”; GitHub sync, local caching, and importing or editing your own <code>.md</code> files are supported.</td>
  </tr>
  <tr>
    <td align="center">⚡ <b>Switch APIs / relays</b></td>
    <td align="left">Save multiple named official Codex login profiles alongside third-party Providers, with one-click duplication and switching. Third-party Providers support connection checks, model discovery / testing, and imports from cc-switch.</td>
  </tr>
  <tr>
    <td align="center">💬 <b>Organize local sessions</b></td>
    <td align="left">Search sessions, group them by project path, and check or automatically repair inconsistent data. Select one, several, or an entire project to permanently delete specific sessions from Codex storage.</td>
  </tr>
  <tr>
    <td align="center">🧠 <b>Manage Skills / MCP</b></td>
    <td align="left">View available Skills and MCP servers, preview existing items before import, install a Skill from ZIP, enable / disable individual entries, and check Skill update status.</td>
  </tr>
  <tr>
    <td align="center">📝 <b>Manage config and login</b></td>
    <td align="left">Inspect <code>config.toml</code> and <code>auth.json</code> in one place. Both official and third-party profile editors offer an “Enable 1M context window” checkbox beside <code>config.toml>; it applies on save and requires model support. Important writes are backed up automatically.</td>
  </tr>
  <tr>
    <td align="center">📊 <b>Track token usage</b></td>
    <td align="left">Switch between General and Usage statistics in Settings. Filter local usage by date and model, explore daily trends, cache hit rate, and model distribution, and view the 10 most recent main conversations. Subagent usage is attributed to its main conversation and does not count as a separate session.</td>
  </tr>
  <tr>
    <td align="center">📦 <b>Use it across platforms</b></td>
    <td align="left">Available for macOS Apple Silicon / Intel, Windows MSI / portable, and Linux packages. Installed editions can download, verify, and install updates in the app; the portable edition keeps manual downloads.</td>
  </tr>
</table>
</div>

## Community

Scan with QQ to join the AI technology discussion group. **Group 1 (3,000 members) and Group 2 (2,000 members) are full — please join Group 3.**

<div align="center">
  <table>
    <tr>
      <td align="center" valign="top"><b>QQ discussion group 1</b><br /><sub>Full (3,000 members) — join Group 3</sub><br /><a href="docs/community/qq-group-1.png"><img src="docs/community/qq-group-1.png" alt="QQ discussion group 1 QR code" width="220" /></a></td>
      <td align="center" valign="top"><b>QQ discussion group 2</b><br /><sub>Full (2,000 members) — join Group 3</sub><br /><a href="docs/community/qq-group-2.png"><img src="docs/community/qq-group-2.png" alt="QQ discussion group 2 QR code" width="220" /></a></td>
      <td align="center" valign="top"><b>QQ discussion group 3</b><br /><sub>Open · Recommended</sub><br /><a href="docs/community/qq-group-3.png"><img src="docs/community/qq-group-3.png" alt="QQ discussion group 3 QR code" width="220" /></a></td>
    </tr>
  </table>
</div>

## Highlights

### 1. Prompt Template Center

<p align="center">
  <img src="https://img.shields.io/badge/Template_library-11_total-2563eb?style=flat-square" alt="11 templates in the current library" />
  <img src="https://img.shields.io/badge/Bundled_offline-5_templates-16a34a?style=flat-square" alt="5 templates bundled for offline use" />
  <img src="https://img.shields.io/badge/GitHub_sync-Automatic_updates-f59e0b?style=flat-square" alt="Automatic GitHub template sync" />
</p>

> [!TIP]
> **Ready after installation, automatically expanded when online.**
>
> The app bundle includes 5 templates for offline use. After launch, it synchronizes 6 additional software-development and writing templates, plus later updates, from GitHub `examples/` in the background without waiting for the **Prompt** page to open. Successfully synchronized online versions are cached locally and remain available during temporary network outages.

<div align="center">
<table>
  <tr>
    <th align="center">Template</th>
    <th align="center">Best for</th>
    <th align="center">Availability</th>
  </tr>
  <tr>
    <td><a href="examples/software-development-maintainer.md"><code>software-development-maintainer.md</code></a></td>
    <td align="left">Long-term maintenance with reuse, minimal changes, safety, testing, and maintainability</td>
    <td align="center">GitHub sync</td>
  </tr>
  <tr>
    <td><a href="examples/software-development-debugging.md"><code>software-development-debugging.md</code></a></td>
    <td align="left">Evidence-driven debugging from reliable reproduction to root-cause repair and regression checks</td>
    <td align="center">GitHub sync</td>
  </tr>
  <tr>
    <td><a href="examples/software-development-code-review.md"><code>software-development-code-review.md</code></a></td>
    <td align="left">Severity-ranked review of defects, regressions, security risks, and test gaps</td>
    <td align="center">GitHub sync</td>
  </tr>
  <tr>
    <td><a href="examples/writing-clarity-editor.md"><code>writing-clarity-editor.md</code></a></td>
    <td align="left">Chinese and English editing that preserves the author's meaning and facts</td>
    <td align="center">GitHub sync</td>
  </tr>
  <tr>
    <td><a href="examples/writing-technical-docs.md"><code>writing-technical-docs.md</code></a></td>
    <td align="left">Source-grounded README, guide, API, architecture, and release documentation</td>
    <td align="center">GitHub sync</td>
  </tr>
  <tr>
    <td><a href="examples/writing-structured-draft.md"><code>writing-structured-draft.md</code></a></td>
    <td align="left">Turns scattered material into a structured report, proposal, retrospective, or article draft</td>
    <td align="center">GitHub sync</td>
  </tr>
</table>
</div>

<table>
  <tr>
    <td width="50%" valign="top">
      <b>Keep existing prompt</b><br />
      Best for users who already have personal rules. Codex-X only appends its managed content and removes only that content when disabled, leaving the original prompt untouched.
    </td>
    <td width="50%" valign="top">
      <b>Replace existing prompt</b><br />
      Makes the selected template the primary instruction entry point, which is useful when you want to switch completely to a specific template.
    </td>
  </tr>
</table>

A backup is created automatically before every enable or disable action. In addition to the template library, you can import, edit, and delete your own `.md` prompts.

### 2. Provider Switching: Ready in a New Session

> [!NOTE]
> After enabling a new third-party Provider, create or reopen a Codex session to use the new relay. You do not need to restart the entire Codex client.

- Save multiple named official Codex login profiles and third-party Providers, and always see which one is currently active
- Duplicate a profile immediately with one click, without a confirmation dialog or opening the editor; rename it whenever needed
- Test an API endpoint before switching, and save or enable a configuration separately
- Edit the Base URL, API Key, Model, Wire API, and complete TOML on the same page
- cc-switch imports report added, updated, merged, and skipped entries; the same URL + Key is no longer shown more than once
- Switching back to OpenAI Official preserves the current official login, and third-party configurations no longer disappear unexpectedly

### 3. Official Auth management

- Automatically read Codex official `auth.json`
- View / edit ChatGPT login-state Auth
- Distinguish official Auth from third-party API Keys
- Manage official Auth and third-party Providers in one UI

### 4. Visual TOML editing

- View the current Codex `config.toml`
- Dark code preview with syntax highlighting
- Edit full TOML directly from the Provider editor
- Save changes back to the Codex configuration directory

### 5. Session Management: Inspect, Repair, and Permanently Delete

The session list shows saved names. Hover over a row to preview the first user prompt. On Windows, select the WSL `.codex` directory and click **Check sessions** to browse or export existing conversations. [WSL session guide](docs/WSL_SESSIONS.md)

<table>
  <tr>
    <td width="50%" valign="top">
      <b>Find and organize</b><br />
      Search sessions by title or project path and group them by project. Internal subagent sessions created automatically by Codex stay out of the normal session list by default.
    </td>
    <td width="50%" valign="top">
      <b>Inspect and repair</b><br />
      Check whether local sessions match the current Provider, repair all mismatches manually, or enable automatic inspection and repair at startup.
    </td>
  </tr>
  <tr>
    <td colspan="2" valign="top">
      <b>Precise deletion</b><br />
      Select one session, several sessions, or one or more projects to select all sessions under them. After confirmation, the matching sessions and their derived child sessions are removed from Codex storage itself.
    </td>
  </tr>
</table>

> [!CAUTION]
> **Permanent deletion cannot be undone.** Close any Codex windows or CLI processes still using those sessions, then review the deletion list again in the confirmation dialog.

### 6. Skills / MCP Management

Manage Codex capability extensions from the **Skills & MCP** page instead of searching through multiple directories and configuration files.

<table>
  <tr>
    <td width="50%" valign="top">
      <b>Skills</b><br />
      View current Skills, import existing content, or install from ZIP. Enable / disable entries individually and check whether installed Skills have updates.
    </td>
    <td width="50%" valign="top">
      <b>MCP</b><br />
      Preview existing MCP servers before importing them, then choose what Codex-X should manage. Codex-X maintains the Codex configuration when a server is enabled or disabled.
    </td>
  </tr>
</table>

### 7. Cross-platform desktop app

- macOS Apple Silicon `.dmg`
- macOS Intel `.dmg`
- Windows `.msi`
- Windows Portable `.zip`
- Linux `.deb` / `.rpm` / `.AppImage`
- Automatic GitHub Releases builds
- In-app updates for installed editions; manual updates for Windows Portable

## Tech Stack

| Category | Technology |
| --- | --- |
| Desktop framework | Tauri 2 |
| Frontend | React 18 / TypeScript / Vite |
| Backend | Rust |
| Local data | SQLite / rusqlite |
| Config editing | TOML / JSON |
| Release | GitHub Actions / GitHub Releases |

## Configuration Paths

Codex-X reads the Codex configuration directory by default:

```text
~/.codex/config.toml
~/.codex/auth.json
```

Environment variables are also supported:

```text
CODEX_HOME=/path/to/.codex
CODEXX_HOME=/path/to/codex-x-data
CC_SWITCH_HOME=/path/to/.cc-switch
```

Codex-X's own database is stored by default at:

```text
~/.codexx/codexx.db
```

## Download

Download from the Releases page:

https://github.com/yynxxxxx/Codex-X/releases

## Development

```bash
pnpm install
pnpm dev
```

Build desktop bundles:

```bash
pnpm --dir apps/desktop tauri build
```

## Desktop Installation Notes

The macOS release DMGs are signed and notarized. Choose the Apple Silicon or Intel download for your Mac.

## License

This project is open-sourced under the [MIT License](https://github.com/yynxxxxx/Codex-X/blob/main/LICENSE).

## Thanks

Thanks to the [LINUX DO forum](https://linux.do/) community for attention, feedback, and support.

## Star History

<p align="center">
  <a href="https://github.com/yynxxxxx/Codex-X/stargazers">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://codex-star-history.zhihack0728.workers.dev/v1/charts/codex-x.svg?theme=dark" />
      <source media="(prefers-color-scheme: light)" srcset="https://codex-star-history.zhihack0728.workers.dev/v1/charts/codex-x.svg?theme=light" />
      <img alt="Codex-X Star History" src="https://codex-star-history.zhihack0728.workers.dev/v1/charts/codex-x.svg?theme=light" width="900" />
    </picture>
  </a>
</p>
