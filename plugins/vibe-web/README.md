# vibe-web

Test a website by talking to Claude Code. Point `/pvg-vibe-web` at a site and the plugin scans it, then builds and runs test suites for you. Drive it from the project web page, or from the Claude Code console, which adds a compact pane showing what is running and what needs you, with approvals you can answer inline.

## Prerequisites

- Node 22.13 or newer.
- The `@provengo/vibe-testing` engine, version 0.5.2 or newer. If it is missing or older, the plugin installs or updates it for you (via `npm install -g`) the first time you run `/pvg-vibe-web`. If that automatic install cannot run (for example npm is not on your PATH), it tells you to run `npm install -g @provengo/vibe-testing` yourself, then run `/pvg-vibe-web` again.
- The engine also needs Java, Chrome, a recent Provengo build, and an agent login (Claude Code or an API key). See the engine package's own prerequisites for the details.

## Install

In Claude Code in a terminal (for the desktop app, see [below](#use-it-in-the-claude-desktop-app)):

    /plugin marketplace add achiyae/provengo-marketplace
    /plugin install vibe-web@provengo

## Use

    /pvg-vibe-web https://your-site.example

This opens the project page and the console pane. Answer approvals and alerts right in the pane. Whatever you type on the page or in the console shows up in both, so you can switch between them at any time.

## Use it in the Claude desktop app

You can do everything from the app, without opening the project web page.

**Install (once).** Run these in a terminal, then quit the desktop app completely and open it again:

    claude plugin marketplace add achiyae/provengo-marketplace
    claude plugin install vibe-web@provengo

**Start a project**

1. Open the **Code** tab and start a new session. Choose **Local**, so it runs on your computer.
2. Pick an empty folder for a new project, or the folder of a project you already have.
3. Send `/pvg-vibe-web https://your-site.example`. For an existing project, `/pvg-vibe-web` is enough.

The web page may open in your browser as well. You can close it and stay in the app.

**Work from the app**

- The **Vibe-testing** pane opens beside the chat. It shows your suites, what is running, and what needs you.
- Answer approvals with the buttons in the pane. For a question, press **Answer in chat**: Claude shows what is asked and your choices, and you reply in the chat.
- Ask for anything else in your own words, such as "run the checkout suite", "why did this test fail?" or "restart the stopped work".
- **Open the page** in the pane opens the full web page when you want it.
- When you open a new session in a project's folder, Vibe-testing starts again by itself. `/pvg-vibe-stop` shuts it down.

**If the pane does not appear**

- Check that the session says **Local** under the message box. A terminal session that you follow from the app through Remote Control does not show the pane.
- Quit the app completely and open it again after installing or updating the plugin. A new session alone may not be enough.
- Run `claude plugin list` in a terminal and check that `vibe-web@provengo` is there and enabled.

**Update the plugin.** Run these in a terminal, then quit and reopen the app. The engine offers its own updates when it starts.

    claude plugin marketplace update provengo
    claude plugin update vibe-web@provengo

## Provengo's terms

Provengo, the test engine that Vibe-testing installs and runs, has its own [Terms of Use](https://downloads.provengo.tech/Terms-of-Use.pdf). It is free for personal and evaluation use; any other use needs a license from Provengo.
