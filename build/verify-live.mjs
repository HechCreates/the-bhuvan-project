/* Is the published site actually the site in this repository?
 *
 *     node build/verify-live.mjs              is the live SHA this commit?
 *     node build/verify-live.mjs <sha>        is the live SHA that one?
 *     node build/verify-live.mjs --report     just say what is live
 *
 * WHY THIS EXISTS. Between 26 September and 27 November 2026 the studio
 * published eight edits through the admin interface. Every one of them
 * committed fine and then failed in CI, and the live site stayed exactly as
 * it was on 24 September. Nobody was told, because nothing was watching: the
 * editor reports on the commit, which succeeded, and the deploy failed one
 * step later in a tab nobody had open. Eleven weeks of a client's edits went
 * nowhere while every piece of the system reported success.
 *
 * The build now stamps dist/build-info.json with the commit it came from, so
 * the site can be asked what it is. The deploy workflow runs this afterwards
 * and fails the run if the answer is not the commit that was just pushed --
 * which turns a silent stale site into an email.
 *
 * Retries, because GitHub Pages takes a little while to serve a new deploy
 * and a check that cries wolf gets ignored, which would leave us where we
 * started.
 */

import { execSync } from 'child_process';

const ORIGIN = 'https://www.thebhuvanproject.com';
const URL_ = `${ORIGIN}/build-info.json`;
const TRIES = Number(process.env.LIVE_TRIES || 20);
const GAP_MS = Number(process.env.LIVE_GAP_MS || 15000);

const args = process.argv.slice(2);
const report = args.includes('--report');
const wanted = args.find(a => !a.startsWith('--'))
  || process.env.GITHUB_SHA
  || (() => { try { return execSync('git rev-parse HEAD').toString().trim(); } catch { return null; } })();

const short = s => (s || 'unknown').slice(0, 7);

async function fetchInfo() {
  /* cache-bust: GitHub Pages serves with max-age=600 and a stale copy here
     would mean waiting ten minutes to see a deploy that already landed */
  const res = await fetch(`${URL_}?t=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

if (report) {
  try {
    const info = await fetchInfo();
    console.log(`live: ${short(info.commit)}  built ${info.built}  ${info.pages} pages`);
  } catch (e) {
    console.error(`could not read ${URL_}: ${e.message}`);
    process.exitCode = 1;
  }
} else if (!wanted) {
  console.error('no commit to check for: pass one, or run inside a git checkout');
  process.exitCode = 1;
} else {
  let info = null, last = '';
  for (let i = 1; i <= TRIES; i++) {
    try {
      info = await fetchInfo();
      if (info.commit === wanted) {
        console.log(`live is ${short(info.commit)}, built ${info.built} -- matches this commit`);
        break;
      }
      last = `live is still ${short(info.commit)} (built ${info.built}), waiting for ${short(wanted)}`;
    } catch (e) {
      last = `could not read build-info.json: ${e.message}`;
      info = null;
    }
    if (i === TRIES) {
      console.error(`\nFAIL  the published site is not this commit.`);
      console.error(`      ${last}`);
      console.error(`\n      The build passed and the deploy did not land. Check the run at`);
      console.error(`      https://github.com/HechCreates/the-bhuvan-project/actions`);
      console.error(`      Until it does, nothing the studio publishes reaches the site.`);
      process.exitCode = 1;
      break;
    }
    console.log(`  ${i}/${TRIES}  ${last}`);
    await new Promise(r => setTimeout(r, GAP_MS));
  }
}
