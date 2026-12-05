// Starts Chromium: Playwright's bundled build first, then an installed Chrome or Edge as a fallback.
import { chromium } from 'playwright';

export async function launchBrowser({ channel, headed = false } = {}) {
	const tries = channel ? [{ channel }] : [{}, { channel: 'chrome' }, { channel: 'msedge' }];
	let last;
	for (const t of tries) {
		try {
			return await chromium.launch({ headless: !headed, ...t });
		} catch (e) {
			last = e;
		}
	}
	throw new Error(
		`Could not start a Chromium browser. Run "npx playwright install chromium", or pass --channel chrome to use an installed Chrome.\n` +
			String(last?.message ?? last).split('\n')[0],
	);
}
