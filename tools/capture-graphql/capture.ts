// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * capture-graphql / capture.ts
 *
 * Spustí prohlížeč, operátor se přihlásí do Twitteru,
 * skript zachytí GraphQL responses a uloží jako JSON.
 *
 * See tools/capture-graphql/README.md for details.
 *
 * Použití:
 *   npx tsx tools/capture-graphql/capture.ts
 * 
 * Co se stane:
 *   1. Otevře se Chrome okno s twitter.com/login
 *   2. Přihlásíš se normálně (heslo, 2FA, cokoliv)
 *   3. Po přihlášení skript automaticky scrollne feed
 *   4. Klikne na první tweet (zachytí TweetDetail)
 *   5. Uloží oba JSON dumpy do ./graphql-dumps/
 *   6. Zavře prohlížeč
 * 
 * Výstup:
 *   ./graphql-dumps/HomeTimeline.json
 *   ./graphql-dumps/TweetDetail.json
 *   ./graphql-dumps/capture-summary.txt  (přehled zachycených endpointů)
 */

import { chromium } from 'playwright';
import { writeFileSync, mkdirSync, existsSync } from 'fs';
import { join } from 'path';

const OUTPUT_DIR = './graphql-dumps';
const ENDPOINTS_OF_INTEREST = [
  'HomeTimeline',
  'HomeLatestTimeline', 
  'TweetDetail',
  'ListLatestTweetsTimeline',
  'UserTweets',
  'SearchTimeline',
  'Bookmarks',
];

interface CapturedResponse {
  endpoint: string;
  url: string;
  timestamp: string;
  data: unknown;
}

async function main() {
  if (!existsSync(OUTPUT_DIR)) mkdirSync(OUTPUT_DIR, { recursive: true });

  const captured: CapturedResponse[] = [];
  const needed = new Set(['HomeTimeline', 'TweetDetail']);
  const found = new Set<string>();

  console.log('\n📡 GraphQL Capture Tool for Shell Scraper\n');
  console.log('Spouštím prohlížeč...\n');

  const browser = await chromium.launch({
    headless: false,
    args: ['--disable-blink-features=AutomationControlled'],
  });

  const context = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
    locale: 'en-US',
  });

  const page = await context.newPage();

  // Interceptor — zachytí KAŽDOU GraphQL response
  page.on('response', async (response) => {
    const url = response.url();
    
    // Hledáme GraphQL endpointy
    const matchedEndpoint = ENDPOINTS_OF_INTEREST.find(ep => url.includes(ep));
    if (!matchedEndpoint) return;
    if (response.status() !== 200) return;

    try {
      const json = await response.json();
      const entry: CapturedResponse = {
        endpoint: matchedEndpoint,
        url: url.split('?')[0], // bez query params (obsahují auth tokeny)
        timestamp: new Date().toISOString(),
        data: json,
      };
      captured.push(entry);

      // Ulož individuální soubor
      const filename = `${matchedEndpoint}.json`;
      writeFileSync(
        join(OUTPUT_DIR, filename),
        JSON.stringify(json, null, 2),
        'utf-8'
      );
      
      found.add(matchedEndpoint);
      console.log(`  ✅ Zachycen: ${matchedEndpoint} → ${filename}`);

      // Máme vše co potřebujeme?
      if ([...needed].every(n => found.has(n))) {
        console.log('\n🎯 Oba povinné dumpy zachyceny!\n');
      }
    } catch {
      // Některé responses nejsou JSON — ignorovat
    }
  });

  // Naviguj na login
  await page.goto('https://twitter.com/login');
  
  console.log('🔐 Přihlaš se do Twitteru v otevřeném okně prohlížeče.');
  console.log('   (heslo, 2FA, cokoliv — skript čeká)\n');

  // Čekej na úspěšný login (URL se změní na /home)
  await page.waitForURL('**/home', { timeout: 600_000 }); // 10 minut
  console.log('✅ Přihlášení úspěšné!\n');

  // Pauza — nech feed načíst
  console.log('📜 Scrolluji feed (zachycuji HomeTimeline)...');
  await page.waitForTimeout(3000);
  
  // Scrollni 3× pro zachycení HomeTimeline
  for (let i = 0; i < 3; i++) {
    await page.mouse.wheel(0, 600);
    await page.waitForTimeout(2000 + Math.random() * 2000);
  }

  // Klikni na první tweet pro zachycení TweetDetail
  if (!found.has('TweetDetail')) {
    console.log('\n💬 Klikám na tweet (zachycuji TweetDetail)...');
    try {
      const tweet = page.locator('article[data-testid="tweet"]').first();
      await tweet.click();
      await page.waitForTimeout(4000);
      // Zpět na feed
      await page.goBack();
      await page.waitForTimeout(2000);
    } catch {
      console.log('   ⚠️  Nepodařilo se kliknout na tweet. Zkus to ručně v okně.');
      console.log('   Skript čeká 30 sekund...');
      await page.waitForTimeout(30_000);
    }
  }

  // Shrnutí
  console.log('\n' + '='.repeat(50));
  console.log('📊 Shrnutí zachycených endpointů:\n');
  
  const summary: string[] = [];
  for (const ep of ENDPOINTS_OF_INTEREST) {
    const count = captured.filter(c => c.endpoint === ep).length;
    const status = count > 0 ? `✅ ${count}×` : '❌ nezachycen';
    const line = `  ${ep}: ${status}`;
    console.log(line);
    summary.push(line);
  }

  // Kontrola povinných
  const missingRequired = [...needed].filter(n => !found.has(n));
  if (missingRequired.length > 0) {
    console.log(`\n⚠️  CHYBÍ povinné dumpy: ${missingRequired.join(', ')}`);
    console.log('Zkus ručně scrollovat a klikat v okně prohlížeče.');
    console.log('Skript čeká 60 sekund na doplnění...\n');
    await page.waitForTimeout(60_000);
  }

  // Ulož summary
  writeFileSync(
    join(OUTPUT_DIR, 'capture-summary.txt'),
    [
      `Shell Scraper — GraphQL Capture Summary`,
      `Datum: ${new Date().toISOString()}`,
      ``,
      `Zachycené endpointy:`,
      ...summary,
      ``,
      `Soubory v ${OUTPUT_DIR}/:`,
      ...([...found].map(f => `  ${f}.json`)),
      ``,
      `Tyto soubory vlož do spec-prompt-scraper.md`,
      `jako kontext pro coding agenta.`,
    ].join('\n'),
    'utf-8'
  );

  console.log(`\n📁 Dumpy uloženy do: ${OUTPUT_DIR}/`);
  console.log('   Vlož HomeTimeline.json a TweetDetail.json do spec promptu.\n');

  await browser.close();
}

main().catch(err => {
  console.error('❌ Chyba:', err.message);
  process.exit(1);
});
