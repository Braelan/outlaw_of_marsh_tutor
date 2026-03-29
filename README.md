# Outlaws of the Marsh Study Reader

This app turns the Chinese `水浒传` PDF in this folder into a study reader with:

- Chinese reading mode
- Chinese + pinyin mode
- Chinese + pinyin + English mode
- bookmark saving
- resumable browser narration
- chapter-end vocabulary review
- an embedded view of the original illustrated PDF

## Run

```powershell
npm start
```

Then open:

```text
http://localhost:4173
```

## Notes

- The app uses the local PDF in this folder for the illustrated book view.
- Chapter text is fetched from Wikisource on first load and cached in the browser.
- English translations are fetched on demand and cached in the browser.
- Pinyin is provided through a CDN-loaded library in the browser.
- Narration uses the browser's built-in Chinese speech synthesis voices. If your browser or OS does not have a Mandarin voice installed, audio quality will depend on the voices available on the machine.
- Audio progress, reading mode, bookmark, and cached chapter data persist between sessions in browser storage.
