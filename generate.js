const https = require('https');
const fs = require('fs');
const path = require('path');

const ORG = 'Evolution-X';
const TOKEN = process.env.GITHUB_TOKEN;

const SKIP_REPOS = new Set([
  'changelog', 'OTA', 'www_gitres', '.github',
  'vendor_evolution-priv_keys-template', 'www', 'wiki', 'XDA',
  'vendor_certification', 'vendor_pixel-framework'
]);

// Set by the workflow. Commits that SKIP_BRANCH already has are left out.
const BRANCH = process.env.BRANCH || 'cnb';
const SKIP_BRANCH = process.env.SKIP_BRANCH || '';

function get(url) {
  return new Promise((resolve, reject) => {
    const opts = {
      headers: {
        'User-Agent': 'changelog-bot',
        'Authorization': `Bearer ${TOKEN}`,
        'Accept': 'application/vnd.github+json'
      }
    };
    let data = '';
    https.get(url, opts, res => {
      res.on('data', c => data += c);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); }
        catch { resolve([]); }
      });
    }).on('error', reject);
  });
}

// Everything the changelog of another branch has listed so far.
function getSeen(branch) {
  const url = `https://raw.githubusercontent.com/${ORG}/changelog/${branch}/changelogs/.seen_commits`;
  return new Promise((resolve, reject) => {
    let data = '';
    https.get(url, { headers: { 'User-Agent': 'changelog-bot' } }, res => {
      res.setEncoding('utf8');
      res.on('data', c => data += c);
      res.on('end', () => {
        if (res.statusCode === 200) resolve(data.split('\n').filter(Boolean));
        else reject(new Error(`${url}: ${res.statusCode}`));
      });
    }).on('error', reject);
  });
}

async function getAllRepos() {
  let repos = [];
  let page = 1;
  const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  while (true) {
    const batch = await get(
      `https://api.github.com/orgs/${ORG}/repos?per_page=100&page=${page}&sort=pushed&direction=desc`
    );
    if (!Array.isArray(batch) || batch.length === 0) break;
    const filtered = batch.filter(r => !r.fork && !SKIP_REPOS.has(r.name) && r.pushed_at >= weekAgo);
    repos = repos.concat(filtered);
    if (batch[batch.length - 1].pushed_at < weekAgo) break;
    page++;
  }
  return repos;
}

async function getCommits(repo, branch, since, until) {
  const url =
    `https://api.github.com/repos/${ORG}/${repo}/commits` +
    `?sha=${branch}&since=${since}&until=${until}&per_page=100`;
  const data = await get(url);
  if (!Array.isArray(data)) return [];
  return data.map(c => ({
    message: c.commit.message.split('\n')[0].trim(),
    repo
  }));
}

async function main() {
  const now = new Date();
  const until = new Date(now);
  until.setUTCHours(0, 0, 0, 0);
  const since = new Date(until);
  since.setUTCDate(since.getUTCDate() - 1);

  const sinceStr = since.toISOString();
  const untilStr = until.toISOString();

  const dateLabel = `${String(until.getUTCMonth() + 1).padStart(2,'0')}/${String(until.getUTCDate()).padStart(2,'0')}`;

  console.log(`Fetching ${BRANCH} commits from ${sinceStr} to ${untilStr}`);

  const repos = await getAllRepos();
  console.log(`Found ${repos.length} repos`);

  const outDir = path.join(__dirname, 'changelogs');
  fs.mkdirSync(outDir, { recursive: true });

  const seenPath = path.join(outDir, '.seen_commits');
  const seen = new Set(
    fs.existsSync(seenPath)
      ? fs.readFileSync(seenPath, 'utf8').split('\n').filter(Boolean)
      : []
  );

  const id = c => `${c.repo}::${c.message}`;
  const skip = new Set(SKIP_BRANCH ? await getSeen(SKIP_BRANCH) : []);

  const allCommits = [];
  for (const repo of repos) {
    const commits = await getCommits(repo.name, BRANCH, sinceStr, untilStr);
    if (SKIP_BRANCH && commits.length > 0) {
      // The ones of today may not be in its list yet.
      const others = await getCommits(repo.name, SKIP_BRANCH, sinceStr, untilStr);
      others.forEach(c => skip.add(id(c)));
    }
    for (const c of commits) {
      if (!seen.has(id(c)) && !skip.has(id(c))) {
        allCommits.push(c);
        seen.add(id(c));
      }
    }
    if (commits.length > 0) {
      console.log(`  ${repo.name}: ${commits.length} commit(s)`);
    }
  }

  fs.writeFileSync(seenPath, [...seen].join('\n') + '\n');

  if (allCommits.length === 0) {
    console.log('No new commits found for this period.');
    return;
  }

  const lines = [
    `Notable ROM changes ${dateLabel}:`,
    '==============================',
    ...allCommits.map(c => c.message),
    ''
  ];

  const filename = `${until.getUTCFullYear()}-${String(until.getUTCMonth()+1).padStart(2,'0')}-${String(until.getUTCDate()).padStart(2,'0')}.txt`;
  const outPath = path.join(outDir, filename);
  fs.writeFileSync(outPath, lines.join('\n'));
  console.log(`Written to ${outPath}`);

  fs.writeFileSync(path.join(outDir, 'LATEST.txt'), lines.join('\n'));
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
