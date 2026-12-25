// HTML to PDF with Playwright's page.pdf() (decisions.md "PDF", "PDF browser"). playwright-core is
// an optional peer dependency, loaded only when a PDF is asked for.
import { BakeVerifyError } from '../errors.js';

type Browser = { newPage(): Promise<Page>; close(): Promise<void> };
type Page = {
  setContent(html: string, opts: { waitUntil: 'load' }): Promise<void>;
  pdf(opts: Record<string, unknown>): Promise<Uint8Array>;
};
type Chromium = { launch(opts?: { channel?: string }): Promise<Browser> };

const INSTALL_HINT =
  'Install a browser for PDF output: npx playwright install chromium (or install Google Chrome).';

async function loadChromium(): Promise<Chromium> {
  try {
    const mod = (await import('playwright-core')) as { chromium: Chromium };
    return mod.chromium;
  } catch {
    throw new BakeVerifyError(
      'PDF output needs playwright-core, which is not installed',
      'Add it to the project: npm i -D playwright-core (the test project usually has Playwright already).',
    );
  }
}

/** R2: Playwright's Chromium if installed, else the installed Google Chrome. */
async function launch(chromium: Chromium): Promise<{ browser: Browser; name: string }> {
  try {
    return { browser: await chromium.launch(), name: "Playwright's Chromium" };
  } catch (first) {
    try {
      return { browser: await chromium.launch({ channel: 'chrome' }), name: 'Google Chrome' };
    } catch {
      const detail = first instanceof Error ? first.message.split('\n')[0] : String(first);
      throw new BakeVerifyError(
        `No browser for PDF output (${detail ?? 'launch failed'})`,
        INSTALL_HINT,
      );
    }
  }
}

export async function htmlToPdf(html: string): Promise<{ pdf: Uint8Array; browser: string }> {
  const { browser, name } = await launch(await loadChromium());
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: 'load' });
    const pdf = await page.pdf({
      format: 'A4',
      printBackground: true,
      preferCSSPageSize: true,
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate:
        '<div style="width:100%;font:8pt sans-serif;color:#475467;text-align:center"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',
    });
    return { pdf, browser: name };
  } finally {
    await browser.close();
  }
}
