# ጸሐፌ ድምጽ Live Textbox Update

This is the focused update for your latest requirement:

> The text box should show what the user is saying while speaking.

## Copy this file

Copy:

```text
src/Recorder.jsx
```

into your frontend `src` folder.

## Also update App.jsx

In your `App.jsx`, replace your `appendTranscript` function with the one in:

```text
App_appendTranscript_patch.js
```

## What changed

The recorder now uses:

```js
recorder.start(CHUNK_MS);
```

with:

```js
const CHUNK_MS = 2000;
```

That means the browser sends audio to the backend every 2 seconds while the user is speaking. It does not wait until the user stops.

## Flow

```text
Dictate
→ browser records microphone
→ every 2 seconds sends chunk through WebSocket
→ backend transcribes chunk
→ frontend receives text
→ textarea updates immediately
```

Audio saving/export is still separate. The audio chunks are kept locally only to build one full audio Blob later.
