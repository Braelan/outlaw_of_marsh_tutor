# Outlaws of the Marsh Study Reader

This app turns the Chinese `水浒传` PDF in this folder into a study reader with:

- Chinese reading mode
- Chinese + pinyin mode
- Chinese + pinyin + English mode
- bookmark saving
- resumable browser narration
- chapter-end vocabulary review
- an embedded view of the original illustrated PDF
- a separate iPhone-focused route at `/iphone`

## Run Locally

```powershell
npm start
```

Desktop reader:

```text
http://localhost:4173
```

iPhone reader:

```text
http://localhost:4173/iphone
```

## Put It On Your iPhone Without Leaving This Computer Running

The practical path is to host the app on the internet and then open the hosted URL from your phone. This repository now includes [render.yaml](./render.yaml), so Render can deploy it directly.

### Deploy on Render

1. Put this project in a GitHub repository.
2. Create a Render account.
3. In Render, choose `New +` -> `Blueprint`.
4. Select the GitHub repository that contains this project.
5. Render will read `render.yaml`, install the app, and start the web service.
6. After deployment finishes, open:

```text
https://your-render-app.onrender.com/iphone
```

7. On the iPhone, open that URL in Safari.
8. If you want it to behave more like an app, tap `Share` -> `Add to Home Screen`.

### Hosting Notes

- The app still fetches chapter text from Wikisource and English translations on demand, so the phone needs internet access.
- The PDF in this folder is served by the app itself, so it remains available from the hosted deployment.
- Render free services may sleep when idle and take a short time to wake up.

## Notes

- The app uses the local PDF in this folder for the illustrated book view.
- Chapter text is fetched from Wikisource on first load and cached in the browser.
- English translations are fetched on demand and cached in the browser.
- Pinyin is provided through a CDN-loaded library in the browser.
- Narration uses the browser's built-in Chinese speech synthesis voices. If Safari does not expose a Mandarin voice on the device, audio quality depends on the voices installed on the phone.
- Audio progress, reading mode, bookmark, and cached chapter data persist between sessions in browser storage.
- The iPhone page uses separate browser storage keys so mobile settings and bookmarks do not overwrite the desktop reader state.
