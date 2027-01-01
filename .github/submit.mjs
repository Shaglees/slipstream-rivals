// Submits a branch of this repo to beepbopboop and waits for the answer.
//   BEEPBOPBOOP_TOKEN=... node .github/submit.mjs https://github.com/you/game main
import { appendFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const [repoURL, ref] = process.argv.slice(2);
const api = (process.env.BEEPBOPBOOP_API || "https://beepbopboop.app").replace(/\/+$/, "");
const token = (process.env.BEEPBOPBOOP_TOKEN || "").trim();
const every = Number(process.env.POLL_MS || 5000);

// The result also goes on the run's own page, which is easier to read on a
// phone than the log.
function say(message) {
  console.log(message);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${message}\n\n`);
}
function fail(message) {
  say(message);
  if (process.env.GITHUB_ACTIONS) console.log(`::error::${message}`);
  process.exit(1);
}
if (!token)
  fail(`Nothing was submitted: this repo has no secret named BEEPBOPBOOP_TOKEN yet. Make a token at ${api}/settings, signed in with the account that owns the game, and save it at ${repoURL}/settings/secrets/actions/new`);

async function call(path, body) {
  const res = await fetch(api + path, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

const sent = await call("/games/submissions", { repo_url: repoURL, ref })
  .catch((e) => fail(`Nothing was submitted: ${api} did not answer (${e.cause?.code || e.name}). Run this again later.`));
if (sent.status === 401)
  fail("Nothing was submitted: beepbopboop does not accept this token. It may be revoked, or not all of it was pasted. Make a new one and save it again.");
if (sent.data.error === "owner_mismatch")
  fail("Nothing was submitted: this token is from a different beepbopboop account than the one that owns the game. Make one signed in with the owner's account and save it again.");
if (sent.status !== 200 && sent.status !== 202)
  fail(`Nothing was submitted: ${sent.data.message || sent.data.error || `beepbopboop answered ${sent.status}`}`);

let { game, version } = sent.data;
console.log(`Submitted ${game.name}, commit ${version.commit_sha.slice(0, 7)}.`);

const waiting = new Set(["pending", "checking"]);
let last = "";
const until = Date.now() + 15 * 60_000;
while (waiting.has(version.status) && Date.now() < until) {
  if (version.status !== last) console.log("Checking the files...");
  last = version.status;
  await sleep(every);
  // A blip or a restart on the other side is not an answer.
  const next = await call(`/games/versions/${version.id}`).catch(() => null);
  if (next?.status === 200) ({ game, version } = next.data);
}

const page = `${api}/share/games/${version.id}`;
switch (version.status) {
  case "approved":
    say(`Live: ${api}/posts/${game.post_id}`);
    break;
  case "in_review":
    say(`The checks passed, and this version waits for a person to approve it at ${api}/review. Players keep the old one until then.`);
    break;
  case "failed":
    for (const p of version.check_report?.failures ?? []) say(`- ${p.message}`);
    fail(`The checks found problems, so players keep the old version. More: ${page}`);
    break;
  case "pending":
  case "checking":
    fail(`The checks are still running. See how it ends: ${page}`);
    break;
  default:
    fail(`This version is ${version.status}, so players keep the version they have.`);
}
