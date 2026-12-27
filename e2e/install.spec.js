/*
 * Install and smoke: the release tarball, unpacked as a user would install
 * it, is enabled on a real Splunk, registered as a Studio visualization and
 * serves the very bundle that was packaged.
 *
 * The expected values are read from the tarball by the CI step "Unpack the
 * tarball" (shell: sed on the unpacked app.conf, and a second unpacked copy of the bundle outside the mount), never from the
 * repository sources or from anything this app computes.
 */
const { test, expect, request } = require('@playwright/test');
const h = require('./helpers');
const fs = require('fs');

const MGMT_URL = process.env.SPLUNK_MGMT_URL || 'https://localhost:8089';
const USER = process.env.SPLUNK_USER || 'admin';
const PASS = process.env.SPLUNK_PASSWORD || 'Changeme1!';

const EXPECTED = {
    version: process.env.EXPECTED_APP_VERSION,
    build: process.env.EXPECTED_APP_BUILD,
    path: process.env.EXPECTED_BUNDLE_PATH,
};

let api;
test.beforeAll(async () => {
    // A missing oracle must fail, not skip: a skipped install check is a green lie.
    for (const [k, v] of Object.entries(EXPECTED)) {
        expect(v, `oracle ${k} not provided by the CI step "Unpack the tarball"`).toBeTruthy();
    }
    api = await request.newContext({
        baseURL: MGMT_URL,
        ignoreHTTPSErrors: true,
        httpCredentials: { username: USER, password: PASS },
    });
});
test.afterAll(async () => { await api.dispose(); });

async function entry(path) {
    const r = await api.get(`${path}${path.includes('?') ? '&' : '?'}output_mode=json`);
    expect(r.status(), `GET ${path}`).toBe(200);
    return (await r.json()).entry[0].content;
}

test('the app is installed and enabled at the tarball version', async () => {
    const app = await entry(`/services/apps/local/${h.APP}`);
    expect(app.disabled).toBe(false);
    expect(app.version).toBe(EXPECTED.version);
    // The stamp replaced the committed placeholder.
    expect(app.version).not.toBe('1.0.0');
});

test('the app build is the one stamped into the tarball', async () => {
    const install = await entry(`/servicesNS/nobody/${h.APP}/configs/conf-app/install`);
    expect(String(install.build)).toBe(EXPECTED.build);
});

test('visualizations.conf registers search_bar as a Studio visualization', async () => {
    const viz = await entry(`/servicesNS/nobody/${h.APP}/configs/conf-visualizations/search_bar`);
    expect(viz.framework_type).toBe('studio_visualization');
});

test('Splunk Web serves the packaged bundle', async ({ page }) => {
    await h.login(page);
    const r = await page.request.get(`/en-GB/static/app/${h.APP}/visualizations/search_bar/visualization.js`);
    expect(r.status()).toBe(200);
    const served = (await r.body()).toString('utf8');
    const shipped = fs.readFileSync(EXPECTED.path, 'utf8');
    expect(shipped.length, 'the unpacked bundle is empty').toBeGreaterThan(100000);
    // Splunk Web puts a short i18n_register header in front of the file and
    // nothing after it: the shipped bundle must be the whole remainder, so an
    // appended, truncated or replaced bundle fails.
    const at = served.length - shipped.length;
    expect(served.endsWith(shipped), `shipped bundle (${shipped.length} bytes) is not the tail of the served body (${served.length} bytes); head ${JSON.stringify(served.slice(0, 160))} tail ${JSON.stringify(served.slice(-160))}`).toBe(true);
    const header = served.slice(0, at);
    expect(header.length, 'unexpected wrapper in front of the bundle').toBeLessThan(400);
    expect(header).toMatch(/^\s*(\/\/ Translations[^\n]*\n)?i18n_register\(/);
});
