const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_PATH || '../../notes/test-tools/node_modules/playwright');
if (!process.argv[2]) throw new Error('Pass the FishVIS window annotations JSON path');
const source = require(path.resolve(process.argv[2]));

async function main() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage();
    await page.goto('http://127.0.0.1:8031/fishfish/upload.html', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.FishCore);
    const detections = await page.evaluate(async ({ fps, width, height, frameStart, frameEnd }) => {
      const core = window.FishCore;
      core.setDetectorMode('fishvis');
      if (!await core.ensureFishvisDetector()) throw new Error('FishVIS detector failed to load');
      const video = document.createElement('video');
      video.muted = true;
      await new Promise((resolve, reject) => {
        video.onloadeddata = resolve;
        video.onerror = reject;
        video.src = 'assets/phase2/fishvis-b04-760-1087-playback.mp4';
      });
      if (video.videoWidth !== width || video.videoHeight !== height) throw new Error('Video dimensions do not match annotations');
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      const frames = [];
      for (let index = 0; index <= frameEnd - frameStart; index++) {
        await new Promise(resolve => {
          video.addEventListener('seeked', resolve, { once: true });
          video.currentTime = (index + 0.5) / fps;
        });
        ctx.drawImage(video, 0, 0);
        frames.push(await core.detectBoxesOnCanvas(canvas));
      }
      return frames;
    }, source);
    const annotated = Array.from({ length: source.frameEnd - source.frameStart + 1 }, () => []);
    for (const track of source.tracks) {
      for (const box of track.boxes) {
        if (!box.outside) annotated[box.f - source.frameStart]?.push({ ...box, objectId: track.objectId });
      }
    }
    const frames = detections.map((boxes, index) => {
      const linked = new Set();
      return boxes.map(box => {
        let best = null;
        let bestOverlap = 0.5;
        for (const reference of annotated[index]) {
          if (linked.has(reference.objectId)) continue;
          const overlap = Math.max(0, Math.min(box.x2, reference.x2) - Math.max(box.x1, reference.x1)) *
            Math.max(0, Math.min(box.y2, reference.y2) - Math.max(box.y1, reference.y1));
          const area = (box.x2 - box.x1) * (box.y2 - box.y1) +
            (reference.x2 - reference.x1) * (reference.y2 - reference.y1);
          const iou = overlap / (area - overlap);
          if (iou > bestOverlap) { best = reference; bestOverlap = iou; }
        }
        if (best) linked.add(best.objectId);
        return {
          bbox: [box.x1, box.y1, box.x2, box.y2].map(value => Math.round(value * 10) / 10),
          objectId: best?.objectId ?? null
        };
      });
    });
    const { fps, width, height, frameStart, annotationSha256 } = source;
    fs.writeFileSync(path.resolve(__dirname, '../validation/fishledger/v2/fishvis-playback-boxes.json'),
      JSON.stringify({ fps, width, height, frameStart, annotationSha256, detector: 'fishvis-det-r5.onnx', matchIou: 0.5, frames }) + '\n');
    console.log(frames.length, 'frames', frames.flat().length, 'boxes', frames.flat().filter(box => box.objectId).length, 'linked boxes');
  } finally {
    await browser.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
