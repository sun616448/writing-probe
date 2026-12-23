# Thinking Probe

Thinking Probe is a Chrome extension for Google Docs. It reads what you're writing, finds the passages where your reasoning is thin, and asks you a question about each one. When you answer, it suggests a revision of that passage based on what you said, and you can apply it to your doc in one click.

![Thinking Probe demo](docs/demo/demo.gif)

[Watch the demo as a video (MP4)](docs/demo/demo.mp4)

## Why

Most writing tools fix how something is written. Grammar checkers catch spelling and passive voice, but they don't ask whether a claim is true or whether you've backed it up. Writers usually miss these gaps themselves because they already know what they meant, so they assume the page says it.

A good reader catches them by asking questions like:

* "What do you mean by that?"
* "What evidence supports this?"
* "You're assuming X here. Is that actually true?"
* "Who would disagree, and why?"

Thinking Probe asks those questions while you write, about the specific sentences that need them. It doesn't rewrite your draft for you. The revision it suggests comes from your own answer.

## How it works

![Questions appear in the sidebar, and the exact words each one is about are underlined](docs/demo/step-1.png)

1. **You write.** Open a Google Doc and start drafting.
2. **You pause.** After about 2.5 seconds without typing, Thinking Probe looks at the paragraphs on your screen. It only runs once the doc has at least 50 words and at least 25 words have changed since the last check.
3. **Questions appear.** The sidebar on the right shows a short question for up to 6 paragraphs at a time.
4. **The words are underlined.** Each question's passage gets an amber underline in your doc, on exactly the words it's about. Hover a card to make its underline stronger. Click the quote on a card to jump to that passage, even if it's on another page.
5. **You answer.** Type your answer in the card. A sentence is enough.

![Typing an answer to a question](docs/demo/step-2.png)

6. **A revision is suggested.** Thinking Probe rewrites the passage using your answer, in your tone and style.

![The suggested revision with Apply to doc, Copy and Dismiss](docs/demo/step-3.png)

7. **You decide.** Click **Apply to doc** to replace the passage in your doc. The new wording is highlighted in green so you can see what changed, and the button turns into **Undo**. You can also click **Copy** to paste it yourself, or **Dismiss**.

![After applying, the new wording is highlighted in green and the button becomes Undo](docs/demo/step-4.png)

## Features

### Specific questions

Thinking Probe doesn't give general advice like "add more evidence." It asks about the text you just wrote, for example:

* "You say this happens 'often.' What evidence shows it's common?"
* "What does 'better' mean here: better for whom, and by what measure?"
* "This assumes readers already accept your premise. What if they don't?"

### Underlines on the exact words

Every open card has its passage underlined in your doc, across line breaks too. Dismissing a card removes its underline. Nothing is written into your document until you click Apply.

### Waits for finished thoughts

It doesn't run on every keystroke. It waits for a pause, needs enough new writing since the last check, and leaves out a sentence you're still in the middle of typing.

### Doesn't repeat itself

Thinking Probe remembers which paragraphs it already asked about in each doc. A paragraph gets a new question once you've added about 15 more words to it. The refresh button (↻) asks for new questions, and starts over once every paragraph has had one.

Questions are saved per document, so reloading the page brings back the ones you had. A reload doesn't use any of your monthly calls.

### One-click apply and undo

**Apply to doc** signs you in with Google once, then replaces the passage through the official Google Docs API. It only applies the edit if the passage appears exactly once in the doc, and it refuses if the doc changed in the moment before applying, so it can't edit the wrong spot. **Undo** puts your original wording back.

One-click apply is in limited testing for now, so only accounts on the test list can use it. Everyone else can use **Copy**.

### Stays out of the way

The sidebar sits on the right side of Google Docs, away from your writing and the toolbar. Click **hide** to collapse it. It opens again when new questions arrive.

### No API key needed

You don't need an Anthropic account or an API key. AI calls go through the extension's own server.

### Monthly allowance

Each install gets 200 calls a month. A scan for questions is one call, and a suggested revision is one call. The count is kept in your browser and resets on the first of each month.

## Who it's for

* **Students** writing essays and papers. It doesn't write for you. It makes you say what you're claiming and whether your evidence supports it.
* **Researchers** whose assumptions feel obvious after months with the material.
* **People writing memos, strategy docs and updates** that will get pushback, who want to find the weak spots first.
* **Essayists and journalists** who want to test their argument before readers do.

## What it's not

* **Not a grammar checker.** It ignores spelling, punctuation, passive voice and readability scores.
* **Not an AI writer.** It doesn't autocomplete, summarize or write from scratch. Revisions only come from your answers.
* **Not a style enforcer.** It won't tell you your sentences are too long.

## Privacy and data

**What gets sent, and where:**

* To suggest questions, Thinking Probe sends up to 6 paragraphs from the part of your doc on screen to Claude, Anthropic's AI model. They go through the extension's server, which passes them on without saving them. It never sends your doc's title, revision history or Google account details.
* To suggest a revision, it sends the passage, the question and your answer the same way.
* **Apply to doc** talks to the Google Docs API from your browser. It reads your doc's text to check that the passage appears exactly once, then makes the edit. That text goes to Google only, not to the extension's server. Chrome handles the Google sign-in.

**What's stored, only in Chrome on your computer:**

1. Your monthly usage count.
2. A random install ID, used to rate-limit the server.
3. For each doc you've used it on: which paragraphs already got a question (the first 80 characters of each), and the last 12 questions, including the passages they quote.

Uninstalling the extension deletes all of this.

## Setup

1. Install Thinking Probe from the Chrome Web Store.
2. Open a Google Doc and start writing.
3. If the sidebar asks for it, turn on screen reader support in Google Docs: **Tools → Accessibility → Turn on screen reader support**, then reload the page.
4. Questions appear once you've written about 50 words and paused.

## FAQ

**Do I need an Anthropic account or API key?**
No.

**Is it free?**
Yes. Each install gets 200 calls a month at no cost.

**Why does it sometimes ask for screen reader support?**
Google Docs doesn't draw text as normal web page text. Thinking Probe reads the text Docs draws for each line. If that doesn't work in your version of Docs, it uses a backup method that needs screen reader support turned on. Turning it on doesn't change how your doc looks.

**Does it work outside Google Docs?**
Not yet. It works in Google Docs in Chrome. Sheets, Slides, Notion and Gmail aren't supported.

**How is this different from pasting my writing into ChatGPT or Claude?**
You don't leave your doc, and you don't have to decide what feedback to ask for. The questions show up next to the exact sentences they're about while you write, and the fix goes straight back into the doc.

**Does it read my whole document?**
For questions, no. It only looks at the pages Docs has loaded near where you're scrolled, and sends at most 6 paragraphs. When you click Apply, it reads the whole doc through Google's API to find the passage, but that text only goes to Google.

**What if a question doesn't help?**
Close the card and keep writing, or click ↻ for new questions. The questions get better as your draft makes more specific claims.

**What if Google Docs changes and it breaks?**
Thinking Probe depends on how Docs draws text on the page, and Google can change that without notice. If it does, reading text, underlines or jumping to a passage may stop working until an update is released.

## For developers

See [CLAUDE.md](CLAUDE.md) for the architecture. To run it locally:

1. Copy `chrome-extension/config.example.js` to `chrome-extension/config.js` and fill in your Worker URL and secret.
2. Deploy the Cloudflare Worker in `worker/` with `npx wrangler deploy`, after setting the `ANTHROPIC_API_KEY` and `PROBE_SECRET` secrets.
3. In `chrome://extensions`, turn on Developer mode, click **Load unpacked** and choose `chrome-extension/`.
4. Run `./zip.sh` to build the Web Store upload.
