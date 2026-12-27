// Retain the historical calibration test after the clip left the public gallery.
const tankChoice = /<button\b[^>]*data-example="tank"[^>]*>[\s\S]*?<\/button>/;
const labChoice = `
        <button type="button" aria-pressed="false" data-example="lab" data-clip="assets/demo-videos/killifish-lab-8s.mp4">
          <img decoding="async" alt="" src="assets/demo-videos/killifish-lab.jpg">
          <span class="clipTitle">Behavior lab <small>8 s</small></span>
          <span class="clipPurpose">Follow a killifish in profile.</span>
        </button>`;

async function useLabVideoFixture(page) {
  await page.route(/\/upload\.html(?:\?.*)?$/, async route => {
    const response = await route.fetch();
    const html = await response.text();
    if (!tankChoice.test(html)) throw new Error('Example video fixture requires the upload gallery');
    const body = html.includes('data-example="lab"') ? html : html.replace(tankChoice, choice => choice + labChoice);
    await route.fulfill({ response, body });
  });
}

module.exports = { useLabVideoFixture };
